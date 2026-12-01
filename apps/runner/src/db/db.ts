// 客户库 .video-core/vc.db（node:sqlite，同步 API）。
// 每个连接：journal_mode=WAL、busy_timeout=5000、foreign_keys=ON；写事务一律 BEGIN IMMEDIATE，而且要短
// （读大文件、起子进程放到事务外面）。打开时按 PRAGMA user_version 自动升级表结构，见 schema.ts。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './schema.ts';

export type Param = SQLInputValue | boolean | undefined;
export type Row = Record<string, unknown>;

/** 给用户看的错误（参数不对、编号不存在、状态不允许……）：vc 打到 stderr、退出码 1；runner 转成 400 或 system 事件。 */
export class VcError extends Error {}

export const DB_FILE = 'vc.db';

export function dbPath(workspace: string): string {
  return join(workspace, '.video-core', DB_FILE);
}

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

export function isBusy(err: unknown): boolean {
  const code = Number((err as { errcode?: unknown })?.errcode);
  if (Number.isFinite(code) && ((code & 0xff) === SQLITE_BUSY || (code & 0xff) === SQLITE_LOCKED)) return true;
  return /database is locked|database table is locked/i.test(String((err as Error)?.message ?? ''));
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms: number): void {
  Atomics.wait(sleeper, 0, 0, ms);
}

/**
 * busy_timeout 管不到的几处（新库第一次切 WAL、WAL 恢复时）会直接报 busy，这里再兜一层重试。
 * 只重试 busy／locked，最多等 timeoutMs。
 */
export function retryBusy<T>(fn: () => T, timeoutMs = 5000): T {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return fn();
    } catch (err) {
      if (!isBusy(err) || Date.now() > until) throw err;
      sleepSync(10 + Math.random() * 30);
    }
  }
}

function bind(params: Param[]): SQLInputValue[] {
  return params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

export class Db {
  readonly file: string;
  readonly raw: DatabaseSync;
  closed = false;
  private stmts = new Map<string, StatementSync>();
  private inTx = false;

  constructor(file: string) {
    this.file = file;
    this.raw = new DatabaseSync(file);
    // busy_timeout 要在切 WAL 之前设，切换时也要等锁
    this.raw.exec('PRAGMA busy_timeout = 5000');
    const mode = retryBusy(() => this.raw.prepare('PRAGMA journal_mode = WAL').get())?.journal_mode;
    if (mode !== 'wal') console.error(`[vc.db] 没能切到 WAL（当前 ${String(mode)}），并发写会更容易等锁`);
    this.raw.exec('PRAGMA synchronous = NORMAL');
    this.raw.exec('PRAGMA foreign_keys = ON');
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** 执行一条写语句，返回改动行数。 */
  run(sql: string, ...params: Param[]): number {
    return Number(retryBusy(() => this.stmt(sql).run(...bind(params))).changes);
  }

  get<T = Row>(sql: string, ...params: Param[]): T | undefined {
    return this.stmt(sql).get(...bind(params)) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: Param[]): T[] {
    return this.stmt(sql).all(...bind(params)) as T[];
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /** 写事务（BEGIN IMMEDIATE）。嵌套调用并进外层事务。fn 里只做数据库读写，别做慢事。 */
  tx<T>(fn: () => T): T {
    if (this.inTx) return fn();
    retryBusy(() => this.raw.exec('BEGIN IMMEDIATE'));
    this.inTx = true;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // 已经回滚了
      }
      throw err;
    } finally {
      this.inTx = false;
    }
  }

  getMeta(key: string): string | null {
    return this.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  version(): number {
    return Number(this.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stmts.clear();
    this.raw.close();
  }
}

/** 按 user_version 升级。读文件之类的准备工作（prepare）在事务外做；事务里再确认一次版本，多个进程同时打开也只升级一次。 */
export function migrate(db: Db, workspace: string, migrations: Migration[] = MIGRATIONS): void {
  const target = migrations.at(-1)?.version ?? 0;
  const tooNew = (v: number) => new VcError(`客户库版本 ${v} 比这个程序认识的 ${target} 新，先升级 runner／vc`);
  const before = db.version();
  if (before > target) throw tooNew(before);
  if (before === target) return;
  const prepared = new Map<number, unknown>();
  for (const m of migrations) if (m.version > before && m.prepare) prepared.set(m.version, m.prepare(workspace));
  db.tx(() => {
    const now = db.version();
    if (now > target) throw tooNew(now);
    for (const m of migrations) {
      if (m.version <= now) continue;
      m.up(db, m.version > before ? prepared.get(m.version) : m.prepare?.(workspace));
      db.exec(`PRAGMA user_version = ${m.version}`);
    }
  });
}

/** 打开工作区的客户库（没有就建），自动升级表结构。 */
export function openDb(workspace: string, migrations: Migration[] = MIGRATIONS): Db {
  mkdirSync(join(workspace, '.video-core'), { recursive: true });
  const db = new Db(dbPath(workspace));
  try {
    migrate(db, workspace, migrations);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

export type Prefix = 'IP' | 'ACC' | 'CNT' | 'DEC' | 'STY';

export function formatId(prefix: Prefix, n: number): string {
  return `${prefix}-${String(n).padStart(4, '0')}`;
}

/**
 * 分配编号：要在 db.tx（BEGIN IMMEDIATE）里调用，和插入记录放在同一个事务。不复用，跳过已被占用的
 * （表里已有的，或 taken 说占了的，比如同名文件已经在磁盘上）。
 */
export function allocateId(db: Db, prefix: Prefix, table: string, taken?: (id: string) => boolean): string {
  for (;;) {
    db.run('INSERT INTO counter (prefix, last) VALUES (?, 0) ON CONFLICT (prefix) DO NOTHING', prefix);
    const row = db.get<{ last: number }>('UPDATE counter SET last = last + 1 WHERE prefix = ? RETURNING last', prefix);
    const id = formatId(prefix, Number(row!.last));
    if (!db.get(`SELECT 1 FROM ${table} WHERE id = ?`, id) && !taken?.(id)) return id;
  }
}
