// 输入标记：网页输入前加 [网页输入][快速模式]／[网页输入][专家模式]，然后依次是（在说某条视频时）一行 [当前视频 CNT-XXXX]、
// （点了动作按钮时）一行 动作：<名字> 和几行 动作说明：<内置做法说明>、（点了决策卡并已记录时）一行 [决策已记录 DEC-XXXX]、
// 附件行、引用行（一键加进对话的东西；视频工作台点选的画面写成“引用：画面 <CNT> 第 N 帧 · …”），空行，再接用户原文。
// 格式见 docs/mvp.md“输入标记”“网页工作台的组织”“视频工作台”。
// 模式按这条输入所在对话绑定的视频算（content.mode，见 docs/mvp.md“视频的模式：快速和专家”）：专家模式的视频写 [专家模式]，
// 其余（快速模式的视频、不属于哪条视频的对话）写 [快速模式]；快速模式只给客户看结果，专家模式看过程、到剪辑时用专家工程精修。
// 动作说明是内置的，还原时整行丢掉，不进任何事件。
// 没有 [网页输入] 标记的输入是在别处（比如终端里的 claude）对这个工作区说的，按快速模式；内部来源记作 feishu（沿用旧名字）。
// 以前存下的 [boss模式]／[流程模式] 照旧能解析，分别当快速、专家。
import type { Attachment, Intent, IntentType, Mode, Ref, RefType, Source } from './events.ts';
import { INTENTS, intentByLabel } from './intents.ts';

const WEB_TAG = '[网页输入]';
const MODE_TAG: Record<Mode, string> = { fast: '[快速模式]', expert: '[专家模式]' };
/** 以前的标记：boss 并进了快速模式，流程并进了专家模式。 */
const OLD_FAST_TAG = '[boss模式]';
const ATTACH = '附件：';
const CONTENT_LINE = /^\[当前视频 ([^\]\s]+)\]$/;

/** 标记行后面那行“当前视频”。 */
export function contentNote(id: string): string {
  return `[当前视频 ${id}]`;
}

const INTENT = '动作：';
const INTENT_HOWTO = '动作说明：';

/** 动作行：`动作：<名字>`，后面每行内置做法说明都以“动作说明：”开头（只有还能发的动作）。 */
export function intentNote(intent: { type: IntentType }): string {
  const spec = INTENTS[intent.type];
  return [`${INTENT}${spec.label}`, ...spec.prompt.split('\n').map((line) => `${INTENT_HOWTO}${line}`)].join('\n');
}

/** “决策已记录”那行。 */
export function decisionNote(id: string): string {
  return `[决策已记录 ${id}]`;
}

// ---------- 引用行 ----------

/** 引用行里的类型名（quote 单独写成“引用片段”）。 */
export const REF_NAMES: Record<Exclude<RefType, 'quote'>, string> = {
  knowledge: '资料',
  content: '视频',
  file: '文件',
  media: '媒体',
  decision: '决策',
  style: '风格',
  ip: 'IP',
  frame: '画面',
};
const REF_BY_NAME = new Map(
  Object.entries(REF_NAMES)
    .filter(([type]) => type !== 'frame')
    .map(([type, name]) => [name, type as Exclude<RefType, 'quote' | 'frame'>]),
);
/** 画面引用：`引用：画面 CNT-0008 第 361 帧 · <名字> · <代码位置>[ · 截图 <路径>]`。 */
const FRAME_LINE = /^引用：画面 (\S+) 第 (\d+) 帧(?: · (.*))?$/;
const SHOT = '截图 ';
const REF = '引用：';
const REF_LINE = /^引用：(\S+) (.+?)(?: @(\d+(?::\d{2}){1,2}))?(?: · (.*))?$/;
const QUOTE_HEAD = '引用片段（';
const QUOTE_TAIL = '）：';

/** 毫秒 → 00:12（满一小时 1:02:03）。 */
export function refClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function clockMs(text: string): number {
  return text.split(':').reduce((n, part) => n * 60 + Number(part), 0) * 1000;
}

/** 一个引用写成的行：`引用：<类型> <编号或路径>[ @MM:SS][ · <名字>]`；quote 是 `引用片段（<名字> · <路径>）：` 加逐行 `> 原文`。 */
export function refLines(ref: Ref): string[] {
  const label = ref.label ? ` · ${ref.label}` : '';
  if (ref.type === 'quote') {
    return [`${QUOTE_HEAD}${ref.label ? `${ref.label} · ` : ''}${ref.path}${QUOTE_TAIL}`, ...ref.text.split('\n').map((l) => (l ? `> ${l}` : '>'))];
  }
  if (ref.type === 'file') return [`${REF}${REF_NAMES.file} ${ref.path}${label}`];
  if (ref.type === 'media') return [`${REF}${REF_NAMES.media} ${ref.path}${ref.atMs !== undefined ? ` @${refClock(ref.atMs)}` : ''}${label}`];
  if (ref.type === 'frame') {
    const parts = [ref.label, ref.source, ref.path ? `${SHOT}${ref.path}` : undefined].filter(Boolean);
    return [`${REF}${REF_NAMES.frame} ${ref.id} 第 ${ref.frame} 帧${parts.map((p) => ` · ${p}`).join('')}`];
  }
  return [`${REF}${REF_NAMES[ref.type]} ${ref.id}${label}`];
}

/** 画面引用行还原：名字、代码位置、截图按位置认（截图以“截图 ”开头；只剩一段时像 文件:行 的算代码位置）。 */
function parseFrameLine(line: string): Ref | null {
  const m = FRAME_LINE.exec(line);
  if (!m) return null;
  const parts = m[3] ? m[3].split(' · ') : [];
  let path: string | undefined;
  if (parts.length && parts[parts.length - 1].startsWith(SHOT)) path = parts.pop()!.slice(SHOT.length);
  let label: string | undefined;
  let source: string | undefined;
  if (parts.length >= 2) {
    source = parts.pop();
    label = parts.join(' · ');
  } else if (parts.length === 1) {
    if (/\.(tsx?|jsx?|json)(:\d+)*$/.test(parts[0])) source = parts[0];
    else label = parts[0];
  }
  return { type: 'frame', id: m[1], frame: Number(m[2]), ...(label ? { label } : {}), ...(source ? { source } : {}), ...(path ? { path } : {}) };
}

/** 一行引用还原成 Ref；不是引用行返回 null。 */
function parseRefLine(line: string): Ref | null {
  const m = REF_LINE.exec(line);
  const type = m ? REF_BY_NAME.get(m[1]) : undefined;
  if (!m || !type) return null;
  const label = m[4] ? { label: m[4] } : {};
  if (type === 'file') return { type, path: m[2], ...label };
  if (type === 'media') return { type, path: m[2], ...label, ...(m[3] ? { atMs: clockMs(m[3]) } : {}) };
  return { type, id: m[2], ...label };
}

/** `引用片段（<名字> · <路径>）：` → 名字和路径。 */
function parseQuoteHead(line: string): { path: string; label?: string } | null {
  if (!line.startsWith(QUOTE_HEAD) || !line.endsWith(QUOTE_TAIL)) return null;
  const inner = line.slice(QUOTE_HEAD.length, -QUOTE_TAIL.length);
  const i = inner.lastIndexOf(' · ');
  return i >= 0 ? { path: inner.slice(i + 3), label: inner.slice(0, i) } : { path: inner };
}

/** mode：这条输入所在对话绑定的视频的模式（content.mode，没绑视频为 fast）；notes：标记行后面另起的说明行，如 `[决策已记录 DEC-0001]`。 */
export function buildPrompt(text: string, mode: Mode, attachments: { path: string }[], notes: string[] = [], refs: Ref[] = []): string {
  const head = [WEB_TAG + MODE_TAG[mode], ...notes, ...attachments.map((a) => ATTACH + a.path), ...refs.flatMap(refLines)];
  return `${head.join('\n')}\n\n${text}`;
}

/** content：[当前视频 CNT-XXXX] 里的编号，没有为 null。 */
export type ParsedPrompt = { text: string; mode: Mode; source: Source; attachments: Attachment[]; refs: Ref[]; intent?: Intent; content: string | null };

/**
 * 从会话文件里的提示词还原 user 事件。标记行里有 [快速模式] 或老的 [boss模式] 是 fast，其余是 expert
 * （[专家模式]、老的 [流程模式]，还有老工作台只有 [网页输入] 没有模式的，那时按流程模式算）。
 */
export function parsePrompt(raw: string): ParsedPrompt {
  const text = raw.replace(/\r\n/g, '\n');
  if (!text.startsWith(WEB_TAG)) return { text: text.trim(), mode: 'fast', source: 'feishu', attachments: [], refs: [], content: null };
  const split = text.indexOf('\n\n');
  const head = (split >= 0 ? text.slice(0, split) : text).split('\n');
  const body = split >= 0 ? text.slice(split + 2) : '';
  const mode: Mode = head[0].includes(MODE_TAG.fast) || head[0].includes(OLD_FAST_TAG) ? 'fast' : 'expert';
  const attachments: Attachment[] = [];
  const refs: Ref[] = [];
  let content: string | null = null;
  let intent: Intent | undefined;
  const lines = head.slice(1);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const c = CONTENT_LINE.exec(line.trim());
    if (c) {
      content ??= c[1];
      continue;
    }
    if (line.startsWith(INTENT_HOWTO)) continue;
    if (line.startsWith(INTENT)) {
      intent ??= intentByLabel(line.slice(INTENT.length).trim()) ?? undefined;
      continue;
    }
    if (line.startsWith(ATTACH)) {
      const path = line.slice(ATTACH.length).trim();
      attachments.push({ id: null, name: path.split('/').pop() ?? path, path });
      continue;
    }
    const quote = parseQuoteHead(line);
    if (quote) {
      const quoted: string[] = [];
      while (i + 1 < lines.length && lines[i + 1].startsWith('>')) quoted.push(lines[++i].replace(/^> ?/, ''));
      refs.push({ type: 'quote', path: quote.path, ...(quote.label ? { label: quote.label } : {}), text: quoted.join('\n') });
      continue;
    }
    const ref = line.startsWith(REF) ? (parseFrameLine(line) ?? parseRefLine(line)) : null;
    if (ref) refs.push(ref);
  }
  return { text: body.trim(), mode, source: 'web', attachments, refs, ...(intent ? { intent } : {}), content };
}
