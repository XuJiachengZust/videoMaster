// vc cut 测试共用：test_talking_cut.py 里的逐词稿和删词决定、用 ffmpeg 现生成的测试视频（testsrc2 + 正弦音）、PSNR。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { which } from '../../../src/tools/cut/py.ts';

export const TALKING_CUT = new URL('../reference/talking_cut.py', import.meta.url).pathname;

export const HAS_FFMPEG = Boolean(which('ffmpeg', process.env, process.cwd()) && which('ffprobe', process.env, process.cwd()));
export const HAS_PYTHON = spawnSync('python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)']).status === 0;

export function tmp(prefix = 'vc-cut-'): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

type W = { id: string; text: string; start: number; end: number; isGap: boolean; punctuation?: string };
export const word = (id: string, text: string, start: number, end: number, extra: Partial<W> = {}): W => ({ id, text, start, end, isGap: false, ...extra });
export const gap = (id: string, start: number, end: number): W => ({ id, text: '', start, end, isGap: true });

// 一段 10 秒口播的逐词稿（同 test_talking_cut.py）：开头录废一遍，句中 1.6 秒长停顿，“我我”口吃，
// 5.6–5.9 秒是没转出字的呼吸，片尾 7.7–8.1 秒是杂音。
export const WORDS: W[] = [
  gap('g-000001', 0.0, 0.6),
  word('w-000002', '我们', 0.6, 0.9),
  word('w-000003', '今天', 0.9, 1.2),
  gap('g-000004', 1.2, 2.0),
  word('w-000005', '我们', 2.0, 2.3),
  word('w-000006', '今天', 2.3, 2.6),
  word('w-000007', '聊', 2.6, 2.9),
  gap('g-000008', 2.9, 3.9),
  gap('g-000009', 3.9, 4.5),
  word('w-000010', '简机', 4.5, 4.9, { punctuation: '，' }),
  word('w-000011', '我', 4.9, 5.1),
  word('w-000012', '我', 5.1, 5.3),
  word('w-000013', '觉得', 5.3, 5.6),
  word('w-000014', '很', 5.9, 6.1),
  gap('g-000015', 6.1, 6.3),
  word('w-000016', '重要', 6.3, 6.7, { punctuation: '。' }),
  gap('g-000017', 6.7, 7.7),
  gap('g-000018', 8.1, 9.1),
  gap('g-000019', 9.1, 10.0),
];

export const CUTS = {
  cutWordIds: ['w-000011'],
  cutSpans: [{ from: 'w-000002', to: 'w-000003', kind: 'repeat', note: '第一遍录废' }],
  reasons: [{ wordIds: ['w-000011'], kind: 'stutter', risk: 'low' }],
  corrections: [{ wordId: 'w-000010', text: '剪辑' }],
  maxPauseMs: 300,
  edgePadMs: 120,
};

/** 照 Python 的 json.dumps 写：start/end 这类时间是 float（0.0 写成 0.0），毫秒参数是 int。 */
export function pyJson(v: unknown): string {
  const FLOAT_KEYS = new Set(['start', 'end', 'sourceStart', 'sourceEnd', 'timelineStart', 'duration']);
  const enc = (x: unknown, key?: string): string => {
    if (typeof x === 'number') return FLOAT_KEYS.has(key ?? '') && Number.isInteger(x) ? `${x}.0` : JSON.stringify(x);
    if (Array.isArray(x)) return `[${x.map((e) => enc(e, key)).join(', ')}]`;
    if (x && typeof x === 'object') return `{${Object.entries(x).map(([k, e]) => `${JSON.stringify(k)}: ${enc(e, k)}`).join(', ')}}`;
    return JSON.stringify(x);
  };
  return enc(v);
}

/** testsrc2 + 440Hz 正弦音的测试视频。 */
export function makeVideo(path: string, seconds: number, size = '320x240'): void {
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg 生成测试视频失败：${r.stderr}`);
}

/** 两个文件各取一帧（缩小、灰度）比 PSNR；完全相同时 ffmpeg 报 inf。 */
export function psnr(a: string, at: number, b: string, bt: number): number {
  const r = spawnSync('ffmpeg', ['-v', 'info', '-ss', at.toFixed(4), '-i', a, '-ss', bt.toFixed(4), '-i', b, '-filter_complex',
    '[0:v]scale=160:120,format=gray[x];[1:v]scale=160:120,format=gray[y];[x][y]psnr', '-frames:v', '1', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /average:(\S+)/.exec(r.stderr);
  return m ? (m[1] === 'inf' ? Infinity : Number(m[1])) : NaN;
}

/** ffprobe：各条流的时长和画面包数。 */
export function probeMedia(path: string): { video: number; audio: number; frames: number } {
  const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', path], { encoding: 'utf8' });
  const streams = (JSON.parse(p.stdout).streams ?? []) as { codec_type: string; duration?: string }[];
  const dur = Object.fromEntries(streams.map((s) => [s.codec_type, Number(s.duration ?? 0)]));
  const c = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', path], { encoding: 'utf8' });
  return { video: dur.video ?? 0, audio: dur.audio ?? 0, frames: Number(c.stdout.trim()) };
}
