// 用量：runner 每轮结束直接写 usage 表（kind=turn），压缩上下文写 kind=compact；vc-render 往 .video-core/usage.jsonl 追加的 render 行由 runner 定期导入。
// 导入记住读到的字节偏移（meta 表 usage_jsonl_offset），每行带 ref（偏移 + 行内容哈希，UNIQUE），
// 所以多个进程同时导入、文件被换掉重写都不会重复记。旧 runner 写在 usage.jsonl 里的 turn 行也一并导入（就是旧文件的迁移）。
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { round6 } from '../events.ts';
import { isoTime } from '../util.ts';
import type { Db } from './db.ts';

export type UsageSummary = {
  totalCostUsd: number;
  /** 成片时长合计（vc-render 记的 seconds）。 */
  renderSeconds: number;
  /** 渲染用掉的时间合计（vc-render 记的 durationMs）。 */
  renderWallSeconds: number;
  turns: number;
  renders: number;
};

const OFFSET_KEY = 'usage_jsonl_offset';

export function usageFile(workspace: string): string {
  return join(workspace, '.video-core', 'usage.jsonl');
}

export function recordTurn(db: Db, row: { ts: string; sessionId: string; source: string; costUsd: number | null; durationMs: number }): void {
  db.run(
    "INSERT INTO usage (ts, kind, session_id, source, cost_usd, duration_ms) VALUES (?, 'turn', ?, ?, ?, ?)",
    row.ts,
    row.sessionId,
    row.source,
    row.costUsd,
    Math.round(row.durationMs),
  );
}

/** 压缩上下文那次调用的花费（docs/mvp.md“会话压缩”）：计入花费和额度，不算对话轮数。 */
export function recordCompact(db: Db, row: { ts: string; sessionId: string; source: string; costUsd: number | null; durationMs: number }): void {
  db.run(
    "INSERT INTO usage (ts, kind, session_id, source, cost_usd, duration_ms) VALUES (?, 'compact', ?, ?, ?, ?)",
    row.ts,
    row.sessionId,
    row.source,
    row.costUsd,
    Math.round(row.durationMs),
  );
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n;
};

/** 把 usage.jsonl 里新增的完整行导进来，返回新导入的行数。 */
export function importUsageFile(db: Db, workspace: string): number {
  const file = usageFile(workspace);
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return 0;
  }
  const saved = Number(db.getMeta(OFFSET_KEY) ?? 0) || 0;
  // 文件比记下的偏移还短：被换掉或截断了，从头再看一遍（ref 去重）
  const start = size < saved ? 0 : saved;
  if (size === start) return 0;
  const buf = Buffer.alloc(size - start);
  const fd = openSync(file, 'r');
  try {
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, start + got);
      if (!n) break;
      got += n;
    }
  } finally {
    closeSync(fd);
  }
  const last = buf.lastIndexOf(0x0a);
  if (last < 0) return 0; // 还没有完整的一行
  type Line = { ts: string; kind: string; sessionId: string | null; source: string | null; cost: number | null; ms: number | null; seconds: number | null; ref: string };
  const lines: Line[] = [];
  for (let pos = 0; pos <= last; ) {
    const nl = buf.indexOf(0x0a, pos);
    const raw = buf.subarray(pos, nl);
    const offset = start + pos;
    pos = nl + 1;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(raw.toString('utf8'));
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object' || (obj.kind !== 'render' && obj.kind !== 'turn')) continue;
    lines.push({
      ts: typeof obj.ts === 'string' && obj.ts ? obj.ts : isoTime(),
      kind: obj.kind,
      sessionId: typeof obj.sessionId === 'string' ? obj.sessionId : null,
      source: typeof obj.source === 'string' ? obj.source : null,
      cost: num(obj.costUsd),
      ms: num(obj.durationMs),
      seconds: num(obj.seconds),
      ref: `usage.jsonl:${offset}:${createHash('sha1').update(raw).digest('hex').slice(0, 12)}`,
    });
  }
  const end = start + last + 1;
  return db.tx(() => {
    let added = 0;
    for (const l of lines) {
      added += db.run(
        'INSERT OR IGNORE INTO usage (ts, kind, session_id, source, cost_usd, duration_ms, seconds, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        l.ts,
        l.kind,
        l.sessionId,
        l.source,
        l.cost,
        l.ms === null ? null : Math.round(l.ms),
        l.seconds,
        l.ref,
      );
    }
    const current = Number(db.getMeta(OFFSET_KEY) ?? 0) || 0;
    if (end > current || current > size) db.setMeta(OFFSET_KEY, String(end));
    return added;
  });
}

export function summarizeUsage(db: Db): UsageSummary {
  const r = db.get<Record<string, number>>(`
    SELECT COALESCE(SUM(cost_usd), 0) AS cost,
      COALESCE(SUM(kind = 'turn'), 0) AS turns,
      COALESCE(SUM(kind = 'render'), 0) AS renders,
      COALESCE(SUM(CASE WHEN kind = 'render' THEN seconds END), 0) AS seconds,
      COALESCE(SUM(CASE WHEN kind = 'render' THEN duration_ms END), 0) AS wall
    FROM usage`)!;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    totalCostUsd: round6(Number(r.cost)),
    renderSeconds: r3(Number(r.seconds)),
    renderWallSeconds: r3(Number(r.wall) / 1000),
    turns: Number(r.turns),
    renders: Number(r.renders),
  };
}
