// 事件格式和归一：把 Agent SDK 的消息（或 Claude Code 会话文件里同样形状的条目）转成 docs/mvp.md 里的事件。
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { clip } from './util.ts';

/**
 * 这条输入按哪种模式说话（docs/mvp.md“视频的模式：快速和专家”）：按对话绑定的视频的 content.mode 算，没绑视频、不是网页来的都是 fast。
 * 老会话日志里的 user 事件可能还是 boss（当 fast）、process（当 expert），原样读出，网页自己对应。
 */
export type Mode = 'fast' | 'expert';
/** 输入从哪来：web 网页；feishu 是别处（终端里的 claude 等）开的会话，名字沿用以前的飞书入口。 */
export type Source = 'web' | 'feishu';
export type Attachment = { id: string | null; name: string; path: string };

/** 一键加进对话的引用（网页右侧面板里的东西），见 docs/mvp.md“一键加入对话”。label 是给人看的名字。 */
export type Ref =
  | { type: 'knowledge' | 'content' | 'decision' | 'style' | 'ip'; id: string; label?: string }
  | { type: 'file'; path: string; label?: string }
  | { type: 'media'; path: string; label?: string; atMs?: number }
  | { type: 'quote'; path: string; label?: string; text: string }
  /** 专家模式的视频工作台里点选的画面：哪条视频的第几帧、选中的元件（label）、它在代码里的位置（source）、同帧截图（path）。 */
  | { type: 'frame'; id: string; frame: number; label?: string; source?: string; composition?: string; path?: string };
export type RefType = Ref['type'];

/** 动作标签（面板和卡片上的动作按钮），见 docs/mvp.md“动作标签，不预填提示词”；名字和内置做法说明在 intents.ts。 */
export const INTENT_TYPES = [
  'new_ip',
  'new_video',
  'find_topics',
  'make_template',
  'use_as_reference',
  'change_style',
  'set_default_style',
  'preview_style',
  'assign_to_video',
  'continue',
  'revise',
  'improve_ip',
] as const;
export type IntentType = (typeof INTENT_TYPES)[number];
/** 去掉了的动作：旧消息里还有，照旧能还原和显示（只有名字，没有做法说明），不能再发。to_expert 去掉了：切模式走 POST /api/contents/:cnt/mode。 */
export const RETIRED_INTENT_TYPES = ['to_expert'] as const;
export type RetiredIntentType = (typeof RETIRED_INTENT_TYPES)[number];
/** 还能发的动作。 */
export type ActiveIntent = { type: IntentType; label: string };
/** user 事件里的动作（旧消息里可能是去掉了的）。 */
export type Intent = { type: IntentType | RetiredIntentType; label: string };
export type DecisionOption = { id: string; label: string; detail: string };
export type AgentStatus = 'running' | 'done' | 'error';

export type EventBody =
  | { kind: 'user'; text: string; mode: Mode; source: Source; attachments: Attachment[]; refs: Ref[]; intent?: Intent; content?: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; toolUseId: string; name: string; summary: string }
  | { kind: 'tool_result'; toolUseId: string; isError: boolean; summary: string }
  | { kind: 'agent'; id: string; status: AgentStatus; name: string; summary?: string; parentId?: string }
  | { kind: 'agent_activity'; agentId: string; text: string }
  | { kind: 'decision'; id: string; decisionId?: string; title: string; question: string; options: DecisionOption[]; allowText: boolean }
  | { kind: 'status'; text: string }
  | { kind: 'system'; text: string }
  | { kind: 'error'; text: string }
  /** 专家模式点选画面改完后的改前改后对比图（工作区相对路径，在 data/media/<CNT>/studio/.compare/）。 */
  | { kind: 'compare'; content: string; frame: number; before: string; after: string }
  | {
      kind: 'turn_end';
      ok: boolean;
      costUsd: number | null;
      durationMs: number;
      lastAssistantSeq: number | null;
      denials: string[];
    };

export type RunnerEvent = EventBody & { seq: number; ts: string };
export type Emit = (body: EventBody, ts?: string) => RunnerEvent;

// ---------- decision 代码块 ----------

const DECISION = /```decision[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/g;

/** decisionId 来自代码块的 decision_id（vc decide open 生成的 DEC 编号）。 */
export type DecisionSpec = { decisionId?: string; title: string; question: string; options: DecisionOption[]; allowText: boolean };

/** 拆出 ```decision 代码块：返回去掉块后的正文和卡片。格式不对的块原样留在正文里。 */
export function splitDecisions(text: string): { body: string; decisions: DecisionSpec[] } {
  const decisions: DecisionSpec[] = [];
  const body = text.replace(DECISION, (whole, json: string) => {
    let spec: unknown;
    try {
      spec = JSON.parse(json);
    } catch {
      return whole;
    }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return whole;
    const s = spec as Record<string, unknown>;
    if (!s.question && !s.title) return whole;
    const raw = Array.isArray(s.options) ? s.options : [];
    const options = raw.slice(0, 8).map((o): DecisionOption => {
      if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        const id = String(r.id ?? r.label ?? '');
        return { id, label: String(r.label ?? r.id ?? ''), detail: String(r.detail ?? '') };
      }
      return { id: String(o), label: String(o), detail: '' };
    });
    const allow = s.allow_text ?? s.allowText;
    const did = s.decision_id ?? s.decisionId;
    decisions.push({
      ...(typeof did === 'string' && did.trim() ? { decisionId: did.trim() } : {}),
      title: String(s.title ?? ''),
      question: String(s.question ?? ''),
      options,
      allowText: allow !== false,
    });
    return '';
  });
  return { body: body.replace(/\n{3,}/g, '\n\n').trim(), decisions };
}

// ---------- 操作摘要和大白话进度 ----------

type Input = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export function toolSummary(name: string, input: Input | undefined, workspace = ''): string {
  const data = input ?? {};
  const rel = (p: unknown) => {
    const s = str(p);
    return workspace && s.startsWith(workspace + '/') ? s.slice(workspace.length + 1) : s;
  };
  switch (name) {
    case 'Bash': {
      const cmd = str(data.command);
      return '$ ' + clip(workspace ? cmd.split(workspace + '/').join('') : cmd, 300);
    }
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `修改 ${rel(data.file_path ?? data.notebook_path)}`;
    case 'Read':
      return `读取 ${rel(data.file_path)}`;
    case 'Grep':
    case 'Glob':
      return `查找 ${str(data.pattern)}`;
    case 'Skill':
      return `使用 skill ${str(data.skill)}`;
    case 'Agent':
    case 'Task':
      return `分派给协作员工：${str(data.description)}`;
    case 'WebSearch':
    case 'web_search':
      return `搜索：${str(data.query)}`;
    case 'WebFetch':
      return `读网页：${str(data.url)}`;
    case 'TodoWrite':
      return '更新待办';
    default:
      return clip(`${name} ${JSON.stringify(data)}`, 160);
  }
}

/** 工作区模板里的项目 Skill（template/.agents/skills）各自的进度说法；remotion-* 统一走下面的“正在制作包装动画”。 */
export const SKILL_STATUS: Record<string, string> = {
  'short-video-sop': '正在安排下一步',
  'video-topic': '正在找选题',
  'video-teardown': '正在拆解素材',
  'video-template': '正在拆解对标视频',
  'video-script': '正在写口播稿',
  'video-recording-guide': '正在整理录制指引',
  'video-edit': '正在剪辑',
  'humanizer-zh': '正在润色文字',
};

const BASH_STATUS: [RegExp, string][] = [
  [/\bvc-studio\s+still\b|\bvc-render\b[^\n]*\s--(still|preview|font-sheet)\b/, '正在出画面'],
  [/\bvc-render\b/, '正在渲染成片'],
  [/\bvc-studio\s+render\b/, '正在渲染成片'],
  [/\bvc-studio\s+(new|adopt)\b/, '正在展开专家工程'],
  [/\bvc-studio\s+check\b/, '正在检查专家工程'],
  [/(^|[\s;&|(])vc\s+theme\b/, '正在调整主题'],
  [/(teardown\.py|(^|[\s;&|(])vc\s+teardown\b)[^\n]*--transcribe-only|whisper/, '正在转写素材'],
  [/teardown\.py|(^|[\s;&|(])vc\s+teardown\b/, '正在拆解素材'],
  [/talking_cut\.py|(^|[\s;&|(])vc\s+cut\b/, '正在粗剪口播'],
  [/voiceover\.py|(^|[\s;&|(])vc\s+voiceover\b/, '正在核对口播时长'],
  [/(^|[\s;&|(])vc\s+doctor\b/, '正在检查环境'],
  [/(^|[\s;&|(])vc\s+extract-text\b/, '正在读资料'],
  [/\bremotion\s+(render|still)\b/, '正在渲染画面'],
  [/(^|[\s;&|(])vc\s+check\b/, '正在核对记录'],
  [/(^|[\s;&|(])vc\s+decide\s+open\b/, '正在请你拍板'],
  [/(^|[\s;&|(])vc\s+(ip|account|content|decide)\b/, '正在更新记录'],
  [/\bff(mpeg|probe)\b/, '正在处理音视频'],
  [/\b(npm|pnpm|pip3?|brew|apt(-get)?)\s+install\b/, '正在准备工具'],
  [/\b(curl|wget)\b/, '正在下载资料'],
];

function pathStatus(path: string): string {
  if (/props\.json$/.test(path)) return '正在设计包装';
  if (/script|脚本|口播稿/i.test(path)) return '正在写口播稿';
  if (/brief|directions|选题/i.test(path)) return '正在整理选题';
  if (/storyboard|分镜/i.test(path)) return '正在设计画面';
  if (/(^|\/)operations\//.test(path)) return '正在更新记录';
  if (/(^|\/)data\/media\//.test(path)) return '正在整理素材';
  return '正在整理文件';
}

/** 主 agent 的一次操作 → 一句给快速模式看的进度；不值得说的返回 null。 */
export function statusFor(name: string, input: Input | undefined): string | null {
  const data = input ?? {};
  switch (name) {
    case 'Bash': {
      const cmd = str(data.command);
      return BASH_STATUS.find(([re]) => re.test(cmd))?.[1] ?? '正在处理';
    }
    case 'Skill': {
      const skill = str(data.skill).replace(/^.*:/, '');
      if (SKILL_STATUS[skill]) return SKILL_STATUS[skill];
      if (skill.startsWith('remotion')) return '正在制作包装动画';
      return '正在准备';
    }
    case 'WebSearch':
    case 'web_search':
      return data.query ? `正在搜索：${clip(str(data.query), 40)}` : '正在联网搜索';
    case 'WebFetch': {
      const host = hostOf(str(data.url));
      return host ? `正在读网页：${host}` : '正在读网页';
    }
    case 'Read':
      return /(^|\/)data\/media\//.test(str(data.file_path)) ? '正在查看素材' : '正在查看资料';
    case 'Grep':
    case 'Glob':
      return '正在查找资料';
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return pathStatus(str(data.file_path ?? data.notebook_path));
    case 'Agent':
    case 'Task':
      return '正在分头处理' + (data.description ? `：${str(data.description)}` : '');
    case 'TodoWrite':
      return '正在规划步骤';
    default:
      return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

const AGENT_TOOLS = new Set(['Agent', 'Task']);

const ASSISTANT_ERRORS: Record<string, string> = {
  authentication_failed: '登录失效，需要重新登录',
  oauth_org_not_allowed: '当前账号不允许使用',
  account_on_hold: '账号被暂停',
  billing_error: '账户余额或订阅有问题',
  rate_limit: '用量或频率超限，稍后再试',
  overloaded: '服务繁忙，稍后再试',
  max_output_tokens: '回复太长被截断',
};

// ---------- 归一 ----------

type Block = {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Input;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};

type Loose = {
  type?: string;
  subtype?: string;
  uuid?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  error?: string;
  message?: { content?: string | Block[]; stop_reason?: string | null };
  // system
  task_id?: string;
  tool_use_id?: string;
  task_type?: string;
  subagent_type?: string;
  description?: string;
  status?: string;
  summary?: string;
  // result
  is_error?: boolean;
  result?: string;
  errors?: string[];
  total_cost_usd?: number;
  duration_ms?: number;
  permission_denials?: { tool_name: string; tool_input: Input }[];
};

type TurnResult = { isError: boolean; costUsd: number; durationMs: number };

export function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && typeof b === 'object' && (b as Block).type === 'text' ? str((b as Block).text) : ''))
    .filter(Boolean)
    .join('\n');
}

/** 后台任务结束通知（<task-notification>，会话文件里作为用户消息出现）。 */
export function parseTaskNotification(text: string): { toolUseId: string; status: string; summary: string } | null {
  if (!text.startsWith('<task-notification>')) return null;
  const tag = (name: string) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? '';
  const toolUseId = tag('tool-use-id');
  if (!toolUseId) return null;
  return { toolUseId, status: tag('status'), summary: tag('summary') };
}

/**
 * 一个会话的事件归一器。push 收消息，finish 收尾出 turn_end。
 * 子代理登记跨轮保留（后台子代理可能在下一轮才结束）；其余是每轮状态。
 */
export class Normalizer {
  private emit: Emit;
  private workspace: string;
  private agents = new Map<string, { name: string; status: AgentStatus; parentId?: string }>();
  private results: TurnResult[] = [];
  private denials: string[] = [];
  private errors = new Set<string>();
  private lastStatus = '';
  lastAssistantSeq: number | null = null;
  stopping = false;
  /** 本轮出现过主 agent 的任何输出。 */
  active = false;

  constructor(emit: Emit, workspace = '') {
    this.emit = emit;
    this.workspace = workspace;
  }

  /** 新的一轮：清空每轮状态。 */
  begin(initialStatus?: string, ts?: string): void {
    this.results = [];
    this.denials = [];
    this.errors.clear();
    this.lastStatus = '';
    this.lastAssistantSeq = null;
    this.stopping = false;
    this.active = false;
    if (initialStatus) this.status(initialStatus, ts);
  }

  private status(text: string, ts?: string): void {
    if (text === this.lastStatus) return;
    this.lastStatus = text;
    this.emit({ kind: 'status', text }, ts);
  }

  private error(text: string, ts?: string): void {
    const t = text.trim() || '运行失败';
    if (this.errors.has(t)) return;
    this.errors.add(t);
    this.emit({ kind: 'error', text: t }, ts);
  }

  private agentStart(id: string, name: string, parentId: string | undefined, ts?: string): void {
    if (this.agents.has(id)) return;
    this.agents.set(id, { name, status: 'running', parentId });
    this.emit({ kind: 'agent', id, status: 'running', name, ...(parentId ? { parentId } : {}) }, ts);
  }

  private agentEnd(id: string, status: AgentStatus, summary: string, ts?: string): void {
    const agent = this.agents.get(id);
    if (!agent || agent.status !== 'running') return;
    agent.status = status;
    const body: EventBody = { kind: 'agent', id, status, name: agent.name, ...(agent.parentId ? { parentId: agent.parentId } : {}) };
    if (summary) body.summary = clip(summary, 300);
    this.emit(body, ts);
  }

  /** 正在跑的子代理（给收尾用）。 */
  runningAgents(): string[] {
    return [...this.agents].filter(([, a]) => a.status === 'running').map(([id]) => id);
  }

  isAgent(toolUseId: string): boolean {
    return this.agents.has(toolUseId);
  }

  push(input: SDKMessage | Loose, ts?: string): void {
    const msg = input as Loose;
    switch (msg.type) {
      case 'assistant':
        return this.assistant(msg, ts);
      case 'user':
        return this.user(msg, ts);
      case 'system':
        return this.system(msg, ts);
      case 'result':
        return this.result(msg, ts);
      default:
        return;
    }
  }

  private assistant(msg: Loose, ts?: string): void {
    const parent = msg.parent_tool_use_id || null;
    const content = msg.message?.content;
    const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    if (!parent) this.active = true;
    if (msg.error && !parent) {
      const known = ASSISTANT_ERRORS[msg.error];
      const text = blockText(blocks).trim();
      this.error([known, text].filter(Boolean).join('：') || msg.error, ts);
      return;
    }
    let index = 0;
    for (const block of blocks) {
      if (block.type === 'text' && str(block.text).trim()) {
        if (parent) {
          this.agentStart(parent, '协作员工', undefined, ts);
          this.emit({ kind: 'agent_activity', agentId: parent, text: clip(str(block.text).trim(), 2000) }, ts);
          continue;
        }
        const { body, decisions } = splitDecisions(str(block.text));
        if (body) this.lastAssistantSeq = this.emit({ kind: 'assistant', text: body }, ts).seq;
        for (const d of decisions) {
          const base = (msg.uuid || 'd').replace(/-/g, '').slice(0, 10);
          const { decisionId, ...card } = d;
          this.emit({ kind: 'decision', id: `${base}-${index++}`, ...(decisionId ? { decisionId } : {}), ...card }, ts);
        }
      } else if (block.type === 'tool_use' || block.type === 'server_tool_use') {
        const name = str(block.name);
        const id = str(block.id);
        const data = block.input ?? {};
        const summary = toolSummary(name, data, this.workspace);
        if (AGENT_TOOLS.has(name)) {
          const label = str(data.description) || str(data.subagent_type) || '协作员工';
          this.agentStart(id, label, parent ?? undefined, ts);
        }
        if (parent) {
          this.agentStart(parent, '协作员工', undefined, ts);
          this.emit({ kind: 'agent_activity', agentId: parent, text: summary }, ts);
        } else {
          this.emit({ kind: 'tool', toolUseId: id, name, summary }, ts);
          const status = statusFor(name, data);
          if (status) this.status(status, ts);
        }
      }
    }
  }

  private user(msg: Loose, ts?: string): void {
    const parent = msg.parent_tool_use_id || null;
    const content = msg.message?.content;
    if (typeof content === 'string') {
      const note = parseTaskNotification(content);
      if (note) this.taskEnded(note.toolUseId, note.status, note.summary, ts);
      return;
    }
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block.type === 'text') {
        const note = parseTaskNotification(str(block.text));
        if (note) this.taskEnded(note.toolUseId, note.status, note.summary, ts);
        continue;
      }
      if (block.type !== 'tool_result' || parent) continue;
      const id = str(block.tool_use_id);
      const text = blockText(block.content).trim();
      const isError = Boolean(block.is_error);
      this.emit({ kind: 'tool_result', toolUseId: id, isError, summary: clip(text, 300) }, ts);
      // 前台子代理以 tool_result 结束；后台子代理这里只是“已启动”，等结束通知
      if (this.agents.has(id) && !/^Async agent launched/.test(text)) {
        this.agentEnd(id, isError ? 'error' : 'done', text, ts);
      }
    }
  }

  private taskEnded(toolUseId: string, status: string, summary: string, ts?: string): void {
    if (!toolUseId || !this.agents.has(toolUseId)) return;
    this.agentEnd(toolUseId, status === 'completed' ? 'done' : 'error', summary, ts);
  }

  private system(msg: Loose, ts?: string): void {
    if (msg.subtype === 'task_started') {
      const id = msg.tool_use_id;
      if (id && (msg.task_type === 'local_agent' || msg.subagent_type || this.agents.has(id))) {
        this.agentStart(id, msg.description || msg.subagent_type || '协作员工', undefined, ts);
      }
    } else if (msg.subtype === 'task_notification') {
      this.taskEnded(str(msg.tool_use_id), str(msg.status), str(msg.summary), ts);
    } else if (msg.subtype === 'status' && msg.status === 'compacting') {
      // 一轮里上下文涨到 autoCompactWindow，Claude Code 自己压缩（docs/mvp.md“会话压缩”）
      this.status('正在整理前面的对话', ts);
    }
  }

  private result(msg: Loose, ts?: string): void {
    const cost = Number(msg.total_cost_usd);
    this.results.push({
      isError: Boolean(msg.is_error),
      costUsd: Number.isFinite(cost) ? cost : 0,
      durationMs: Number(msg.duration_ms) || 0,
    });
    for (const d of msg.permission_denials ?? []) {
      const s = toolSummary(d.tool_name, d.tool_input, this.workspace);
      if (!this.denials.includes(s)) this.denials.push(s);
    }
    if (msg.is_error && !this.stopping) {
      const text = msg.errors?.length ? msg.errors.join('\n') : str(msg.result) || str(msg.subtype) || '运行失败';
      this.error(text, ts);
    }
  }

  /**
   * 一轮收尾：没收到结束的子代理按停止或完成处理，再出 turn_end。
   * baseCostUsd：续接前会话已记下的累计花费（SDK 的 total_cost_usd 从它接着累计）。
   */
  finish(
    opts: {
      stopped?: boolean;
      fatal?: string;
      baseCostUsd?: number;
      wallMs?: number;
      /** 直接给定本轮花费（会话文件转换用）。 */
      costUsd?: number | null;
      /** 直接给定结果（会话文件里没有 result）。 */
      ok?: boolean;
      /** 不收尾还在跑的子代理（会话文件里后台子代理会跨轮结束）。 */
      keepAgents?: boolean;
      ts?: string;
    } = {},
  ): RunnerEvent {
    const { stopped = false, fatal, baseCostUsd = 0, wallMs = 0, ts } = opts;
    if (fatal && !stopped) this.error(fatal, ts);
    for (const id of opts.keepAgents ? [] : this.runningAgents()) {
      this.agentEnd(id, stopped || fatal ? 'error' : 'done', stopped ? '已停止' : '', ts);
    }
    if (stopped) this.emit({ kind: 'system', text: '已停止' }, ts);
    const last = this.results.at(-1);
    let costUsd: number | null = opts.costUsd !== undefined ? opts.costUsd : null;
    if (opts.costUsd === undefined && last) costUsd = round6(Math.max(0, last.costUsd - baseCostUsd));
    const summed = this.results.reduce((n, r) => n + r.durationMs, 0);
    return this.emit(
      {
        kind: 'turn_end',
        ok: opts.ok ?? (Boolean(last) && !last!.isError && !stopped && !fatal),
        costUsd,
        durationMs: summed || wallMs,
        lastAssistantSeq: this.lastAssistantSeq,
        denials: [...this.denials],
      },
      ts,
    );
  }

  /** 会话文件转换用：没有 result 时也要能收尾。 */
  get hasResult(): boolean {
    return this.results.length > 0;
  }
}

export function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
