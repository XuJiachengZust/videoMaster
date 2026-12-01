// 知识库共用：条目目录、保留时长配置、联网依赖（测试注入）、SRT 解析、目录大小。
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FetchDeps } from '../fetch/run.ts';
import type { ReadDeps } from '../fetch/read.ts';
import { isoTime } from '../util.ts';

/** 链接、文章导入的文件放 data/media/_knowledge/<条目编号>/。 */
export const KNOWLEDGE_DIR = 'data/media/_knowledge';
export const itemDir = (id: string) => `${KNOWLEDGE_DIR}/${id}`;

/** 平台视频导入时用到的文件名（和 vc fetch 的输出一致）；teardown 的产物在 evidence/ 下。 */
export const VIDEO = 'video.mp4';
export const EVIDENCE = 'evidence';

/** 联网的地方（平台视频 provider、文章 provider、HTTP、浏览器、yt-dlp），测试里注入假的。 */
export type KnowledgeDeps = FetchDeps & ReadDeps;

export const MAX_KEEP_HOURS = 6;

/** 重新导入的视频保留几小时（VC_KNOWLEDGE_KEEP_HOURS，缺省 6，最多 6）。 */
export function keepHours(env: NodeJS.ProcessEnv): number {
  const n = Number(env.VC_KNOWLEDGE_KEEP_HOURS?.trim());
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_KEEP_HOURS) : MAX_KEEP_HOURS;
}

export function keepUntil(now: number, env: NodeJS.ProcessEnv): string {
  return isoTime(now + keepHours(env) * 3600_000);
}

export const PLATFORM_NAMES: Record<string, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  bilibili: 'B 站',
  youtube: 'YouTube',
  shipinhao: '视频号',
  other: '其他平台',
  wechat: '公众号',
  web: '网页',
};

export type Cue = { start: number; end: number; text: string };

/** SRT → 字幕条（时间单位秒）。认不出的块跳过。 */
export function parseSrt(text: string): Cue[] {
  const time = (t: string) => {
    const m = /(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/.exec(t);
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000 : NaN;
  };
  const cues: Cue[] = [];
  for (const block of text.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const body = lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    const start = time(a);
    if (body && Number.isFinite(start)) cues.push({ start, end: time(b), text: body });
  }
  return cues;
}

/** 秒 → 00:12 或 1:02:03。 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** 文件开头最多 bytes 字节（按 UTF-8，截断处的半个字丢掉）；读不了返回 null。搜索用，免得把大文件整个读进来。 */
export function readHead(file: string, bytes = 1024 * 1024): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return new TextDecoder('utf-8').decode(buf.subarray(0, n)).replace(/\uFFFD$/, '');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** 目录（或文件）的总字节数。 */
export function diskSize(path: string): number {
  let st;
  try {
    st = statSync(path);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const name of readdirSync(path)) total += diskSize(join(path, name));
  return total;
}
