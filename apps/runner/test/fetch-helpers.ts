// vc fetch 测试共用：夹具、按 URL 回应的假 fetch、假浏览器、ffmpeg 现生成的小音视频、假 yt-dlp。全程不连外网。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserResult, BrowserRun, Capture } from '../src/fetch/browser.ts';
import type { Http } from '../src/fetch/http.ts';
import { FetchFail } from '../src/fetch/types.ts';
import { findExecutable } from '../src/proc.ts';
import { FIXTURES, tmpDir } from './helpers.ts';

export const FFMPEG = findExecutable('ffmpeg', process.env);

/** 应该抛 FetchFail 而且错误码对得上（message 给了也要匹配）。 */
export async function failsWith(p: Promise<unknown> | (() => unknown), code: string, message?: RegExp): Promise<FetchFail> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (err) {
    assert.ok(err instanceof FetchFail, `应该抛 FetchFail，实际是 ${err}`);
    assert.equal(err.code, code, err.message);
    if (message) assert.match(err.message, message);
    return err;
  }
  assert.fail(`应该失败（${code}）`);
}

export const FAKE_BIN = join(FIXTURES, 'bin');
export const FAKE_YTDLP = join(FAKE_BIN, 'yt-dlp');
chmodSync(FAKE_YTDLP, 0o755);

/** test/fixtures/fetch/<平台>/<文件> 的内容。 */
export const fx = (path: string) => readFileSync(join(FIXTURES, 'fetch', path), 'utf8');
export const fxJson = <T = any>(path: string): T => JSON.parse(fx(path));

export type Call = { url: string; headers: Record<string, string>; redirect?: string };

/** 按 URL 前缀回应的假 fetch；值是 Response 工厂或要抛的错误；没配的地址按“连不上”抛。 */
export function fakeHttp(routes: Record<string, (() => Response) | Error>): { http: Http; calls: Call[] } {
  const calls: Call[] = [];
  const http: Http = async (url, init) => {
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), redirect: init?.redirect });
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => url.startsWith(k));
    if (!key) throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
    const r = routes[key];
    if (r instanceof Error) throw r;
    return r();
  };
  return { http, calls };
}

export type BrowserCall = { url: string; captures: string[] };

/** 假浏览器：按 capture 名字给出 JSON。 */
export function fakeBrowser(json: Record<string, unknown>, extra: Partial<BrowserResult> = {}): { browser: BrowserRun; calls: BrowserCall[] } {
  const calls: BrowserCall[] = [];
  const browser: BrowserRun = async (url, captures: Capture[]) => {
    calls.push({ url, captures: captures.map((c) => c.name) });
    return { json, finalUrl: url, text: '', captcha: false, elapsedMs: 1, ...extra };
  };
  return { browser, calls };
}

export const noBrowser: BrowserRun = async () => {
  throw new Error('这条不该打开浏览器');
};

export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
export const jpeg = () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
export const mp4 = (buf: Buffer) => () => new Response(buf, { headers: { 'Content-Type': 'video/mp4' } });
export const json = (v: unknown) => () => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } });

/** ffmpeg 现生成的小媒体：完整 mp4、只有视频的 m4s、只有音频的 m4s。没有 ffmpeg 时给假字节。 */
export function makeMedia(): { mp4: Buffer; videoTrack: Buffer; audioTrack: Buffer } {
  if (!FFMPEG) return { mp4: Buffer.from('fake mp4'), videoTrack: Buffer.from('v'), audioTrack: Buffer.from('a') };
  const dir = tmpDir('vc-fetch-media-');
  const run = (args: string[], name: string) => {
    execFileSync(FFMPEG!, ['-y', '-v', 'error', ...args, join(dir, name)]);
    return readFileSync(join(dir, name));
  };
  try {
    return {
      mp4: run(['-f', 'lavfi', '-i', 'testsrc=size=108x192:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=300', '-t', '1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'v.mp4'),
      videoTrack: run(['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25', '-t', '1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-f', 'mp4'], 'video.m4s'),
      audioTrack: run(['-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1.5', '-c:a', 'aac', '-vn', '-f', 'mp4'], 'audio.m4s'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
