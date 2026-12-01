// yt-dlp 后端（YouTube 和小红书备用）：匿名、不传任何 cookie 相关参数、不配 PO Token、--ignore-config、--no-playlist，
// 用 Node 跑 yt-dlp 的播放器脚本求解（--js-runtimes node）。先 --dump-single-json --skip-download 读元数据，再按同一份 JSON 下载。
// yt-dlp 的路径：VC_YTDLP，缺省 PATH 上的 yt-dlp。代理：只用 VC_FETCH_PROXY（去掉环境里的代理变量）。
import { existsSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { findExecutable, runProcess, type ProcessResult } from '../proc.ts';
import { rmQuiet } from './download.ts';
import { directEnv, fetchProxy } from './http.ts';
import { emptyInfo, FetchFail, num, str, type ExternalFiles, type Extraction, type Source, type VideoInfo } from './types.ts';

/** 格式偏好：h264 + aac 合成 mp4，最高 1080p；没有就退到别的编码。 */
export const YTDLP_FORMAT = 'bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]/b[vcodec^=avc1][acodec^=mp4a][height<=1080]/bv*[height<=1080]+ba/b';

export type SubtitleChoice = { lang: string; auto: boolean };

export type YtDlp = {
  bin: string;
  /** 读元数据（不下载）。失败抛 FetchFail（按报错归类）。 */
  dump(url: string): Promise<Record<string, any>>;
  /** 按 dump 出来的 JSON 下载视频、封面和选中的字幕到 dir。 */
  download(info: Record<string, any>, dir: string, opts: { subtitle: SubtitleChoice | null; maxBytes: number }): Promise<ExternalFiles>;
};

export function findYtDlp(env: NodeJS.ProcessEnv): string | null {
  const given = env.VC_YTDLP?.trim();
  if (given) return isAbsolute(given) ? (existsSync(given) ? given : null) : findExecutable(given, env);
  return findExecutable('yt-dlp', env) ?? findYtDlpDir(env);
}

/** App 自带的是目录版（Resources/bin/yt-dlp/ 里的入口叫 yt-dlp 或原名 yt-dlp_macos）：PATH 上的 yt-dlp 是目录时往里找。 */
function findYtDlpDir(env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const sub = join(dir, 'yt-dlp');
    try {
      if (!statSync(sub).isDirectory()) continue;
    } catch {
      continue;
    }
    const found = findExecutable('yt-dlp', { PATH: sub }) ?? findExecutable('yt-dlp_macos', { PATH: sub });
    if (found) return found;
  }
  return null;
}

/** 每次都带的参数：不读配置文件（配置里可能有 cookie）、单条视频、用 Node 求解；不带任何 cookie 参数。 */
export function baseArgs(env: NodeJS.ProcessEnv): string[] {
  const proxy = fetchProxy(env);
  // 连不上时别等太久：单次连接 20 秒、解析失败只再试 1 次（我们自己还会对网络错误再试 1 次）。
  // 没设 VC_FETCH_PROXY 就传 --proxy ""：强制直连（不然 macOS 上 Python 会去读系统代理设置）
  return ['--ignore-config', '--no-playlist', '--js-runtimes', 'node', '--no-progress', '--socket-timeout', '20', '--extractor-retries', '1', '--proxy', proxy ?? ''];
}

/** 跑一次 yt-dlp：去掉环境里的代理变量，整份 stdout 都要（dump 出来的 JSON 可能有几百 KB）。 */
function runYtDlp(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ProcessResult> {
  return runProcess(bin, args, { env: directEnv(env), timeoutMs, maxStdout: Number.POSITIVE_INFINITY });
}

/** yt-dlp 的报错 → 我们的错误码。按顺序认，认不出算 parse_changed。 */
export function classifyYtDlpError(stderr: string): FetchFail {
  const line = stderr.split('\n').filter((l) => /^ERROR:/.test(l)).at(-1) ?? stderr.trim().split('\n').at(-1) ?? '';
  const why = line.replace(/^ERROR:\s*/, '').slice(0, 300);
  const rules: [RegExp, () => FetchFail][] = [
    [/Sign in to confirm you.?re not a bot/i, () => new FetchFail('captcha', `YouTube 要求登录确认不是机器人：${why}`)],
    [/Sign in to confirm your age|age.restricted|inappropriate for some users/i, () => new FetchFail('login_required', `年龄限制：${why}`, { hint: 'age' })],
    [/members.only|join this channel|channel.s members|available to this channel/i, () => new FetchFail('login_required', `会员专属：${why}`, { hint: 'restricted' })],
    [/private video|video is private/i, () => new FetchFail('expired_or_private', `私密视频：${why}`)],
    [/live event will begin|premieres in|is a live stream|this live event|is live now|is_live/i, () => new FetchFail('unsupported', `直播或预告：${why}`, { hint: 'live' })],
    [/available in your country|blocked it in your country|geo.?restrict/i, () => new FetchFail('expired_or_private', `地区限制：${why}`, { hint: 'region' })],
    [/video unavailable|video is unavailable|has been removed|no longer available|account .* terminated|copyright claim/i, () => new FetchFail('expired_or_private', `视频不可用：${why}`)],
    [/HTTP Error 429|too many requests/i, () => new FetchFail('captcha', `被限流：${why}`)],
    [/unsupported url/i, () => new FetchFail('unsupported', `yt-dlp 不认识这个链接：${why}`)],
    [
      /unable to download (webpage|api page|json)|connection (reset|refused|aborted)|timed out|network is unreachable|name or service not known|temporary failure in name resolution|getaddrinfo|failed to resolve|remote end closed|ssl|eof occurred|被终止/i,
      () => new FetchFail('network', `网络错误：${why}`, { retried: true }),
    ],
  ];
  for (const [re, make] of rules) if (re.test(stderr)) return make();
  return new FetchFail('parse_changed', `yt-dlp 失败：${why || '没有报错信息'}`);
}

const isZh = (k: string) => /^zh(-|$)/i.test(k);
const isEn = (k: string) => /^en(-|$)/i.test(k);
const ZH_ORDER = ['zh-Hans', 'zh-CN', 'zh', 'zh-SG', 'zh-Hant', 'zh-TW', 'zh-HK'];
const byZh = (a: string, b: string) => (ZH_ORDER.indexOf(a) + 1 || 99) - (ZH_ORDER.indexOf(b) + 1 || 99);

/**
 * 字幕：原话的中文优先，其次英文，机器翻译的中文最后——
 * 人工中文 → 自动识别的中文原话（*-orig）→ 人工英文 → 自动识别的英文原话 → 自动翻译成中文的。
 */
export function pickYtSubtitle(info: Record<string, any>): SubtitleChoice | null {
  const manual = Object.keys(info.subtitles ?? {}).filter((k) => k !== 'live_chat');
  const auto = Object.keys(info.automatic_captions ?? {});
  const first = (keys: string[], pred: (k: string) => boolean, sort?: (a: string, b: string) => number) => keys.filter(pred).sort(sort)[0];
  const pick =
    first(manual, isZh, byZh)?.concat('\0m') ??
    first(auto, (k) => isZh(k) && k.endsWith('-orig'))?.concat('\0a') ??
    first(manual, isEn)?.concat('\0m') ??
    (first(auto, (k) => isEn(k) && k.endsWith('-orig')) ?? first(auto, (k) => k === 'en'))?.concat('\0a') ??
    first(auto, isZh, byZh)?.concat('\0a');
  if (!pick) return null;
  const [lang, kind] = pick.split('\0');
  return { lang, auto: kind === 'a' };
}

/** 真调 yt-dlp 的后端。没装返回 null。 */
export function createYtDlp(env: NodeJS.ProcessEnv): YtDlp | null {
  const bin = findYtDlp(env);
  if (!bin) return null;
  return {
    bin,
    async dump(url) {
      const r = await runYtDlp(bin, [...baseArgs(env), '--dump-single-json', '--skip-download', '-f', YTDLP_FORMAT, '--', url], env, 180_000);
      if (r.code !== 0) throw classifyYtDlpError(r.stderr);
      try {
        return JSON.parse(r.stdout);
      } catch {
        throw new FetchFail('parse_changed', 'yt-dlp 输出的不是 JSON');
      }
    },
    async download(info, dir, opts) {
      const infoFile = join(dir, '.ytdlp-info.json');
      writeFileSync(infoFile, JSON.stringify(info));
      const args = [
        ...baseArgs(env),
        '--load-info-json',
        infoFile,
        '-f',
        YTDLP_FORMAT,
        '--merge-output-format',
        'mp4',
        '--remux-video',
        'mp4',
        '--max-filesize',
        String(Math.floor(opts.maxBytes)),
        '-o',
        join(dir, 'video.%(ext)s'),
        '--write-thumbnail',
        '--convert-thumbnails',
        'jpg',
        ...(opts.subtitle ? [opts.subtitle.auto ? '--write-auto-subs' : '--write-subs', '--sub-langs', opts.subtitle.lang, '--convert-subs', 'srt'] : []),
      ];
      try {
        const r = await runYtDlp(bin, args, env, 30 * 60_000);
        if (r.code !== 0) throw classifyYtDlpError(r.stderr);
        // 超过 --max-filesize 时 yt-dlp 只在 stdout 说一句、退出码还是 0
        if (/larger than max-filesize/i.test(r.stdout + r.stderr)) throw new FetchFail('too_large', `超过上限 ${(opts.maxBytes / 1048576).toFixed(0)} MB`);
        if (!existsSync(join(dir, 'video.mp4'))) throw new FetchFail('parse_changed', 'yt-dlp 说成功了，但没有 video.mp4');
        return collectOutputs(dir);
      } finally {
        rmQuiet(infoFile);
      }
    },
  };
}

/** yt-dlp 写出来的 video.jpg、video.<lang>.srt 改成我们的文件名。 */
export function collectOutputs(dir: string): ExternalFiles {
  const files: ExternalFiles = { video: 'video.mp4' };
  for (const name of readdirSync(dir)) {
    if (name === 'video.jpg') {
      renameSync(join(dir, name), join(dir, 'cover.jpg'));
      files.cover = 'cover.jpg';
    } else if (/^video\..+\.srt$/.test(name) && !files.captions) {
      renameSync(join(dir, name), join(dir, 'captions.srt'));
      files.captions = 'captions.srt';
    }
  }
  return files;
}

/** yt-dlp 的 info JSON → 标准元数据（字段本来就同名）。 */
export function infoFromYtDlp(j: Record<string, any>, fallbackUrl: string): VideoInfo {
  const video = (j.requested_formats as any[] | undefined)?.find((f) => f.vcodec && f.vcodec !== 'none');
  return {
    ...emptyInfo(String(j.id ?? ''), str(j.webpage_url) ?? fallbackUrl),
    title: str(j.title),
    description: str(j.description),
    uploader: str(j.uploader) ?? str(j.channel),
    uploader_id: str(j.uploader_id) ?? str(j.channel_id),
    timestamp: num(j.timestamp),
    duration: num(j.duration),
    width: num(j.width) ?? num(video?.width),
    height: num(j.height) ?? num(video?.height),
    view_count: num(j.view_count),
    like_count: num(j.like_count),
    comment_count: num(j.comment_count),
    repost_count: num(j.repost_count),
    tags: Array.isArray(j.tags) ? j.tags.filter((t: unknown): t is string => typeof t === 'string') : [],
    thumbnail: str(j.thumbnail),
  };
}

/** 要下载的大小：选中的各个格式的 filesize（没有就 filesize_approx）加起来。 */
export function ytdlpBytes(j: Record<string, any>): number | null {
  const formats: any[] = Array.isArray(j.requested_formats) && j.requested_formats.length ? j.requested_formats : [j];
  let total = 0;
  for (const f of formats) {
    const n = num(f.filesize) ?? num(f.filesize_approx);
    if (n === null) return null;
    total += n;
  }
  return total || null;
}

/** dump 出来的 JSON → Extraction（下载交给 yt-dlp）。 */
export function ytdlpExtraction(j: Record<string, any>, ytdlp: YtDlp, opts: { url: string; maxBytes: () => number }): Extraction {
  const first = (Array.isArray(j.requested_formats) ? j.requested_formats[0] : j) as Record<string, any> | undefined;
  const probe: Source | undefined = first?.url ? { urls: [first.url], headers: first.http_headers ?? j.http_headers } : undefined;
  const subtitle = pickYtSubtitle(j);
  return {
    info: infoFromYtDlp(j, opts.url),
    media: { kind: 'external', bytes: ytdlpBytes(j), ...(probe ? { probe } : {}), download: (dir) => ytdlp.download(j, dir, { subtitle, maxBytes: opts.maxBytes() }) },
    subtitles: [],
    allowDownload: null,
  };
}
