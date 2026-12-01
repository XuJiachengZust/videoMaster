// vc fetch 的总流程：认链接 → 去重（复用）→ 占名额 → 短链解析一跳 → provider.extract() → 时长和大小检查
// → 下载（单文件、分轨合并或交给 yt-dlp）→ 封面、字幕、ffprobe → meta.json → 记日志。
// 输出到 --out：video.mp4、cover.jpg、captions.srt（有就有）、meta.json；stdout 最后一行是 meta.json 的内容。
import { copyFileSync, linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Db } from '../db/db.ts';
import { isoTime } from '../util.ts';
import { createBrowser, type BrowserRun } from './browser.ts';
import { downloadMedia, rmQuiet } from './download.ts';
import { createHttp, retryNetwork, type Http } from './http.ts';
import { finish, findReusable, reserve, type Reusable } from './ledger.ts';
import { maxBytes, maxDuration } from './limits.ts';
import { findLink, matchUrl, providerOf, resolveShort } from './links.ts';
import { customerMessage } from './messages.ts';
import { buildMeta } from './meta.ts';
import { probeVideo, saveCaptions, saveCover } from './post.ts';
import type { LinkRef, Provider, ProviderContext } from './provider.ts';
import { PROVIDERS } from './providers/index.ts';
import { exitCodeFor, FetchFail, type ErrorCode, type ExitCode, type Extraction, type Meta, type OutputFile, type VideoInfo } from './types.ts';
import { createYtDlp, type YtDlp } from './ytdlp.ts';

/** 联网的地方都可以注入（单元测试不连外网）。 */
export type FetchDeps = {
  http?: Http;
  browser?: BrowserRun;
  /** null 表示没装。 */
  ytdlp?: YtDlp | null;
  providers?: readonly Provider[];
  now?: () => number;
};

export type FetchInput = { text: string; out: string; cwd: string; env: NodeJS.ProcessEnv };
export type FetchResult = { code: ExitCode; meta: Meta; outDir: string; log: string[] };

/** 复用：把之前的文件链接（不行就复制）到这次的输出目录。 */
function reuseFiles(from: string, to: string, files: OutputFile[]): void {
  if (resolve(from) === resolve(to)) return;
  for (const f of files) {
    const target = join(to, f);
    rmQuiet(target);
    try {
      linkSync(join(from, f), target);
    } catch {
      copyFileSync(join(from, f), target);
    }
  }
}

/** 时长、大小超过上限就不下载。 */
function checkSize(x: Extraction, env: NodeJS.ProcessEnv): void {
  const d = x.info.duration;
  if (d !== null && d > maxDuration(env)) throw new FetchFail('too_large', `时长 ${Math.round(d)} 秒，超过上限 ${maxDuration(env)} 秒`);
  const m = x.media;
  const bytes = m.kind === 'external' ? m.bytes : m.kind === 'split' ? (m.video.bytes ?? 0) + (m.audio.bytes ?? 0) || null : (m.video.bytes ?? null);
  if (bytes !== null && bytes > maxBytes(env)) throw new FetchFail('too_large', `大约 ${(bytes / 1048576).toFixed(0)} MB，超过上限 ${(maxBytes(env) / 1048576).toFixed(0)} MB`);
}

/** 下载视频、封面、字幕，返回写出来的文件。 */
async function save(x: Extraction, dir: string, ctx: ProviderContext): Promise<OutputFile[]> {
  const files: OutputFile[] = [];
  if (x.media.kind === 'external') {
    const got = await x.media.download(dir);
    files.push('video.mp4');
    if (got.cover) files.push('cover.jpg');
    if (got.captions) files.push('captions.srt');
  } else {
    const bytes = await downloadMedia(x.media, dir, { http: ctx.http, maxBytes: maxBytes(ctx.env), env: ctx.env });
    ctx.log(`视频 ${(bytes / 1048576).toFixed(1)} MB${x.media.kind === 'split' ? '（音视频分轨，已合并）' : ''}`);
    files.push('video.mp4');
  }
  if (!files.includes('cover.jpg') && x.cover && (await saveCover(x.cover, dir, ctx.http, ctx.env, ctx.log))) files.push('cover.jpg');
  if (!files.includes('captions.srt') && x.subtitles.length) {
    const lang = await saveCaptions(x.subtitles, dir, ctx.http, ctx.log);
    if (lang) {
      ctx.log(`平台字幕（${lang}）存成 captions.srt`);
      files.push('captions.srt');
    }
  }
  return files;
}

/** 跑一次 vc fetch：返回退出码和 meta（已写进 --out/meta.json）。 */
export async function runFetch(db: Db, workspace: string, input: FetchInput, deps: FetchDeps = {}): Promise<FetchResult> {
  const env = input.env;
  const now = deps.now ?? Date.now;
  const providers = deps.providers ?? PROVIDERS;
  const outDir = resolve(input.cwd, input.out);
  mkdirSync(outDir, { recursive: true });
  const log: string[] = [];
  const raw = findLink(input.text);
  let ref: LinkRef | null = raw ? matchUrl(raw, providers) : null;
  const provider = ref ? providerOf(ref.platform, providers) : null;
  let info: VideoInfo | null = null;
  let files: OutputFile[] = [];
  let method = provider?.method ?? 'none';
  let extractor = provider?.extractor ?? null;
  let fail: FetchFail | null = null;
  let refund = false;

  const early = !ref || !provider ? new FetchFail('unsupported', '不支持的链接') : ref.reject ? new FetchFail(ref.reject.code, ref.reject.message, { hint: ref.reject.hint }) : null;
  // 去重在占名额之前：直接认得出作品（或同一条链接成功过）就不联网
  let reuse: Reusable | null = !early && ref ? findReusable(db, workspace, { platform: ref.platform, itemId: ref.id, url: ref.url }) : null;
  const res = reserve(db, workspace, {
    now: now(),
    url: raw ?? input.text.trim().slice(0, 200),
    platform: ref?.platform ?? null,
    itemId: ref?.id ?? null,
    outDir,
    count: !early && !reuse,
    env,
  });

  if (early) fail = early;
  else if (reuse) log.push(`之前已经下过（${reuse.meta.id}），直接复用`);
  else if (res.limited) fail = new FetchFail('rate_limited', '今天的次数用完了');
  else if (ref && provider) {
    const ctx: ProviderContext = {
      http: deps.http ?? (await createHttp(env)),
      browser: deps.browser ?? createBrowser(env),
      ytdlp: deps.ytdlp !== undefined ? deps.ytdlp : createYtDlp(env),
      env,
      log: (line) => log.push(line),
    };
    try {
      if (ref.short) {
        const http = ctx.http;
        const resolved: LinkRef = await retryNetwork(() => resolveShort(ref!, http, providers));
        ref = resolved;
        if (resolved.reject) throw new FetchFail(resolved.reject.code, resolved.reject.message, { hint: resolved.reject.hint });
        reuse = findReusable(db, workspace, { platform: resolved.platform, itemId: resolved.id });
        if (reuse) {
          refund = true;
          log.push(`之前已经下过（${reuse.meta.id}），直接复用，名额退回`);
        }
      }
      if (!reuse) {
        const x = await retryNetwork(() => provider!.extract(ref!, ctx));
        info = x.info;
        method = x.method ?? method;
        extractor = x.extractor ?? extractor;
        checkSize(x, env);
        files = await save(x, outDir, ctx);
        const probed = probeVideo(join(outDir, 'video.mp4'), env);
        info = { ...info, ...probed };
      }
    } catch (err) {
      if (err instanceof FetchFail) {
        fail = err;
        log.push(err.message);
      } else {
        // 程序没料到的情况（多半是页面结构变了，或者浏览器、ffmpeg 起不来），按 parse_changed 请客户上传，原因写到 stderr
        fail = new FetchFail('parse_changed', `出错了：${err instanceof Error ? err.message : String(err)}`);
        log.push(fail.message);
      }
      rmQuiet(join(outDir, 'video.mp4.part'));
    }
  }

  let meta: Meta;
  if (reuse && !fail) {
    reuseFiles(reuse.outDir, outDir, reuse.meta.files ?? ['video.mp4']);
    meta = { ...reuse.meta, source_url: raw, fetched_at: isoTime(now()), reused: true };
  } else {
    const code: ErrorCode | undefined = fail?.code;
    meta = buildMeta({
      platform: ref?.platform ?? null,
      source_url: raw,
      extractor,
      method: early ? 'none' : method,
      info,
      id: ref?.id ?? null,
      webpage_url: info?.webpage_url ?? null,
      files: fail ? [] : files,
      fetchedAt: now(),
      error: fail && code
        ? { code, message: customerMessage(code, { platform: ref?.platform ?? null, app: provider?.app, allowDownload: fail.allowDownload, hint: fail.hint, duration: info?.duration }) }
        : null,
    });
  }
  const exitCode = exitCodeFor(meta.error_code ?? null);
  writeFileSync(join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  finish(db, res.rowId, { now: now(), meta, error: meta.error_code ?? null, exitCode, refund });
  return { code: exitCode, meta, outDir, log };
}
