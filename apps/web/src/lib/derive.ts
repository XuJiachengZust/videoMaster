// 同一条事件流，两种看法（按这个对话的模式，见 lib/viewmode.ts）：快速模式只看结果，专家模式看全部。
// 事件里记的 mode（老会话是 boss／process）不影响显示，整个对话按现在的模式看。
import type {
  AgentEvent,
  AssistantEvent,
  CompareEvent,
  DecisionEvent,
  SessionEvent,
  TurnEndEvent,
  UserEvent,
  VideoMode,
} from '../api/types.ts';
import { decisionAnswers } from './decision.ts';

export type OpEntry =
  | { kind: 'tool'; seq: number; name: string; summary: string; result?: { isError: boolean; summary: string } }
  | { kind: 'result'; seq: number; isError: boolean; summary: string }
  | { kind: 'activity'; seq: number; agentId: string; agentName: string; text: string }
  | { kind: 'status'; seq: number; text: string };

/** 工具名 → 客户看得懂的动词，以及 runner 摘要里和它重复的开头（见 runner 的 toolSummary）。 */
const TOOL_LABELS: [string[], string, RegExp][] = [
  [['WebSearch', 'web_search'], '搜索', /^搜索：/],
  [['WebFetch'], '读网页', /^读网页：/],
  [['Read'], '查看', /^读取 /],
  [['Edit', 'Write', 'MultiEdit', 'NotebookEdit'], '修改', /^修改 /],
  [['Grep', 'Glob'], '查找', /^查找 /],
  [['Bash'], '运行', /^\$ /],
  [['Skill'], '调用技能', /^使用 skill /],
  [['Agent', 'Task'], '分派', /^分派给协作员工：/],
  [['TodoWrite'], '规划', /^$/],
];

/** 专家模式里一次操作的显示：中文动词 + 去掉重复开头的摘要。不认识的工具照旧显示原名。 */
export function toolLine(name: string, summary: string): { label: string; text: string } {
  const hit = TOOL_LABELS.find(([names]) => names.includes(name));
  if (!hit) return { label: name, text: summary };
  return { label: hit[1], text: summary.replace(hit[2], '') };
}

export type ViewItem =
  | { type: 'user'; key: string; seq: number; event: UserEvent }
  | { type: 'assistant'; key: string; seq: number; event: AssistantEvent }
  | { type: 'decision'; key: string; seq: number; event: DecisionEvent; answer: string | null }
  /** 整轮失败：text 是给客户看的一句平和的话，raw 是原始报错（只进控制台和调试开关） */
  | { type: 'error'; key: string; seq: number; text: string; raw?: string }
  /** 客户自己停下的一轮 */
  | { type: 'stopped'; key: string; seq: number; text: string }
  | { type: 'system'; key: string; seq: number; text: string }
  | { type: 'ops'; key: string; seq: number; entries: OpEntry[]; live: boolean }
  | { type: 'agent'; key: string; seq: number; event: AgentEvent }
  | { type: 'turn_end'; key: string; seq: number; event: TurnEndEvent }
  /** 专家模式改完一处：改前改后两张图（两种模式都显示） */
  | { type: 'compare'; key: string; seq: number; event: CompareEvent }
  /** 运行行：text 是正在做的，done 是这一轮已经做完的最近几步（快速模式显示在上面） */
  | { type: 'progress'; key: 'progress'; seq: number; text: string; since: string | null; done: string[] };

export interface DeriveOptions {
  /** 这个对话的显示模式（ui.viewMode） */
  mode: VideoMode;
  /** 这个会话当前是否在跑（runner 列表的 running，加上本地刚发出、刚收到 turn_end 的修正）。 */
  running: boolean;
  /** 调试开关：显示原始报错、出错的操作和被拦下的次数（客户界面上不开） */
  debug?: boolean;
}

/** 刚发出、还没有任何进度时：先让客户知道收到了，数字员工在想（还没动手）。 */
export const DEFAULT_PROGRESS = '收到，在想怎么做…';

/** 整轮没做完时对客户说的话。中间的失败（某个操作出错、被拦下）数字员工自己会处理，不展示。 */
export const FAIL_TEXT = '这一轮没做完，可以再说一次或换个说法';

/** 客户点了“停止”的那一轮：不算没做完，只说停下了。 */
export const STOP_TEXT = '已停下，接着说要怎么改';

/** runner 停止一轮时先出这条 system，再出 turn_end（ok: false）。 */
const STOPPED_SYSTEM = '已停止';

/** 客户自己停下的轮次：返回这些轮次的 turn_end seq。 */
export function stoppedTurnSeqs(events: SessionEvent[]): Set<number> {
  const out = new Set<number>();
  let stopped = false;
  for (const e of events) {
    if (e.kind === 'user') stopped = false;
    else if (e.kind === 'system' && e.text === STOPPED_SYSTEM) stopped = true;
    else if (e.kind === 'turn_end' && stopped) {
      out.add(e.seq);
      stopped = false;
    }
  }
  return out;
}

/**
 * 一轮里只说一次“没做完”：error 事件和 turn_end.ok === false 都算整轮失败，按轮次（两条用户消息之间）去重。
 * 客户自己停下的轮次不算。返回要显示这句话的事件 seq。
 */
export function failedTurnSeqs(events: SessionEvent[]): Set<number> {
  const out = new Set<number>();
  const stopped = stoppedTurnSeqs(events);
  let shown = false;
  for (const e of events) {
    if (e.kind === 'user') shown = false;
    else if ((e.kind === 'error' || (e.kind === 'turn_end' && e.ok === false && !stopped.has(e.seq))) && !shown) {
      out.add(e.seq);
      shown = true;
    }
  }
  return out;
}

function failItem(e: SessionEvent, key: string, debug?: boolean): ViewItem {
  const raw = e.kind === 'error' ? e.text : undefined;
  return { type: 'error', key, seq: e.seq, text: debug && raw ? raw : FAIL_TEXT, ...(raw ? { raw } : {}) };
}

/**
 * 快速模式要显示的 agent 回复：每个已结束轮次里 turn_end.lastAssistantSeq 指向的那条。
 * 没有 turn_end 的轮次（例如从终端会话文件转来的事件没带 turn_end），
 * 只要这一轮已经过去（后面有新的用户消息，或会话不在跑），就取这一轮最后一条 agent 回复。
 */
export function finalAssistantSeqs(events: SessionEvent[], running: boolean): Set<number> {
  const finals = new Set<number>();
  let segment: SessionEvent[] = [];
  const close = (isLast: boolean) => {
    const ends = segment.filter((e): e is TurnEndEvent => e.kind === 'turn_end');
    if (ends.length) {
      for (const t of ends) if (typeof t.lastAssistantSeq === 'number') finals.add(t.lastAssistantSeq);
    } else if (!isLast || !running) {
      for (let i = segment.length - 1; i >= 0; i--) {
        if (segment[i].kind === 'assistant') {
          finals.add(segment[i].seq);
          break;
        }
      }
    }
  };
  for (const e of events) {
    if (e.kind === 'user' && segment.length) {
      close(false);
      segment = [];
    }
    segment.push(e);
  }
  if (segment.length) close(true);
  return finals;
}

/** 运行中的一句话进度：本轮（最后一条用户消息、最后一个 turn_end 之后）最新的 status。 */
export function progressInfo(events: SessionEvent[]): { text: string; since: string | null; seq: number } {
  let text: string | null = null;
  let since: string | null = null;
  let statusSeq = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'user') {
      since = e.ts;
      break;
    }
    if (e.kind === 'turn_end') break;
    if (e.kind === 'status' && text === null) {
      text = e.text;
      statusSeq = e.seq;
    }
  }
  const last = events.length ? events[events.length - 1].seq : 0;
  return { text: text || DEFAULT_PROGRESS, since, seq: Math.max(statusSeq, last) };
}

/** compare 事件要有改前改后两张图才显示。 */
function isCompare(e: CompareEvent): boolean {
  return typeof e.before === 'string' && !!e.before && typeof e.after === 'string' && !!e.after;
}

/** 运行行上面最多列几步做完的 */
export const DONE_STEPS = 3;

/**
 * 本轮已经做完的进度：当前这句之前的 status，去掉“正在”写成做过的事，连续重复的只留一条。
 * 只留最近 DONE_STEPS 条；当前这句（最新的 status）不算。
 */
export function doneSteps(events: SessionEvent[]): string[] {
  const texts: string[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'user' || e.kind === 'turn_end') break;
    if (e.kind === 'status') texts.unshift(e.text);
  }
  const steps: string[] = [];
  for (const t of texts.slice(0, -1)) {
    const s = t.replace(/^正在/, '').replace(/…$/, '');
    if (s && steps[steps.length - 1] !== s) steps.push(s);
  }
  return steps.slice(-DONE_STEPS);
}

function progressItem(events: SessionEvent[]): ViewItem {
  const p = progressInfo(events);
  return { type: 'progress', key: 'progress', seq: p.seq, text: p.text, since: p.since, done: doneSteps(events) };
}

/** 快速模式：客户的话、拍板卡、每轮最后那条回复（交付物做成卡）、改前改后、没做完和停下，运行中一行进度。 */
export function fastView(events: SessionEvent[], running: boolean, debug?: boolean): ViewItem[] {
  const finals = finalAssistantSeqs(events, running);
  const answers = decisionAnswers(events);
  const failed = failedTurnSeqs(events);
  const stopped = stoppedTurnSeqs(events);
  const items: ViewItem[] = [];
  for (const e of events) {
    const key = `e${e.seq}`;
    if (e.kind === 'user') items.push({ type: 'user', key, seq: e.seq, event: e });
    else if (e.kind === 'assistant' && finals.has(e.seq)) items.push({ type: 'assistant', key, seq: e.seq, event: e });
    else if (e.kind === 'decision') items.push({ type: 'decision', key, seq: e.seq, event: e, answer: answers.get(e.seq) ?? null });
    else if (e.kind === 'compare' && isCompare(e)) items.push({ type: 'compare', key, seq: e.seq, event: e });
    else if (stopped.has(e.seq)) items.push({ type: 'stopped', key, seq: e.seq, text: STOP_TEXT });
    else if (failed.has(e.seq)) items.push(failItem(e, key, debug));
  }
  if (running) items.push(progressItem(events));
  return items;
}

/** 专家模式：每段话、操作组、协作员工、系统提示、每轮用时都显示。 */
export function expertView(events: SessionEvent[], running: boolean, debug?: boolean): ViewItem[] {
  const answers = decisionAnswers(events);
  const failed = failedTurnSeqs(events);
  const stopped = stoppedTurnSeqs(events);
  const items: ViewItem[] = [];
  const tools = new Map<string, Extract<OpEntry, { kind: 'tool' }>>();
  const agentNames = new Map<string, string>();
  let group: Extract<ViewItem, { type: 'ops' }> | null = null;

  const op = (seq: number, entry: OpEntry) => {
    if (!group) {
      group = { type: 'ops', key: `ops${seq}`, seq, entries: [], live: false };
      items.push(group);
    }
    group.entries.push(entry);
  };

  for (const e of events) {
    const key = `e${e.seq}`;
    switch (e.kind) {
      case 'tool': {
        const entry = { kind: 'tool' as const, seq: e.seq, name: e.name, summary: e.summary };
        if (e.toolUseId) tools.set(e.toolUseId, entry);
        op(e.seq, entry);
        break;
      }
      case 'tool_result': {
        // 出错的结果不展示（数字员工自己会处理）；调试开关打开时照旧显示
        if (e.isError && !debug) break;
        const target = tools.get(e.toolUseId);
        if (target) target.result = { isError: !!e.isError, summary: e.summary };
        else op(e.seq, { kind: 'result', seq: e.seq, isError: !!e.isError, summary: e.summary });
        break;
      }
      case 'agent_activity':
        op(e.seq, { kind: 'activity', seq: e.seq, agentId: e.agentId, agentName: agentNames.get(e.agentId) || '协作员工', text: e.text });
        break;
      case 'status':
        op(e.seq, { kind: 'status', seq: e.seq, text: e.text });
        break;
      default: {
        group = null;
        if (e.kind === 'user') items.push({ type: 'user', key, seq: e.seq, event: e });
        else if (e.kind === 'assistant') items.push({ type: 'assistant', key, seq: e.seq, event: e });
        else if (e.kind === 'decision') items.push({ type: 'decision', key, seq: e.seq, event: e, answer: answers.get(e.seq) ?? null });
        else if (e.kind === 'compare') {
          if (isCompare(e)) items.push({ type: 'compare', key, seq: e.seq, event: e });
        } else if (e.kind === 'error') {
          if (failed.has(e.seq)) items.push(failItem(e, key, debug));
        } else if (e.kind === 'system') {
          // “已停止”由这一轮的 turn_end 说成“已停下”，不重复
          if (e.text !== STOPPED_SYSTEM) items.push({ type: 'system', key, seq: e.seq, text: e.text });
        }
        else if (e.kind === 'agent') {
          agentNames.set(e.id, e.name);
          items.push({ type: 'agent', key, seq: e.seq, event: e });
        } else if (e.kind === 'turn_end') {
          // 客户停下的一轮说“已停下”；失败的一轮只说一句“没做完”（同一轮已经说过就不再说）；做完的照旧显示用时和花费
          if (stopped.has(e.seq)) items.push({ type: 'stopped', key, seq: e.seq, text: STOP_TEXT });
          else if (e.ok === false) {
            if (failed.has(e.seq)) items.push(failItem(e, key, debug));
          } else items.push({ type: 'turn_end', key, seq: e.seq, event: e });
        }
      }
    }
  }
  const last = items[items.length - 1];
  if (running && last && last.type === 'ops') last.live = true;
  if (running) items.push(progressItem(events));
  return items;
}

/**
 * 对话停在“等你拍板”：最后一条客户消息之后有一张还没回复的拍板卡（库里已经决定或作废的不算）。
 * 正在跑的时候不算，那时状态是“正在做”。
 */
export function pendingDecision(items: ViewItem[], records: Map<string, { status: string }>, running: boolean): Extract<ViewItem, { type: 'decision' }> | null {
  if (running) return null;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.type === 'user') return null;
    if (it.type !== 'decision') continue;
    const status = it.event.decisionId ? records.get(it.event.decisionId)?.status : undefined;
    return it.answer === null && status !== '已决定' && status !== '作废' ? it : null;
  }
  return null;
}

export function deriveView(events: SessionEvent[], opts: DeriveOptions): ViewItem[] {
  return opts.mode === 'expert' ? expertView(events, opts.running, opts.debug) : fastView(events, opts.running, opts.debug);
}

/** 调试开关：地址带 ?debug=1 或 localStorage 里 vc-debug=1。 */
export function debugOn(): boolean {
  try {
    return new URLSearchParams(location.search).get('debug') === '1' || localStorage.getItem('vc-debug') === '1';
  } catch {
    return false;
  }
}

export interface AgentState {
  id: string;
  parentId?: string;
  /** 嵌套层级，顶层子代理为 0。 */
  depth: number;
  name: string;
  status: AgentEvent['status'];
  summary?: string;
  startedAt: string;
  endedAt?: string;
  steps: number;
  last?: string;
}

/** 专家模式的协作员工时间线：本会话里出现过的子代理，进行中的排前面。 */
export function agentStates(events: SessionEvent[]): AgentState[] {
  const map = new Map<string, AgentState>();
  for (const e of events) {
    if (e.kind === 'agent') {
      const cur = map.get(e.id);
      if (!cur) {
        map.set(e.id, { id: e.id, parentId: e.parentId, depth: 0, name: e.name, status: e.status, summary: e.summary, startedAt: e.ts, steps: 0, endedAt: e.status === 'running' ? undefined : e.ts });
      } else {
        cur.status = e.status;
        cur.name = e.name || cur.name;
        if (e.parentId) cur.parentId = e.parentId;
        if (e.summary) cur.summary = e.summary;
        if (e.status !== 'running') cur.endedAt = e.ts;
      }
    } else if (e.kind === 'agent_activity') {
      const cur = map.get(e.agentId);
      if (cur) {
        cur.steps += 1;
        cur.last = e.text;
      }
    }
  }
  const order = { running: 0, error: 1, done: 2 } as Record<string, number>;
  const sorted = [...map.values()].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || (a.startedAt < b.startedAt ? 1 : -1));
  // 嵌套子代理排在父代理下面，按层级缩进；父代理不在列表里的当顶层。
  const children = new Map<string, AgentState[]>();
  const roots: AgentState[] = [];
  for (const a of sorted) {
    if (a.parentId && map.has(a.parentId) && a.parentId !== a.id) {
      const list = children.get(a.parentId) || [];
      list.push(a);
      children.set(a.parentId, list);
    } else roots.push(a);
  }
  const out: AgentState[] = [];
  const walk = (a: AgentState, depth: number) => {
    if (out.includes(a)) return;
    a.depth = depth;
    out.push(a);
    for (const c of children.get(a.id) || []) walk(c, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}
