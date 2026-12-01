// 决策：一次需要客户拍板的事一页（决策页），库里存元数据和结果，页面存问题、选项、成果快照全文和结果。
// 页面在发起时写好，记录结果（或作废）时只改头部的“状态”一格并填“结果”一节，之后不再改。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { kindOf } from '../material.ts';
import { findExecutable } from '../proc.ts';
import { isoTime } from '../util.ts';
import { getContent, mustContent } from './archive.ts';
import { allocateId, VcError, type Db } from './db.ts';
import { abs, workspaceRel, writeFileAtomic } from './paths.ts';
import { DECISION_KINDS, DECISION_STATUSES, SOURCES } from './schema.ts';

export type DecisionKind = (typeof DECISION_KINDS)[number];
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export type DecisionSource = (typeof SOURCES)[number];
export type DecisionOption = { id: string; label: string; detail: string };
export type SnapshotType = '文本' | '视频' | '图片' | '音频' | '文件';
export type Snapshot = {
  path: string;
  type: SnapshotType;
  size: number;
  sha256: string;
  durationSec?: number;
  width?: number;
  height?: number;
};
export type DecisionResult = {
  source: DecisionSource;
  actor: string;
  optionId: string | null;
  words: string;
  sessionId: string | null;
  /** 选的是 confirm 选项。 */
  confirmed: boolean;
};
export type Decision = {
  id: string;
  kind: DecisionKind;
  title: string;
  status: DecisionStatus;
  /** 所属视频编号。 */
  content: string | null;
  createdAt: string;
  /** 记录结果或作废的时间。 */
  decidedAt: string | null;
  /** 决策页，相对工作区。 */
  page: string;
  question: string;
  options: DecisionOption[];
  allowText: boolean;
  snapshots: Snapshot[];
  result: DecisionResult | null;
  /** 作废原因。 */
  reason: string | null;
};

type R = Record<string, any>;

function parseJson<T>(text: unknown, fallback: T): T {
  try {
    return JSON.parse(String(text)) as T;
  } catch {
    return fallback;
  }
}

const decisionOf = (r: R): Decision => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  status: r.status,
  content: r.content_id ?? null,
  createdAt: r.created_at,
  decidedAt: r.closed_at ?? null,
  page: r.page,
  question: r.question,
  options: parseJson<DecisionOption[]>(r.options, []),
  allowText: Boolean(r.allow_text),
  snapshots: parseJson<Snapshot[]>(r.snapshots, []),
  result:
    r.status === '已决定'
      ? {
          source: r.source,
          actor: r.actor ?? '',
          optionId: r.option_id ?? null,
          words: r.words ?? '',
          sessionId: r.session_id ?? null,
          confirmed: Boolean(r.confirmed),
        }
      : null,
  reason: r.reason ?? null,
});

const SELECT = 'SELECT d.* FROM decision d';

export function getDecision(db: Db, id: string): Decision | null {
  const r = db.get<R>(`${SELECT} WHERE d.id = ?`, id);
  return r ? decisionOf(r) : null;
}

export function listDecisions(db: Db, filter: { content?: string | null; status?: string | null } = {}): Decision[] {
  if (filter.status && !(DECISION_STATUSES as readonly string[]).includes(filter.status)) {
    throw new VcError(`状态只能是 ${DECISION_STATUSES.join('、')}：${filter.status}`);
  }
  const where: string[] = [];
  const params: string[] = [];
  if (filter.content) {
    where.push('d.content_id = ?');
    params.push(filter.content);
  }
  if (filter.status) {
    where.push('d.status = ?');
    params.push(filter.status);
  }
  const sql = `${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY d.id`;
  return db.all<R>(sql, ...params).map(decisionOf);
}

// ---------- 选项 ----------

const OPTION_ID = /^[^\s=]{1,32}$/;

/** `<id>=<文字>[:<说明>]`：第一个 = 前是 id，之后第一个英文冒号前是文字、后是说明。 */
export function parseOption(raw: string): DecisionOption {
  const eq = raw.indexOf('=');
  if (eq <= 0) throw new VcError(`--option 要写成 <id>=<文字>[:<说明>]：${raw}`);
  const id = raw.slice(0, eq).trim();
  const rest = raw.slice(eq + 1);
  const colon = rest.indexOf(':');
  const label = (colon >= 0 ? rest.slice(0, colon) : rest).trim();
  const detail = colon >= 0 ? rest.slice(colon + 1).trim() : '';
  if (!OPTION_ID.test(id)) throw new VcError(`选项 id 不能为空、不能有空格，最多 32 个字符：${raw}`);
  if (!label) throw new VcError(`选项缺少文字：${raw}`);
  return { id, label, detail };
}

// ---------- “确认” ----------

/**
 * 确认类决策只给一个选项，id 固定是 confirm。记录时带 --option confirm（网页上点了这个按钮）就是确认：
 * 脚本、成片类决策这时把内容状态改为“已确认”。要改的意见不带 --option、原话照记。不按原话的字眼猜。
 */
export const CONFIRM = 'confirm';

/** 这几类决策的发起和确认会改内容状态（待确认 → 已确认）。 */
const CONFIRMS_CONTENT = new Set<string>(['脚本', '成片']);

// ---------- 快照 ----------

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.json', '.jsonc', '.srt', '.vtt', '.csv', '.tsv', '.yaml', '.yml', '.html', '.htm', '.xml']);
const MAX_TEXT = 2 * 1024 * 1024;
const FENCE_LANG: Record<string, string> = { '.md': 'markdown', '.markdown': 'markdown', '.json': 'json', '.jsonc': 'jsonc', '.yaml': 'yaml', '.yml': 'yaml', '.html': 'html', '.htm': 'html', '.xml': 'xml', '.csv': 'csv' };

function sha256File(file: string): string {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function utf8(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/** ffprobe 取时长和尺寸；没有 ffprobe 或读不出来就不记。 */
function probe(file: string, env: NodeJS.ProcessEnv): { durationSec?: number; width?: number; height?: number } {
  const ffprobe = findExecutable('ffprobe', env);
  if (!ffprobe) return {};
  const out = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], {
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
  if (out.status !== 0) return {};
  try {
    const data = JSON.parse(out.stdout || '{}') as { format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number }[] };
    const video = (data.streams ?? []).find((s) => s.codec_type === 'video' && s.width);
    const duration = Number(data.format?.duration);
    return {
      ...(Number.isFinite(duration) && duration > 0 ? { durationSec: Math.round(duration * 100) / 100 } : {}),
      ...(video ? { width: video.width, height: video.height } : {}),
    };
  } catch {
    return {};
  }
}

/** 读一个快照文件：文本给全文，媒体和其他文件只记元数据。 */
export function readSnapshot(workspace: string, rel: string, env: NodeJS.ProcessEnv): { snapshot: Snapshot; text: string | null } {
  const file = abs(workspace, rel);
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new VcError(`快照文件不存在：${rel}`);
  }
  if (!st.isFile()) throw new VcError(`快照要是文件：${rel}`);
  const kind = kindOf(rel);
  const base = { path: rel, size: st.size };
  if (kind === 'video' || kind === 'audio' || kind === 'image') {
    const meta = probe(file, env);
    if (kind === 'image') delete meta.durationSec;
    if (kind === 'audio') {
      delete meta.width;
      delete meta.height;
    }
    const type: SnapshotType = kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '图片';
    return { snapshot: { ...base, type, sha256: sha256File(file), ...meta }, text: null };
  }
  const ext = extname(rel).toLowerCase();
  if (st.size <= MAX_TEXT) {
    const buf = readFileSync(file);
    const text = utf8(buf);
    if (text !== null) {
      return { snapshot: { ...base, type: '文本', sha256: createHash('sha256').update(buf).digest('hex') }, text };
    }
  } else if (TEXT_EXT.has(ext)) {
    throw new VcError(`文本文件超过 2 MB，不适合抄进决策页：${rel}`);
  }
  return { snapshot: { ...base, type: '文件', sha256: sha256File(file) }, text: null };
}

// ---------- 决策页 ----------

export function pagePath(id: string, contentId: string | null): string {
  return contentId ? `operations/contents/${contentId}/decisions/${id}.md` : `operations/decisions/${id}.md`;
}

const cell = (s: string | null | undefined) => (s ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || '—';

function sizeText(n: number): string {
  if (n < 1024) return `${n} 字节`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${n} 字节（${v.toFixed(1)} ${units[u]}）`;
}

function fenced(text: string, path: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const lang = FENCE_LANG[extname(path).toLowerCase()] ?? 'text';
  return `${fence}${lang}\n${text.endsWith('\n') ? text : text + '\n'}${fence}`;
}

const PENDING = '待决定。\n';

function renderPage(d: Decision, contentTitle: string | null, texts: Map<string, string | null>): string {
  const lines: string[] = [];
  lines.push(`# ${d.id} ${cell(d.title)}`, '');
  lines.push('| 项目 | 内容 |', '| --- | --- |');
  lines.push(`| 编号 | ${d.id} |`);
  lines.push(`| 类型 | ${d.kind} |`);
  lines.push(`| 所属视频 | ${d.content ? cell(`${d.content} ${contentTitle ?? ''}`) : '无'} |`);
  lines.push(`| 发起时间 | ${d.createdAt} |`);
  lines.push(`| 状态 | 待决定 |`, '');
  lines.push('## 问题', '', d.question.trim(), '');
  lines.push('## 选项', '');
  if (d.options.length) {
    lines.push('| 编号 | 选项 | 说明 |', '| --- | --- | --- |');
    for (const o of d.options) lines.push(`| \`${o.id}\` | ${cell(o.label)} | ${o.detail ? cell(o.detail) : ''} |`);
    lines.push('', d.allowText ? '也可以直接回复文字。' : '只从上面的选项里选。', '');
  } else {
    lines.push('没有固定选项，直接回复文字。', '');
  }
  lines.push('## 快照', '');
  if (!d.snapshots.length) lines.push('发起时没有附成果文件。', '');
  else lines.push('发起时成果的原样；成果文件之后再改，这里不变。', '');
  d.snapshots.forEach((s, i) => {
    lines.push(`### ${i + 1}. \`${s.path}\``, '');
    lines.push('| 项目 | 内容 |', '| --- | --- |');
    lines.push(`| 类型 | ${s.type} |`);
    lines.push(`| 大小 | ${sizeText(s.size)} |`);
    lines.push(`| sha256 | \`${s.sha256}\` |`);
    if (s.durationSec !== undefined) lines.push(`| 时长 | ${s.durationSec} 秒 |`);
    if (s.width && s.height) lines.push(`| 尺寸 | ${s.width}×${s.height} |`);
    lines.push('');
    if (s.type === '文本') {
      const text = texts.get(s.path);
      if (typeof text === 'string') lines.push(fenced(text, s.path), '');
      else lines.push('（决策页在记录结果前丢失，全文没能保留，只剩上面的 sha256。）', '');
    }
  });
  lines.push('## 结果', '', PENDING);
  return lines.join('\n');
}

function quote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');
}

function resultSection(d: Decision): string {
  if (d.status === '作废') {
    return `已作废（${d.decidedAt}）${d.reason ? `：${cell(d.reason)}` : ''}。\n`;
  }
  const r = d.result!;
  const option = r.optionId ? d.options.find((o) => o.id === r.optionId) : null;
  const lines = ['| 项目 | 内容 |', '| --- | --- |'];
  lines.push(`| 时间 | ${d.decidedAt} |`);
  lines.push(`| 来源 | ${r.source} |`);
  lines.push(`| 谁 | ${cell(r.actor)} |`);
  lines.push(`| 选了 | ${option ? `\`${option.id}\` ${cell(option.label)}` : r.optionId ? `\`${r.optionId}\`` : '没选选项，直接回复文字'} |`);
  if (r.sessionId) lines.push(`| 会话 | ${cell(r.sessionId)} |`);
  if (r.confirmed && CONFIRMS_CONTENT.has(d.kind) && d.content) lines.push(`| 内容状态 | ${d.content} 改为已确认 |`);
  lines.push('', '客户原话：', '', quote(r.words), '');
  return lines.join('\n');
}

/** 记录结果后改页面：头部状态一格、结果一节。页面丢了就按库里的信息重建（文本快照全文就没了）。 */
function writeResult(db: Db, workspace: string, d: Decision): void {
  const file = abs(workspace, d.page);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    text = renderPage(d, d.content ? (getContent(db, d.content)?.title ?? null) : null, new Map());
  }
  text = text.replace('\n| 状态 | 待决定 |\n', `\n| 状态 | ${d.status} |\n`);
  const at = text.lastIndexOf('\n## 结果\n');
  const head = at >= 0 ? text.slice(0, at) : text.trimEnd() + '\n';
  writeFileAtomic(file, `${head}\n## 结果\n\n${resultSection(d)}`);
}

/** 给网页的 decision 代码块（runner 解析成 decision 事件，decision_id 成为 decisionId）。 */
export function decisionBlock(d: Decision): string {
  const spec = { decision_id: d.id, title: d.title, question: d.question, options: d.options, allow_text: d.allowText };
  return '```decision\n' + JSON.stringify(spec) + '\n```';
}

// ---------- 发起、记录、作废 ----------

export type OpenInput = {
  kind: string;
  content?: string;
  title: string;
  question: string;
  snapshots: string[];
  options: string[];
  allowText: boolean;
  cwd: string;
  env: NodeJS.ProcessEnv;
};

export function openDecision(db: Db, workspace: string, input: OpenInput): Decision {
  if (!(DECISION_KINDS as readonly string[]).includes(input.kind)) throw new VcError(`--kind 只能是 ${DECISION_KINDS.join('、')}：${input.kind || '（没给）'}`);
  const title = input.title?.trim();
  const question = input.question?.trim();
  if (!title) throw new VcError('缺少 --title');
  if (!question) throw new VcError('缺少 --question');
  const options = input.options.map(parseOption);
  if (options.length > 8) throw new VcError('选项最多 8 个');
  const dup = options.find((o, i) => options.findIndex((x) => x.id === o.id) !== i);
  if (dup) throw new VcError(`选项 id 重复：${dup.id}`);
  if (!options.length && !input.allowText) throw new VcError('至少给一个 --option，或者加 --allow-text');
  const contentId = input.content?.trim() || null;
  const contentTitle = contentId ? mustContent(db, contentId).title : null;
  // 快照在事务外读（可能是大视频）
  const rels = [...new Set(input.snapshots.map((s) => workspaceRel(workspace, s, input.cwd, '快照')))];
  const texts = new Map<string, string | null>();
  const snapshots = rels.map((rel) => {
    const { snapshot, text } = readSnapshot(workspace, rel, input.env);
    texts.set(rel, text);
    return snapshot;
  });
  const now = isoTime();
  const decision = db.tx(() => {
    if (contentId) mustContent(db, contentId);
    const id = allocateId(db, 'DEC', 'decision');
    // 发起脚本、成片确认：内容状态改为“待确认”（agent 再手动 set 一次也无妨）
    if (contentId && CONFIRMS_CONTENT.has(input.kind)) {
      db.run("UPDATE content SET status = '待确认', updated_at = ? WHERE id = ?", now, contentId);
    }
    db.run(
      `INSERT INTO decision (id, kind, content_id, title, question, options, allow_text, snapshots, page, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '待决定', ?)`,
      id,
      input.kind,
      contentId,
      title,
      question,
      JSON.stringify(options),
      input.allowText,
      JSON.stringify(snapshots),
      pagePath(id, contentId),
      now,
    );
    return getDecision(db, id)!;
  });
  try {
    writeFileAtomic(abs(workspace, decision.page), renderPage(decision, contentTitle, texts));
  } catch (err) {
    db.run("UPDATE decision SET status = '作废', closed_at = ?, reason = ? WHERE id = ?", isoTime(), '决策页没写成', decision.id);
    throw new VcError(`决策页没写成（${decision.id} 已作废）：${err instanceof Error ? err.message : err}`);
  }
  return decision;
}

export type CloseInput = {
  id: string;
  words: string;
  option?: string | null;
  source: string;
  actor?: string | null;
  session?: string | null;
};

export type CloseOutcome = {
  decision: Decision;
  /** 内容状态改成了什么（只有判定为确认时改成“已确认”），没改为 null。 */
  contentStatus: string | null;
  /** 决策页没写成时的原因（库里已经记上了）。 */
  pageError: string | null;
};

export function closeDecision(db: Db, workspace: string, input: CloseInput): CloseOutcome {
  const words = input.words?.trim();
  if (!words) throw new VcError('缺少 --words（客户原话）');
  if (!(SOURCES as readonly string[]).includes(input.source)) throw new VcError(`--source 只能是 ${SOURCES.join('、')}：${input.source || '（没给）'}`);
  const actor = input.actor?.trim() || '客户';
  const now = isoTime();
  const { decision, contentStatus } = db.tx(() => {
    const d = getDecision(db, input.id);
    if (!d) throw new VcError(`没有 ${input.id} 这个决策`);
    if (d.status !== '待决定') throw new VcError(`${d.id} 已经是“${d.status}”，不能再记录`);
    let option: DecisionOption | null = null;
    if (input.option) {
      option = d.options.find((o) => o.id === input.option) ?? null;
      if (!option) throw new VcError(`${d.id} 没有选项 ${input.option}（有：${d.options.map((o) => o.id).join('、') || '无'}）`);
    }
    const confirmed = option?.id === CONFIRM;
    db.run(
      `UPDATE decision SET status = '已决定', closed_at = ?, source = ?, actor = ?, option_id = ?, words = ?, session_id = ?, confirmed = ?
       WHERE id = ? AND status = '待决定'`,
      now,
      input.source,
      actor,
      option?.id ?? null,
      words,
      input.session?.trim() || null,
      confirmed,
      d.id,
    );
    let contentStatus: string | null = null;
    if (confirmed && CONFIRMS_CONTENT.has(d.kind) && d.content && getContent(db, d.content)) {
      db.run("UPDATE content SET status = '已确认', updated_at = ? WHERE id = ?", now, d.content);
      contentStatus = '已确认';
    }
    return { decision: getDecision(db, d.id)!, contentStatus };
  });
  return { decision, contentStatus, pageError: pageWrite(db, workspace, decision) };
}

export function cancelDecision(db: Db, workspace: string, input: { id: string; reason?: string | null }): CloseOutcome {
  const decision = db.tx(() => {
    const d = getDecision(db, input.id);
    if (!d) throw new VcError(`没有 ${input.id} 这个决策`);
    if (d.status !== '待决定') throw new VcError(`${d.id} 已经是“${d.status}”，不能作废`);
    db.run("UPDATE decision SET status = '作废', closed_at = ?, reason = ? WHERE id = ? AND status = '待决定'", isoTime(), input.reason?.trim() || null, d.id);
    return getDecision(db, d.id)!;
  });
  return { decision, contentStatus: null, pageError: pageWrite(db, workspace, decision) };
}

function pageWrite(db: Db, workspace: string, d: Decision): string | null {
  try {
    writeResult(db, workspace, d);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** 决策页存在、而且头部状态和库里一致（给 vc check 用）。 */
export function pageStatus(workspace: string, d: Decision): 'missing' | 'mismatch' | 'ok' {
  const file = abs(workspace, d.page);
  if (!existsSync(file)) return 'missing';
  const text = readFileSync(file, 'utf8');
  return text.includes(`\n| 状态 | ${d.status} |\n`) ? 'ok' : 'mismatch';
}
