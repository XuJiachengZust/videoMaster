// 限额、去重和日志：每次导入（vc fetch 的平台视频、知识库的网页文章）在客户库 fetch 表记一行，kind 分开两类。
// 走到联网那一步的才占名额（counted = 1），每个工作区每天（按 +08:00 的日期）每类有各自的上限（limits.ts）；
// 查额度和占名额在同一个写事务里，并发不会超。
// 去重：同平台同作品编号（或同一条链接）之前成功过、输出目录里的文件还在，就直接复用，不联网、不占名额。
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Db } from '../db/db.ts';
import { isoTime } from '../util.ts';
import { dailyLimit, type FetchKind } from './limits.ts';
import type { ErrorCode, ExitCode, Meta, Platform } from './types.ts';

export function relOut(workspace: string, dir: string): string {
  const rel = relative(workspace, dir);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : dir;
}

export type Reservation = { rowId: number; limited: boolean };

/** 记一行（running）；count 为真时先查当天额度，够就占一个，不够返回 limited。 */
export function reserve(
  db: Db,
  workspace: string,
  row: { now: number; url: string; platform: string | null; itemId: string | null; outDir: string; count: boolean; env: NodeJS.ProcessEnv; kind?: FetchKind },
): Reservation {
  const startedAt = isoTime(row.now);
  const kind = row.kind ?? 'video';
  return db.tx(() => {
    let limited = false;
    let counted = 0;
    if (row.count) {
      const used = Number(
        db.get<{ n: number }>('SELECT COALESCE(SUM(counted), 0) AS n FROM fetch WHERE kind = ? AND substr(started_at, 1, 10) = ?', kind, startedAt.slice(0, 10))?.n ?? 0,
      );
      if (used >= dailyLimit(row.env, kind)) limited = true;
      else counted = 1;
    }
    const r = db.get<{ id: number }>(
      `INSERT INTO fetch (kind, started_at, url, platform, item_id, status, out_dir, counted) VALUES (?, ?, ?, ?, ?, 'running', ?, ?) RETURNING id`,
      kind,
      startedAt,
      row.url,
      row.platform,
      row.itemId,
      relOut(workspace, row.outDir),
      counted,
    )!;
    return { rowId: r.id, limited };
  });
}

/** 补上结果。refund：后来发现是复用的（短链解析后才知道作品编号），把名额退回去。 */
export function finish(
  db: Db,
  rowId: number,
  r: { now: number; meta: Pick<Meta, 'id' | 'status'>; error: ErrorCode | null; exitCode: ExitCode; refund?: boolean },
): void {
  db.run(
    `UPDATE fetch SET finished_at = ?, item_id = COALESCE(?, item_id), status = ?, error_code = ?, exit_code = ?${r.refund ? ', counted = 0' : ''} WHERE id = ?`,
    isoTime(r.now),
    r.meta.id,
    r.meta.status,
    r.error,
    r.exitCode,
    rowId,
  );
}

export type Reusable = { outDir: string; meta: Meta };

/** 之前成功过、文件还在的同一个作品（按平台 + 作品编号，没有编号时按链接）。 */
export function findReusable(db: Db, workspace: string, key: { platform: Platform; itemId?: string | null; url?: string | null }): Reusable | null {
  const rows = key.itemId
    ? db.all<{ out_dir: string }>("SELECT out_dir FROM fetch WHERE kind = 'video' AND status = 'ok' AND platform = ? AND item_id = ? ORDER BY id DESC LIMIT 5", key.platform, key.itemId)
    : key.url
      ? db.all<{ out_dir: string }>("SELECT out_dir FROM fetch WHERE kind = 'video' AND status = 'ok' AND platform = ? AND url = ? ORDER BY id DESC LIMIT 5", key.platform, key.url)
      : [];
  for (const row of rows) {
    const dir = isAbsolute(row.out_dir) ? row.out_dir : resolve(workspace, row.out_dir);
    if (!existsSync(join(dir, 'video.mp4'))) continue;
    try {
      const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as Meta;
      if (meta.status === 'ok' && (meta.files ?? ['video.mp4']).every((f) => existsSync(join(dir, f)))) return { outDir: dir, meta };
    } catch {
      // meta.json 坏了或不在：不复用
    }
  }
  return null;
}
