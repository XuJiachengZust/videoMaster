// vc history、vc context：上下文压缩之后，数字员工按需取以前对话的原话和现在的状态（docs/mvp.md“会话压缩”）。
// 网页会话和接管过的终端会话读 .video-core/sessions/<id>.jsonl；没接管的终端会话从 Claude Code 会话文件现转。
import { homedir } from 'node:os';
import { join } from 'node:path';
import { contentFiles, getContent, listContents, type Content } from '../db/archive.ts';
import { VcError, type Db } from '../db/db.ts';
import { listDecisions } from '../db/decisions.ts';
import { loadSessions, type SessionEntry } from '../db/records.ts';
import type { RunnerEvent } from '../events.ts';
import { touches } from '../sessionmeta.ts';
import { convertEntries, listTranscripts, readEntries } from '../transcripts.ts';
import { clip, readJsonl } from '../util.ts';
import { finals } from '../workbench.ts';

export type HistoryItem = { session: string; title: string; seq: number; ts: string; who: '客户' | '数字员工'; text: string };

type Conversation = { id: string; title: string; content: string | null; videos: string[]; events: () => RunnerEvent[] };

/** 会话 id、Claude 会话 id 或用过的别名都认。 */
function matches(e: SessionEntry, id: string): boolean {
  return e.id === id || e.claudeSessionId === id || e.aliases.includes(id);
}

export function findSession(db: Db, id: string): SessionEntry | null {
  return loadSessions(db).find((e) => matches(e, id)) ?? null;
}

/** 所有对话：客户库里登记的，加上没接管的终端会话。 */
function conversations(db: Db, ws: string, env: NodeJS.ProcessEnv): Conversation[] {
  const entries = loadSessions(db);
  const claimed = new Set(entries.flatMap((e) => [e.id, e.claudeSessionId, ...e.aliases]));
  const out: Conversation[] = entries.map((e) => ({
    id: e.id,
    title: e.title,
    content: e.content ?? null,
    videos: [...new Set([...(e.content ? [e.content] : []), ...(e.videos ?? [])])],
    events: () => readJsonl<RunnerEvent>(join(ws, '.video-core', 'sessions', `${e.id}.jsonl`)),
  }));
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  for (const m of listTranscripts(claudeDir, ws)) {
    if (claimed.has(m.id)) continue;
    let cached: RunnerEvent[] | null = null;
    const events = () => (cached ??= convertEntries(readEntries(m.file).entries, { workspace: ws }));
    out.push({
      id: m.id,
      title: m.title,
      content: null,
      get videos() {
        return touches(events()).worked;
      },
      events,
    });
  }
  return out;
}

/** 有关键词时截命中处前后，没有就截开头。 */
function excerpt(text: string, words: string[], max = 300): string {
  if (!words.length || text.length <= max) return clip(text, max);
  const at = text.toLowerCase().indexOf(words[0]);
  if (at < 0) return clip(text, max);
  const start = Math.max(0, at - 100);
  const piece = text.slice(start, start + max);
  return (start > 0 ? '…' : '') + piece + (start + max < text.length ? '…' : '');
}

export function history(
  db: Db,
  ws: string,
  env: NodeJS.ProcessEnv,
  opts: { content?: string; session?: string; q?: string; limit: number },
): HistoryItem[] {
  let list = conversations(db, ws, env);
  if (opts.session) {
    const id = opts.session;
    const entry = findSession(db, id);
    list = list.filter((c) => c.id === id || c.id === entry?.id);
    if (!list.length) throw new VcError(`没有 ${id} 这个会话`);
  }
  if (opts.content) {
    const cnt = opts.content;
    list = list.filter((c) => c.videos.includes(cnt));
  }
  const words = (opts.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const items: HistoryItem[] = [];
  for (const c of list) {
    let events: RunnerEvent[];
    try {
      events = c.events();
    } catch {
      continue;
    }
    for (const e of events) {
      if (e.kind !== 'user' && e.kind !== 'assistant') continue;
      const text = e.text.trim();
      if (!text) continue;
      const lower = text.toLowerCase();
      if (!words.every((w) => lower.includes(w))) continue;
      items.push({ session: c.id, title: c.title, seq: e.seq, ts: e.ts, who: e.kind === 'user' ? '客户' : '数字员工', text: excerpt(text, words) });
    }
  }
  items.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  return opts.limit > 0 ? items.slice(-opts.limit) : items;
}

export function historyLines(items: HistoryItem[]): string[] {
  if (!items.length) return ['没找到'];
  return items.map((i) => `${i.ts.slice(0, 16).replace('T', ' ')}  《${clip(i.title, 16)}》 ${i.who}：${i.text.replace(/\s*\n\s*/g, ' ／ ')}`);
}

// ---------- vc context ----------

function videoLines(db: Db, ws: string, c: Content, label: string): string[] {
  const head = `${label} ${c.id}《${c.title}》：阶段 ${c.stage}，状态 ${c.status}${c.next ? `，下一步：${c.next}` : ''}`;
  const lines = [head];
  for (const d of listDecisions(db, { content: c.id, status: '待决定' })) lines.push(`  待决定：${d.id} ${d.kind}《${d.title}》 ${d.page}`);
  const files = contentFiles(ws, c.dir).filter((f) => !f.includes('/decisions/'));
  if (files.length) lines.push(`  成果文件：${files.join('、')}`);
  const versions = finals(ws, c.id).slice(0, 2);
  if (versions.length) {
    lines.push(`  成片：${versions.map((v) => `v${String(v.version).padStart(3, '0')} ${[v.video, v.cover].filter(Boolean).join('、')}`).join('；')}`);
  }
  return lines;
}

function briefLine(db: Db, c: Content): string {
  const waiting = listDecisions(db, { content: c.id, status: '待决定' }).length;
  return `  ${c.id}《${c.title}》 ${c.stage}／${c.status}${c.next ? `，下一步：${c.next}` : ''}${waiting ? `；待决定 ${waiting} 个` : ''}`;
}

/**
 * 现在的状态：会话绑的视频（详细）和它还涉及的视频；没绑就列它涉及的，再没有就列在做的视频。
 * session 是 runner 的会话 id 或 Claude 会话 id（hook 输入里的 session_id）。
 */
export function context(db: Db, ws: string, session: string | null): { lines: string[]; json: unknown } {
  const entry = session ? findSession(db, session) : null;
  const videos = entry ? [...new Set([...(entry.content ? [entry.content] : []), ...(entry.videos ?? [])])] : [];
  const lines: string[] = [];
  const shown: string[] = [];
  const main = entry?.content ? getContent(db, entry.content) : null;
  if (main) {
    lines.push(...videoLines(db, ws, main, '当前视频'));
    shown.push(main.id);
  }
  const others = videos.filter((id) => id !== main?.id).map((id) => getContent(db, id)).filter((c): c is Content => Boolean(c));
  if (others.length) {
    lines.push(main ? '这个对话还动过：' : '这个对话涉及的视频：');
    for (const c of others) lines.push(briefLine(db, c));
    shown.push(...others.map((c) => c.id));
  }
  if (!shown.length) {
    const doing = listContents(db).filter((c) => c.stage !== '已交付' && c.status !== '取消');
    lines.push(doing.length ? '在做的视频：' : '没有在做的视频。');
    for (const c of doing) lines.push(briefLine(db, c));
  }
  const loose = listDecisions(db, { status: '待决定' }).filter((d) => !d.content);
  for (const d of loose) lines.push(`不挂视频的待决定：${d.id} ${d.kind}《${d.title}》 ${d.page}`);
  const target = main?.id ?? (shown.length === 1 ? shown[0] : null);
  lines.push(
    `以上是现在的状态，以这里为准。以前对话的原话用 vc history${target ? ` --content ${target}` : ''} --q <关键词> 查；记录用 vc content show、vc decide list 和成果文件。`,
  );
  return { lines, json: { session: entry?.id ?? null, content: main?.id ?? null, videos: shown } };
}
