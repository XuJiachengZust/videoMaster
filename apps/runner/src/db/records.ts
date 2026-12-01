// runner 的两张表：material（素材，也就是知识库条目，用在哪里另记在 knowledge_use）和 session（会话索引）。
// material 由 runner 和 vc knowledge 一起写（vc 加条目、改队列状态，runner 处理），都走这里的函数；session 只有 runner 写。
import type { Source } from '../events.ts';
import type { Material } from '../material.ts';
import { isoTime, stamp } from '../util.ts';
import type { Db, Param } from './db.ts';

export type SessionEntry = {
  id: string;
  source: Source;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** 续接用的 Claude 会话 id；新会话第一轮用它当 sessionId。 */
  claudeSessionId: string;
  /** 用过的 Claude 会话 id，都不再当终端会话列出。 */
  aliases: string[];
  /** 会话文件已导入（或本 runner 跑过）到的字节偏移。 */
  cursor: number;
  /** 正在跑一轮；启动时还为 true 说明上次没跑完就退出了。 */
  activeTurn?: boolean;
  /** 绑定的视频（CNT-XXXX），没绑为 null。 */
  content?: string | null;
  /** 这个对话涉及的所有视频：绑定的加上数字员工真的动过的（docs/mvp.md“网页工作台的组织”）。 */
  videos?: string[];
};

type R = Record<string, any>;

function parse<T>(text: unknown, fallback: T): T {
  try {
    return JSON.parse(String(text)) as T;
  } catch {
    return fallback;
  }
}

// ---------- material（素材 = 知识库条目） ----------

/** 整条写回时写的列（source_key、search_text 由各自的函数单独写，整条写回不动它们）。 */
const MATERIAL_COLUMNS = [
  'id', 'name', 'kind', 'scope', 'path', 'size', 'status', 'steps', 'meta', 'outputs', 'thumbnail', 'error', 'origin', 'via',
  'platform', 'source_url', 'title', 'uploader', 'published_at', 'duration', 'stats', 'cover', 'texts', 'sheets', 'video_deleted',
  'error_code', 'customer_message', 'job', 'keep_until', 'chars', 'customer_upload', 'created_at', 'updated_at',
] as const;
const COLS = MATERIAL_COLUMNS.join(', ');
const MARKS = MATERIAL_COLUMNS.map(() => '?').join(', ');
const UPDATES = MATERIAL_COLUMNS.filter((c) => c !== 'id' && c !== 'created_at')
  .map((c) => `${c} = excluded.${c}`)
  .join(', ');

function materialParams(m: Material): Param[] {
  return [
    m.id,
    m.name,
    m.kind,
    m.scope,
    m.path,
    m.size,
    m.status,
    JSON.stringify(m.steps ?? []),
    JSON.stringify(m.meta ?? {}),
    JSON.stringify(m.outputs ?? {}),
    m.thumbnail ?? null,
    m.error ?? null,
    m.origin ?? 'upload',
    m.via ?? 'web',
    m.platform ?? null,
    m.sourceUrl ?? null,
    m.title ?? null,
    m.uploader ?? null,
    m.publishedAt ?? null,
    m.duration ?? null,
    m.stats ? JSON.stringify(m.stats) : null,
    m.cover ?? null,
    JSON.stringify(m.texts ?? []),
    JSON.stringify(m.sheets ?? []),
    Boolean(m.videoDeleted),
    m.errorCode ?? null,
    m.customerMessage ?? null,
    m.job ?? null,
    m.keepUntil ?? null,
    m.chars ?? null,
    m.customerUpload ? JSON.stringify(m.customerUpload) : null,
    m.created || isoTime(),
    isoTime(),
  ];
}

function toMaterial(r: R, usedBy: string[]): Material {
  const m: Material = {
    id: r.id,
    name: r.name,
    kind: r.kind,
    scope: r.scope,
    path: r.path,
    size: Number(r.size),
    created: r.created_at,
    status: r.status,
    steps: parse(r.steps, []),
    meta: parse(r.meta, {}),
    outputs: parse(r.outputs, {}),
    origin: r.origin,
    via: r.via,
    platform: r.platform ?? null,
    sourceUrl: r.source_url ?? null,
    title: r.title ?? null,
    uploader: r.uploader ?? null,
    publishedAt: r.published_at ?? null,
    duration: r.duration === null || r.duration === undefined ? null : Number(r.duration),
    stats: r.stats ? parse(r.stats, null) : null,
    cover: r.cover ?? null,
    texts: parse(r.texts, []),
    sheets: parse(r.sheets, []),
    videoDeleted: Boolean(r.video_deleted),
    usedBy,
    errorCode: r.error_code ?? null,
    customerMessage: r.customer_message ?? null,
    job: r.job ?? null,
    keepUntil: r.keep_until ?? null,
    chars: r.chars === null || r.chars === undefined ? null : Number(r.chars),
    customerUpload: r.customer_upload ? parse(r.customer_upload, null) : null,
  };
  if (r.thumbnail) m.thumbnail = r.thumbnail;
  if (r.error !== null && r.error !== undefined) m.error = r.error;
  return m;
}

function usedByOf(db: Db, ids?: string[]): Map<string, string[]> {
  const rows =
    ids && ids.length === 1
      ? db.all<R>('SELECT material_id, target FROM knowledge_use WHERE material_id = ? ORDER BY linked_at, target', ids[0])
      : db.all<R>('SELECT material_id, target FROM knowledge_use ORDER BY linked_at, target');
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.material_id, [...(out.get(r.material_id) ?? []), r.target]);
  return out;
}

/** 整条写回（没有就插入）。 */
export function saveMaterial(db: Db, m: Material): void {
  db.run(`INSERT INTO material (${COLS}) VALUES (${MARKS}) ON CONFLICT (id) DO UPDATE SET ${UPDATES}`, ...materialParams(m));
}

/**
 * 新登记一条：在同一个写事务里分配编号（<时间>-<序号>，多个进程同时登记也不会撞）并插入。
 * build 拿到编号后给出整条记录；sourceKey 是去重用的键（平台:作品编号，或规范化后的网址）。
 */
export function insertMaterial(db: Db, now: number, build: (id: string) => Material, sourceKey: string | null = null): Material {
  return db.tx(() => {
    const count = Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM material')?.n ?? 0);
    let id = '';
    for (let n = count + 1; ; n++) {
      id = `${stamp(now)}-${String(n).padStart(3, '0')}`;
      if (!db.get('SELECT 1 FROM material WHERE id = ?', id)) break;
    }
    const m = build(id);
    saveMaterial(db, m);
    if (sourceKey) db.run('UPDATE material SET source_key = ? WHERE id = ?', sourceKey, id);
    return m;
  });
}

/** 迁移用：编号或路径已经在库里的跳过。返回是否插入。 */
export function insertMaterialIfNew(db: Db, m: Material): boolean {
  return db.run(`INSERT OR IGNORE INTO material (${COLS}) VALUES (${MARKS})`, ...materialParams(m)) > 0;
}

export function getMaterial(db: Db, id: string): Material | null {
  const r = db.get<R>('SELECT * FROM material WHERE id = ?', id);
  return r ? toMaterial(r, usedByOf(db, [id]).get(id) ?? []) : null;
}

export type MaterialFilter = { origin?: string | null; scope?: string | null; q?: string | null };

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** 按登记顺序列出；q 按空白拆成几个词，每个词都要出现在名字、标题、作者或正文里。 */
export function loadMaterials(db: Db, filter: MaterialFilter = {}): Material[] {
  const where: string[] = [];
  const params: Param[] = [];
  if (filter.origin) {
    where.push('origin = ?');
    params.push(filter.origin);
  }
  if (filter.scope) {
    where.push('scope = ?');
    params.push(filter.scope);
  }
  for (const word of (filter.q ?? '').split(/\s+/).filter(Boolean)) {
    where.push("(name || ' ' || COALESCE(title, '') || ' ' || COALESCE(uploader, '') || ' ' || COALESCE(search_text, '')) LIKE ? ESCAPE '\\'");
    params.push(`%${likeEscape(word)}%`);
  }
  const used = usedByOf(db);
  return db
    .all<R>(`SELECT * FROM material${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY rowid`, ...params)
    .map((r) => toMaterial(r, used.get(r.id) ?? []));
}

export function materialPaths(db: Db): Set<string> {
  return new Set(db.all<{ path: string }>('SELECT path FROM material').map((r) => r.path));
}

/** 去重：同一个键（平台:作品编号，或规范化后的网址）的最早一条。 */
export function findMaterialByKey(db: Db, key: string): Material | null {
  const r = db.get<{ id: string }>('SELECT id FROM material WHERE source_key = ? ORDER BY rowid LIMIT 1', key);
  return r ? getMaterial(db, r.id) : null;
}

/** 只改归属（vc knowledge set --scope），别的字段不动。 */
export function setMaterialScope(db: Db, id: string, scope: string): void {
  db.run('UPDATE material SET scope = ?, updated_at = ? WHERE id = ?', scope, isoTime(), id);
}

export function setSourceKey(db: Db, id: string, key: string | null): void {
  db.run('UPDATE material SET source_key = ? WHERE id = ?', key, id);
}

export function setSearchText(db: Db, id: string, text: string | null): void {
  db.run('UPDATE material SET search_text = ? WHERE id = ?', text, id);
}

/** 领一条排队的（最早的）改成 processing；没有返回 null。多个进程同时领也只有一个领到。 */
export function claimNextMaterial(db: Db): Material | null {
  const id = db.tx(() => {
    const r = db.get<{ id: string }>("SELECT id FROM material WHERE status = 'queued' ORDER BY updated_at, rowid LIMIT 1");
    if (!r) return null;
    db.run("UPDATE material SET status = 'processing', updated_at = ? WHERE id = ?", isoTime(), r.id);
    return r.id;
  });
  return id ? getMaterial(db, id) : null;
}

/** 启动时：上次处理到一半（processing）的放回队列。返回几条。 */
export function requeueProcessing(db: Db): number {
  return db.run("UPDATE material SET status = 'queued' WHERE status = 'processing'");
}

export function hasQueued(db: Db): boolean {
  return Boolean(db.get("SELECT 1 FROM material WHERE status IN ('queued', 'processing') LIMIT 1"));
}

/** 保留期到了的重新导入的视频。 */
export function expiredKeeps(db: Db, now: string): Material[] {
  return db
    .all<{ id: string }>("SELECT id FROM material WHERE keep_until IS NOT NULL AND keep_until <= ? AND status NOT IN ('queued', 'processing')", now)
    .map((r) => getMaterial(db, r.id)!)
    .filter(Boolean);
}

/** 记下这条资料用在了哪里（CNT 或 STY）；已经记过不重复。返回是不是新记的。 */
export function linkMaterial(db: Db, id: string, target: string): boolean {
  return db.run('INSERT OR IGNORE INTO knowledge_use (material_id, target, linked_at) VALUES (?, ?, ?)', id, target, isoTime()) > 0;
}

// ---------- session ----------

const SESSION_COLUMNS = 'id, source, title, claude_session_id, aliases, cursor, active_turn, created_at, updated_at, content, videos';

function sessionParams(e: SessionEntry) {
  return [
    e.id,
    e.source,
    e.title,
    e.claudeSessionId,
    JSON.stringify(e.aliases ?? []),
    e.cursor ?? 0,
    Boolean(e.activeTurn),
    e.createdAt,
    e.updatedAt,
    e.content ?? null,
    JSON.stringify(e.videos ?? []),
  ];
}

export function saveSession(db: Db, e: SessionEntry): void {
  db.run(
    `INSERT INTO session (${SESSION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET source = excluded.source, title = excluded.title, claude_session_id = excluded.claude_session_id,
       aliases = excluded.aliases, cursor = excluded.cursor, active_turn = excluded.active_turn, updated_at = excluded.updated_at,
       content = excluded.content, videos = excluded.videos`,
    ...sessionParams(e),
  );
}

export function insertSessionIfNew(db: Db, e: SessionEntry): boolean {
  return db.run(`INSERT OR IGNORE INTO session (${SESSION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...sessionParams(e)) > 0;
}

export function loadSessions(db: Db): SessionEntry[] {
  return db.all<R>('SELECT * FROM session ORDER BY rowid').map((r) => ({
    id: r.id,
    source: r.source,
    title: r.title,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    claudeSessionId: r.claude_session_id,
    aliases: parse<string[]>(r.aliases, []),
    cursor: Number(r.cursor) || 0,
    activeTurn: Boolean(r.active_turn),
    content: r.content ?? null,
    videos: parse<string[]>(r.videos, []),
  }));
}
