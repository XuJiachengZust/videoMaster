// 用量：工作区根目录（VC_WORKSPACE，缺省当前目录）有 .video-core/ 时，往 usage.jsonl 追加一行 render。
// seconds 是成片时长（秒），durationMs 是这次渲染花的时间（毫秒）。
import {appendFile, stat} from 'node:fs/promises';
import path from 'node:path';

// 时区写死 +08:00
export const isoBeijing = (date: Date): string =>
  new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 19) + '+08:00';

export const recordUsage = async (entry: {seconds: number; durationMs: number}, now = new Date()): Promise<string | null> => {
  const workspace = path.resolve(process.env.VC_WORKSPACE || process.cwd());
  const dir = path.join(workspace, '.video-core');
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) return null;
  const file = path.join(dir, 'usage.jsonl');
  const line = {ts: isoBeijing(now), kind: 'render', seconds: entry.seconds, durationMs: entry.durationMs};
  await appendFile(file, JSON.stringify(line) + '\n');
  return file;
};
