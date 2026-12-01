// 下载器：单文件流式写 <文件>.part、写完改名；音视频分轨各自下载后用 ffmpeg 合并成 mp4（不重新编码）。
// 按顺序试地址；网络错误同一个地址最多重试 1 次；超过 maxBytes 中途停下（too_large）。
import { spawn } from 'node:child_process';
import { createWriteStream, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { findExecutable } from '../proc.ts';
import { errorText, isNetworkError, type Http } from './http.ts';
import { FetchFail, type MediaPlan, type Track } from './types.ts';

export type Downloaded = { bytes: number; url: string; contentType: string };
export type DownloadOptions = { http: Http; headers?: Record<string, string>; stallMs?: number; maxBytes?: number };

export function rmQuiet(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // 没有
  }
}

async function once(url: string, file: string, opts: Required<Omit<DownloadOptions, 'maxBytes'>> & { maxBytes: number }): Promise<Downloaded> {
  const ctrl = new AbortController();
  const stall = () => ctrl.abort(new FetchFail('network', `下载 ${Math.round(opts.stallMs / 1000)} 秒没有新数据`));
  let timer = setTimeout(stall, opts.stallMs);
  const poke = () => {
    clearTimeout(timer);
    timer = setTimeout(stall, opts.stallMs);
  };
  const part = `${file}.part`;
  try {
    const res = await opts.http(url, { headers: opts.headers, redirect: 'follow', signal: ctrl.signal });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail(res.status === 404 || res.status === 410 ? 'expired_or_private' : 'network', `下载 HTTP ${res.status}`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (/text\/html|application\/json/i.test(contentType)) {
      await res.body.cancel().catch(() => {});
      throw new FetchFail('parse_changed', `下载地址返回的不是媒体文件（${contentType}）`);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      await res.body.cancel().catch(() => {});
      throw new FetchFail('too_large', `文件 ${(declared / 1048576).toFixed(0)} MB，超过上限 ${(opts.maxBytes / 1048576).toFixed(0)} MB`);
    }
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        poke();
        if (bytes > opts.maxBytes) cb(new FetchFail('too_large', `下载超过上限 ${(opts.maxBytes / 1048576).toFixed(0)} MB`));
        else cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), counter, createWriteStream(part));
    if (!bytes) throw new FetchFail('network', '下载到的文件是空的');
    renameSync(part, file);
    return { bytes, url, contentType };
  } catch (err) {
    rmQuiet(part);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 按顺序试 urls；每个地址遇到网络错误重试 1 次。全失败时抛最后一个错误（网络类的转成 FetchFail network）。 */
export async function download(urls: string[], file: string, opts: DownloadOptions): Promise<Downloaded> {
  let last: unknown = new FetchFail('parse_changed', '没有下载地址');
  const o = { http: opts.http, headers: opts.headers ?? {}, stallMs: opts.stallMs ?? 60_000, maxBytes: opts.maxBytes ?? Number.POSITIVE_INFINITY };
  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await once(url, file, o);
      } catch (err) {
        last = err;
        if (err instanceof FetchFail && err.code === 'too_large') throw err;
        if (!isNetworkError(err)) break; // 404、返回的不是视频这类不重试，换下一个地址
      }
    }
  }
  if (last instanceof FetchFail) throw last;
  throw new FetchFail('network', `下载失败：${errorText(last)}`);
}

/** ffmpeg 把一路视频、一路音频合成 mp4（-c copy，不重新编码）。 */
export function mergeTracks(video: string, audio: string, out: string, env: NodeJS.ProcessEnv): Promise<void> {
  const ffmpeg = findExecutable('ffmpeg', env);
  if (!ffmpeg) return Promise.reject(new Error('没有 ffmpeg，没法合并音视频'));
  const tmp = `${out}.merge.mp4`;
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-y', '-v', 'error', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', tmp], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString('utf8')).slice(-4000)));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        renameSync(tmp, out);
        resolve();
      } else {
        rmQuiet(tmp);
        reject(new Error(`ffmpeg 合并失败（退出码 ${code}）：${stderr.trim().slice(-300)}`));
      }
    });
  });
}

const trackOpts = (t: Track, opts: DownloadOptions): DownloadOptions => ({ ...opts, headers: { ...opts.headers, ...t.headers } });

/** 按下载方案把视频下成 dir/video.mp4（外部后端由调用方处理）。返回字节数。 */
export async function downloadMedia(plan: Exclude<MediaPlan, { kind: 'external' }>, dir: string, opts: DownloadOptions & { env: NodeJS.ProcessEnv }): Promise<number> {
  const out = join(dir, 'video.mp4');
  if (plan.kind === 'progressive') return (await download(plan.video.urls, out, trackOpts(plan.video, opts))).bytes;
  const v = join(dir, 'video.track.m4s');
  const a = join(dir, 'audio.track.m4s');
  try {
    const got = await download(plan.video.urls, v, trackOpts(plan.video, opts));
    const left = (opts.maxBytes ?? Number.POSITIVE_INFINITY) - got.bytes;
    const audio = await download(plan.audio.urls, a, { ...trackOpts(plan.audio, opts), maxBytes: left });
    await mergeTracks(v, a, out, opts.env);
    return got.bytes + audio.bytes;
  } finally {
    rmQuiet(v);
    rmQuiet(a);
  }
}

export function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}
