// 旧文件一次性迁进库：.video-core/materials.json → material 表，.video-core/sessions/index.json → session 表。
// runner 启动时做；导完把旧文件改名成 *.migrated 留作备份（下次不再导）。usage.jsonl 不改名，由 usage.ts 按偏移导入。
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { newMaterial, type Material } from '../material.ts';
import { isoTime, stamp } from '../util.ts';
import type { Db } from './db.ts';
import { insertMaterialIfNew, insertSessionIfNew, type SessionEntry } from './records.ts';

export type LegacyReport = { materials: number; sessions: number; warnings: string[] };

function readLegacy(file: string, warnings: string[]): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    warnings.push(`${file} 不是合法 JSON，没有迁移：${err instanceof Error ? err.message : err}`);
    return undefined;
  }
}

function retire(file: string, warnings: string[]): void {
  let target = `${file}.migrated`;
  if (existsSync(target)) target = `${file}.migrated-${stamp()}`;
  try {
    renameSync(file, target);
  } catch (err) {
    warnings.push(`${file} 已导入，但没能改名（下次启动会再看一遍，重复的会跳过）：${err instanceof Error ? err.message : err}`);
  }
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

export function migrateLegacyFiles(db: Db, workspace: string): LegacyReport {
  const report: LegacyReport = { materials: 0, sessions: 0, warnings: [] };
  const dir = join(workspace, '.video-core');

  const materialsFile = join(dir, 'materials.json');
  const rawMaterials = readLegacy(materialsFile, report.warnings);
  if (rawMaterials !== undefined) {
    const items = Array.isArray(rawMaterials) ? rawMaterials : [];
    db.tx(() => {
      for (const raw of items) {
        if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.path !== 'string') continue;
        const outputs = raw.outputs && typeof raw.outputs === 'object' ? raw.outputs : {};
        const name = str(raw.name, raw.path.split('/').pop() ?? raw.path);
        const m: Material = newMaterial({
          id: raw.id,
          name,
          kind: raw.kind ?? 'other',
          scope: str(raw.scope, '_inbox'),
          path: raw.path,
          size: Number(raw.size) || 0,
          created: str(raw.created, isoTime()),
          status: raw.status ?? 'stored',
          steps: Array.isArray(raw.steps) ? raw.steps : [],
          meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
          outputs,
          ...(typeof raw.thumbnail === 'string' ? { thumbnail: raw.thumbnail } : {}),
          ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
          origin: 'upload',
          via: 'legacy',
          duration: typeof raw.meta?.duration === 'number' ? raw.meta.duration : null,
          texts: typeof outputs.transcript === 'string' ? [outputs.transcript] : [],
          sheets: typeof outputs.sheet === 'string' ? [outputs.sheet] : [],
        });
        if (!m.thumbnail && m.outputs.thumb) m.thumbnail = m.outputs.thumb;
        if (insertMaterialIfNew(db, m)) report.materials++;
      }
    });
    retire(materialsFile, report.warnings);
  }

  const indexFile = join(dir, 'sessions', 'index.json');
  const rawIndex = readLegacy(indexFile, report.warnings) as { sessions?: unknown } | undefined;
  if (rawIndex !== undefined) {
    const entries = Array.isArray(rawIndex?.sessions) ? rawIndex.sessions : [];
    db.tx(() => {
      for (const raw of entries as Record<string, any>[]) {
        if (!raw || typeof raw.id !== 'string') continue;
        const now = isoTime();
        const e: SessionEntry = {
          id: raw.id,
          source: raw.source === 'feishu' ? 'feishu' : 'web',
          title: str(raw.title, '新会话'),
          createdAt: str(raw.createdAt, now),
          updatedAt: str(raw.updatedAt, str(raw.createdAt, now)),
          claudeSessionId: str(raw.claudeSessionId, raw.id),
          aliases: Array.isArray(raw.aliases) ? raw.aliases.filter((a: unknown) => typeof a === 'string') : [raw.id],
          cursor: Number(raw.cursor) || 0,
          activeTurn: Boolean(raw.activeTurn),
        };
        if (insertSessionIfNew(db, e)) report.sessions++;
      }
    });
    retire(indexFile, report.warnings);
  }
  return report;
}
