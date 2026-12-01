// Claude Code 会话文件：~/.claude/projects/<工作区路径编码>/<会话 id>.jsonl。
// 不是 runner 起的会话（比如在终端里对工作区开的 claude）只在这里，runner 从这里发现会话、把条目转成事件。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Normalizer, blockText, parseTaskNotification, round6, type EventBody, type RunnerEvent } from './events.ts';
import { parsePrompt } from './prompt.ts';
import { clip, isoTime } from './util.ts';

/** Claude Code 的目录名编码：非字母数字都换成 -，超过 200 字符截断后加哈希。 */
export function encodeProjectPath(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-');
}

const MAX_DIR = 200;

export function projectDirs(claudeConfigDir: string, workspace: string): string[] {
  const root = join(claudeConfigDir, 'projects');
  const name = encodeProjectPath(workspace);
  if (name.length <= MAX_DIR) return [join(root, name)];
  // 长路径的哈希算法不复刻，按截断前缀找
  const prefix = name.slice(0, MAX_DIR) + '-';
  try {
    return readdirSync(root)
      .filter((d) => d.startsWith(prefix))
      .map((d) => join(root, d));
  } catch {
    return [];
  }
}

export function transcriptPath(claudeConfigDir: string, workspace: string, sessionId: string): string | null {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId)) return null;
  for (const dir of projectDirs(claudeConfigDir, workspace)) {
    const file = join(dir, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/** 新会话的会话文件将来会在哪（目录可能还不存在）。 */
export function expectedTranscriptPath(claudeConfigDir: string, workspace: string, sessionId: string): string {
  const dirs = projectDirs(claudeConfigDir, workspace);
  return join(dirs[0] ?? join(claudeConfigDir, 'projects', encodeProjectPath(workspace)), `${sessionId}.jsonl`);
}

// ---------- 读取 ----------

export type Entry = { offset: number; end: number; obj: Record<string, any> };

/** 只取完整的行（以换行结尾），带字节偏移，方便从某个位置接着导入。 */
export function readEntries(file: string): { entries: Entry[]; end: number } {
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    return { entries: [], end: 0 };
  }
  const entries: Entry[] = [];
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(0x0a, start);
    if (nl < 0) break;
    const line = buf.subarray(start, nl).toString('utf8').trim();
    if (line) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') entries.push({ offset: start, end: nl + 1, obj });
      } catch {
        // 坏行跳过
      }
    }
    start = nl + 1;
  }
  return { entries, end: start };
}

const TAGGED = /^<(task-notification|command-|local-command|bash-|system-reminder|user-memory)/;
const TERMINAL = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal']);

function userText(e: Record<string, any>): string | null {
  const content = e.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some((b: any) => b?.type === 'tool_result')) return null;
  return blockText(content);
}

/** 用户真正说的话（不是工具结果、技能注入、命令回显、后台通知）。 */
export function isPrompt(e: Record<string, any>): boolean {
  if (e.type !== 'user' || e.isMeta || e.isSidechain || e.isCompactSummary) return false;
  if (e.promptSource === 'system' || e.origin?.kind === 'task-notification') return false;
  const text = userText(e);
  return text !== null && text.trim() !== '' && !TAGGED.test(text.trimStart());
}

function isNotification(e: Record<string, any>): boolean {
  if (e.type !== 'user' || e.isSidechain) return false;
  const text = userText(e);
  return e.origin?.kind === 'task-notification' || (text !== null && parseTaskNotification(text.trimStart()) !== null);
}

function isMainAssistant(e: Record<string, any>): boolean {
  return e.type === 'assistant' && !e.isSidechain;
}

function tsOf(e: Record<string, any>, fallback: string): string {
  const t = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN;
  return Number.isFinite(t) ? isoTime(t) : fallback;
}

// ---------- 转换 ----------

/**
 * 会话文件条目 → 事件。整份从头处理（子代理登记、累计花费要从头算），
 * 只把偏移不小于 from 的条目产生的事件编号输出，编号从 startSeq + 1 起。
 */
export function convertEntries(
  entries: Entry[],
  opts: {
    workspace: string;
    from?: number;
    startSeq?: number;
    /** 跳过带 [网页输入] 标记的轮次：那是 runner 自己跑的，事件已经实时记过了。 */
    skipWebTurns?: boolean;
  },
): RunnerEvent[] {
  const from = opts.from ?? 0;
  const out: RunnerEvent[] = [];
  let seq = opts.startSeq ?? 0;
  let current: Entry | null = null;
  let lastTs = isoTime(0);
  let quiet = false;
  let skipping = false;
  let crossed = from === 0;
  const emit = (body: EventBody, ts?: string): RunnerEvent => {
    if (quiet || skipping || (current && current.offset < from)) return { ...body, seq: -1, ts: ts ?? lastTs };
    const event = { ...body, seq: ++seq, ts: ts ?? lastTs } as RunnerEvent;
    out.push(event);
    return event;
  };
  const norm = new Normalizer(emit, opts.workspace);
  let open = false;
  let prevCost = 0;
  let prevDuration = 0;

  const closeAt = (i: number): { costUsd: number | null; durationMs: number } | null => {
    // 这条之后、下一句用户输入之前，主 agent 不再说话才算这一轮结束；顺便找这一轮的累计花费记录
    let cost: Record<string, any> | null = null;
    for (let j = i + 1; j < entries.length; j++) {
      const e = entries[j].obj;
      if (isPrompt(e) || isNotification(e)) break;
      if (isMainAssistant(e)) return null;
      if (e.type === 'cost-state' && !cost) cost = e;
    }
    if (!cost) return { costUsd: null, durationMs: 0 };
    const total = Number(cost.totalCostUSD);
    const duration = Number(cost.totalDuration);
    return {
      costUsd: Number.isFinite(total) ? round6(total >= prevCost ? total - prevCost : total) : null,
      durationMs: Number.isFinite(duration) ? (duration >= prevDuration ? duration - prevDuration : duration) : 0,
    };
  };

  for (let i = 0; i < entries.length; i++) {
    current = entries[i];
    if (!crossed && current.offset >= from) {
      // 导入起点之前没收尾的一轮（比如被停止的那轮）已经由 runner 收过尾，这里不再出 turn_end
      crossed = true;
      if (open) {
        quiet = true;
        norm.finish({ ok: false, costUsd: null, keepAgents: true });
        quiet = false;
        open = false;
      }
    }
    const e = current.obj;
    const ts = tsOf(e, lastTs);
    lastTs = ts;
    if (e.isSidechain) continue;
    if (e.type === 'cost-state') {
      const total = Number(e.totalCostUSD);
      const duration = Number(e.totalDuration);
      if (Number.isFinite(total)) prevCost = total;
      if (Number.isFinite(duration)) prevDuration = duration;
      continue;
    }
    if (e.type === 'user') {
      if (isPrompt(e)) {
        if (open) norm.finish({ ok: true, costUsd: null, keepAgents: true, ts });
        const p = parsePrompt(userText(e) ?? '');
        skipping = Boolean(opts.skipWebTurns) && p.source === 'web';
        emit(
          { kind: 'user', text: p.text, mode: p.mode, source: p.source, attachments: p.attachments, refs: p.refs, ...(p.intent ? { intent: p.intent } : {}), ...(p.content ? { content: p.content } : {}) },
          ts,
        );
        norm.begin();
        open = true;
      } else if (isNotification(e)) {
        if (!open) {
          norm.begin();
          open = true;
        }
        norm.push({ type: 'user', message: { content: (userText(e) ?? '').trimStart() } } as any, ts);
      } else if (!e.isMeta) {
        norm.push(e as any, ts);
      }
      continue;
    }
    if (e.type === 'assistant') {
      if (!open) {
        norm.begin();
        open = true;
      }
      norm.push(e as any, ts);
      const stop = e.message?.stop_reason;
      if (typeof stop === 'string' && TERMINAL.has(stop)) {
        const close = closeAt(i);
        if (close) {
          norm.finish({ ok: true, costUsd: close.costUsd, wallMs: close.durationMs, keepAgents: true, ts });
          open = false;
        }
      }
    }
  }
  return out;
}

export function convertTranscript(file: string, workspace: string): RunnerEvent[] {
  return convertEntries(readEntries(file).entries, { workspace });
}

/** 会话文件里最后记下的累计花费：SDK 续接时 total_cost_usd 从它接着算。 */
export function lastCostState(file: string | null): number {
  if (!file) return 0;
  const { entries } = readEntries(file);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i].obj;
    if (e.type === 'cost-state' && Number.isFinite(Number(e.totalCostUSD))) return Number(e.totalCostUSD);
  }
  return 0;
}

// ---------- 发现 ----------

export type TranscriptMeta = {
  id: string;
  file: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  mtimeMs: number;
  /** 最后一句用户输入不是网页发的，而且之后还没收尾（网页发的轮次 runner 自己知道在不在跑）。 */
  open: boolean;
};

const cache = new Map<string, { size: number; mtimeMs: number; meta: TranscriptMeta | null }>();

function readMeta(file: string, workspace: string, size: number, mtimeMs: number): TranscriptMeta | null {
  const { entries } = readEntries(file);
  let title = '';
  let customTitle = '';
  let aiTitle = '';
  let created = NaN;
  let firstCwd = '';
  let lastPrompt = -1;
  let lastPromptWeb = false;
  let lastClose = -1;
  entries.forEach(({ obj: e }, i) => {
    if (typeof e.timestamp === 'string' && !Number.isFinite(created)) created = Date.parse(e.timestamp);
    if (!firstCwd && typeof e.cwd === 'string') firstCwd = e.cwd;
    if (e.type === 'custom-title' && e.customTitle) customTitle = String(e.customTitle);
    if (e.type === 'ai-title' && e.aiTitle) aiTitle = String(e.aiTitle);
    if (isPrompt(e)) {
      lastPrompt = i;
      const p = parsePrompt(userText(e) ?? '');
      lastPromptWeb = p.source === 'web';
      if (!title) title = p.text.split('\n')[0];
    }
    const terminal = e.type === 'assistant' && !e.isSidechain && TERMINAL.has(e.message?.stop_reason);
    if (terminal || e.type === 'cost-state' || (e.type === 'system' && e.subtype === 'stop_hook_summary')) lastClose = i;
  });
  // 没说过话的会话（只有排队记录等）不列；目录名撞了的（别的路径编码相同）也不列
  if (lastPrompt < 0 || (firstCwd && firstCwd !== workspace)) return null;
  return {
    id: basename(file, '.jsonl'),
    file,
    title: clip(customTitle || aiTitle || title || '终端会话', 40),
    createdAt: isoTime(Number.isFinite(created) ? created : mtimeMs),
    updatedAt: isoTime(mtimeMs),
    mtimeMs,
    open: lastPrompt > lastClose && !lastPromptWeb,
  };
}

export function listTranscripts(claudeConfigDir: string, workspace: string): TranscriptMeta[] {
  const out: TranscriptMeta[] = [];
  for (const dir of projectDirs(claudeConfigDir, workspace)) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = join(dir, name);
      let st;
      try {
        st = statSync(file);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const hit = cache.get(file);
      if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
        if (hit.meta) out.push(hit.meta);
        continue;
      }
      const meta = readMeta(file, workspace, st.size, st.mtimeMs);
      cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, meta });
      if (meta) out.push(meta);
    }
  }
  return out;
}

export function transcriptMeta(claudeConfigDir: string, workspace: string, sessionId: string): TranscriptMeta | null {
  const file = transcriptPath(claudeConfigDir, workspace, sessionId);
  if (!file) return null;
  return listTranscripts(claudeConfigDir, workspace).find((m) => m.file === file) ?? null;
}
