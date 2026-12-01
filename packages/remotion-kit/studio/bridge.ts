// Studio 桥接：只在 vc-studio open 起的 Remotion Studio 里、且设了 REMOTION_VC_BRIDGE_URL、REMOTION_VC_BRIDGE_TOKEN 时生效；
// 出帧、出片和普通 Studio 里什么都不做。由生成的 src/index.ts 最前面 import（赶在 Studio 界面挂载之前执行）。
//
// Remotion Studio 通过 WebMCP 的 document.modelContext 注册 get_selection、get_outlines、seek_to_frame 等工具，
// 普通浏览器没有 modelContext：这里先垫一个只收集工具的 modelContext，再
// - 每 500ms 看一次选中了什么，变了就 POST {BRIDGE}/api/studio-bridge/selection（选中的元件、源码位置、帧号、合成、选中框）；
// - 每秒 GET {BRIDGE}/api/studio-bridge/commands 取命令（跳到某一帧之类；同时只挂一个请求，runner 可以长轮询），执行完 POST {BRIDGE}/api/studio-bridge/result。
// 请求头带 X-VC-Bridge: <令牌>（runner 起 Studio 时给的一次性令牌，不是 runner 的 Bearer）。
// 从以前工作区模板里的 scripts/remotion/vc-studio-bridge.ts 移植，接口改成 docs/mvp.md“视频工作台”一节。
import {getRemotionEnvironment} from 'remotion';

type Tool = {name: string; execute: (input?: unknown) => unknown};

// 命令：{id, type: 'seek', frame} 跳到某一帧；或 {id, tool, input} 直接调 Studio 的 WebMCP 工具（seek_to_frame、select_composition……）
type Command = {id: string; type?: string; frame?: number; composition?: string; tool?: string; input?: unknown};

type StudioSelection = {
  currentFrame?: number | null;
  currentSelection?: string | null;
  currentContent?: {type?: string; compositionId?: string} | null;
  selectedSequence?: {sequenceId?: string; name?: string | null; startFrame?: number; durationInFrames?: number} | null;
};

declare global {
  interface Window {
    __vcStudioTools?: Map<string, Tool>;
  }
  // tag-loader.cjs 登记的“文件 → 行号 → 元件名”
  var __vcSourceTags: Record<string, Record<string, string>> | undefined;
  var __vcElementKinds: Record<string, string> | undefined;
}

const readEnv = (key: string): string | undefined => {
  try {
    const fromProcess = typeof process !== 'undefined' ? process.env[key] : undefined;
    if (fromProcess) return fromProcess;
  } catch {
    // 没有 process
  }
  try {
    const raw = typeof window !== 'undefined' ? (window as unknown as {remotion_envVariables?: string}).remotion_envVariables : undefined;
    return raw ? (JSON.parse(raw) as Record<string, string>)[key] : undefined;
  } catch {
    return undefined;
  }
};

// “<Card> in src/scenes/Main.tsx:42”这种 → {name, source}
export const parseSelection = (text: string): {name: string; source: string} | null => {
  const match = /^(.*) in (.+:\d+)$/.exec(text);
  return match ? {name: match[1]!, source: match[2]!} : null;
};

// 源码那一行（或往上两行内）开头的元件名
export const tagAt = (tags: Record<string, Record<string, string>> | undefined, source: string): string | null => {
  const match = /^(.*):(\d+)$/.exec(source);
  if (!match || !tags) return null;
  const file = match[1]!.replace(/^\.\//, '');
  const lines = tags[file];
  if (!lines) return null;
  const line = Number(match[2]);
  for (let at = line; at >= Math.max(1, line - 2); at--) if (lines[at]) return lines[at]!;
  return null;
};

export type BridgeSelection = {
  frame: number;
  composition: string | null;
  element: string | null;
  name: string | null;
  label: string;
  source: string | null;
  sequenceId: string | null;
  from: number | null;
  durationInFrames: number | null;
  box: {x: number; y: number; width: number; height: number} | null;
};

export const describeSelection = (
  selection: StudioSelection,
  tags: Record<string, Record<string, string>> | undefined,
  kinds: Record<string, string> | undefined,
): BridgeSelection | null => {
  if (!selection.currentSelection || !selection.selectedSequence) return null;
  const parsed = parseSelection(selection.currentSelection);
  const name = selection.selectedSequence.name ?? parsed?.name ?? null;
  const source = parsed?.source.replace(/^\.\//, '') ?? null;
  const tag = source ? tagAt(tags, source) : null;
  const element = tag ? `<${tag}>` : name?.startsWith('<') ? name : null;
  const kind = element ? kinds?.[element] : undefined;
  const label = [element, name && name !== element ? name : (kind ?? null)].filter(Boolean).join(' ') || name || '选中的元素';
  return {
    frame: selection.currentFrame ?? 0,
    composition: selection.currentContent?.type === 'composition' ? (selection.currentContent.compositionId ?? null) : null,
    element,
    name,
    label,
    source,
    sequenceId: selection.selectedSequence.sequenceId ?? null,
    from: selection.selectedSequence.startFrame ?? null,
    durationInFrames: selection.selectedSequence.durationInFrames ?? null,
    box: null,
  };
};

const BRIDGE = readEnv('REMOTION_VC_BRIDGE_URL')?.replace(/\/+$/, '');
const TOKEN = readEnv('REMOTION_VC_BRIDGE_TOKEN');
const PROJECT = readEnv('REMOTION_VC_PROJECT') ?? null;

if (typeof window !== 'undefined' && typeof document !== 'undefined' && BRIDGE && TOKEN && getRemotionEnvironment().isStudio) {
  const tools = new Map<string, Tool>();
  window.__vcStudioTools = tools;
  const doc = document as unknown as {modelContext?: {registerTool?: unknown}};
  if (typeof doc.modelContext?.registerTool !== 'function') {
    doc.modelContext = {
      registerTool(tool: Tool, options?: {signal?: AbortSignal}) {
        tools.set(tool.name, tool);
        options?.signal?.addEventListener('abort', () => {
          if (tools.get(tool.name) === tool) tools.delete(tool.name);
        });
      },
    };
  }

  const call = async (name: string, input: unknown = {}) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Studio 还没有 ${name}`);
    return tool.execute(input);
  };
  const headers = {'Content-Type': 'application/json', 'X-VC-Bridge': TOKEN};
  const post = (pathname: string, body: object) => fetch(`${BRIDGE}${pathname}`, {method: 'POST', headers, body: JSON.stringify(body)});

  let last = '';
  let busy = false;
  setInterval(async () => {
    if (busy || !tools.has('get_selection')) return;
    busy = true;
    try {
      const raw = (await call('get_selection')) as StudioSelection | null;
      const selection = raw ? describeSelection(raw, globalThis.__vcSourceTags, globalThis.__vcElementKinds) : null;
      const key = JSON.stringify(selection && [selection.sequenceId, selection.source, selection.frame, selection.composition]);
      if (key === last) return;
      if (selection?.sequenceId && tools.has('get_outlines')) {
        const outlines = (await call('get_outlines').catch(() => null)) as {
          outlines?: {sequenceId?: string; geometry?: {boundingBox?: {x: number; y: number; width: number; height: number}}}[];
        } | null;
        const box = outlines?.outlines?.find((o) => o.sequenceId === selection.sequenceId)?.geometry?.boundingBox;
        if (box) selection.box = {x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height)};
      }
      const response = await post('/api/studio-bridge/selection', {project: PROJECT, selection});
      if (response.ok) last = key;
    } catch {
      // 工作台没开、Studio 还没就绪时忽略，下一轮再试
    } finally {
      busy = false;
    }
  }, 500);

  const run = async (command: Command): Promise<unknown> => {
    if (command.type === 'seek') {
      if (command.composition && tools.has('select_composition')) await call('select_composition', {compositionName: command.composition}).catch(() => null);
      return call('seek_to_frame', {frame: Math.max(0, Math.round(command.frame ?? 0))});
    }
    if (command.tool) return call(command.tool, command.input ?? {});
    throw new Error(`不认识的命令：${JSON.stringify(command)}`);
  };

  // 一次只挂一个取命令的请求（runner 可以长轮询：没命令时先不回）
  let polling = false;
  setInterval(async () => {
    if (!tools.size || polling) return;
    polling = true;
    try {
      const response = await fetch(`${BRIDGE}/api/studio-bridge/commands`, {headers: {'X-VC-Bridge': TOKEN}});
      if (!response.ok) return;
      const commands = (await response.json()) as Command[];
      for (const command of Array.isArray(commands) ? commands : []) {
        try {
          const result = await run(command);
          await post('/api/studio-bridge/result', {project: PROJECT, id: command.id, ok: true, result: result ?? null});
        } catch (error) {
          await post('/api/studio-bridge/result', {project: PROJECT, id: command.id, ok: false, error: String((error as Error)?.message ?? error)});
        }
      }
    } catch {
      // 同上
    } finally {
      polling = false;
    }
  }, 1000);
}
