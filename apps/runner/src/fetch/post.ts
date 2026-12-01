// 后处理：ffprobe 读时长和分辨率；平台字幕转成 SRT 存 captions.srt；封面存 cover.jpg（不是 jpeg 就用 ffmpeg 转）。
import { spawnSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findExecutable } from '../proc.ts';
import { download, rmQuiet } from './download.ts';
import { errorText, type Http } from './http.ts';
import type { Source, Subtitle, SubtitleFormat } from './types.ts';

export function probeVideo(file: string, env: NodeJS.ProcessEnv): { duration?: number; width?: number; height?: number } {
  const ffprobe = findExecutable('ffprobe', env);
  if (!ffprobe) return {};
  const out = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'format=duration:stream=width,height', '-of', 'json', file], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (out.status !== 0) return {};
  try {
    const data = JSON.parse(out.stdout) as { format?: { duration?: string }; streams?: { width?: number; height?: number }[] };
    const d = Number(data.format?.duration);
    const s = data.streams?.[0];
    return {
      ...(Number.isFinite(d) && d > 0 ? { duration: Math.round(d * 100) / 100 } : {}),
      ...(s?.width && s?.height ? { width: s.width, height: s.height } : {}),
    };
  } catch {
    return {};
  }
}

// ---------- 字幕 ----------

/** 秒 → SRT 时间码 00:00:01,234。 */
export function srtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

type Cue = { start: number; end: number; text: string };

function cuesToSrt(cues: Cue[]): string {
  const lines = cues
    .filter((c) => c.text.trim() && Number.isFinite(c.start) && Number.isFinite(c.end))
    .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text.trim()}`);
  return lines.length ? lines.join('\n\n') + '\n' : '';
}

function vttToSrt(vtt: string): string {
  const cues: Cue[] = [];
  const time = (t: string) => {
    const p = t.trim().replace(',', '.').split(':').map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  };
  for (const block of vtt.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '');
    cues.push({ start: time(a), end: time(b.trim().split(/\s+/)[0]), text });
  }
  return cuesToSrt(cues);
}

/** 平台字幕 → SRT。格式不认识或内容空返回 ''。 */
export function toSrt(format: SubtitleFormat, payload: string): string {
  try {
    if (format === 'srt') return payload.trim() ? payload.replace(/\r\n/g, '\n').trimEnd() + '\n' : '';
    if (format === 'vtt') return vttToSrt(payload);
    const data = JSON.parse(payload);
    // B 站：{body: [{from, to, content}]}，单位秒
    if (format === 'bilibili-json') return cuesToSrt((data?.body ?? []).map((b: any) => ({ start: Number(b.from), end: Number(b.to), text: String(b.content ?? '') })));
    // 抖音（同 yt-dlp 的取法）：{utterances: [{start_time, end_time, text}]}，单位毫秒
    if (format === 'douyin-utterances') {
      return cuesToSrt((data?.utterances ?? []).map((u: any) => ({ start: Number(u.start_time) / 1000, end: Number(u.end_time) / 1000, text: String(u.text ?? '') })));
    }
  } catch {
    return '';
  }
  return '';
}

/** 按顺序取第一个能拿到、转得出内容的字幕，存成 dir/captions.srt。返回语言，没有返回 null。 */
export async function saveCaptions(subs: Subtitle[], dir: string, http: Http, log: (line: string) => void): Promise<string | null> {
  for (const sub of subs) {
    try {
      let payload = sub.data;
      if (payload === undefined && sub.url) {
        const res = await http(sub.url, { headers: sub.headers, signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        payload = await res.text();
      }
      const srt = payload === undefined ? '' : toSrt(sub.format, payload);
      if (!srt) continue;
      writeFileSync(join(dir, 'captions.srt'), srt);
      return sub.lang;
    } catch (err) {
      log(`字幕（${sub.lang}）没取到：${errorText(err)}`);
    }
  }
  return null;
}

// ---------- 封面 ----------

/** 封面：jpeg 直接存 cover.jpg；别的格式有 ffmpeg 就转成 jpg，没有就不要了。下不成不算失败。 */
export async function saveCover(source: Source, dir: string, http: Http, env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<boolean> {
  if (!source.urls.length) return false;
  const tmp = join(dir, 'cover.download');
  try {
    const got = await download(source.urls, tmp, { http, headers: source.headers, stallMs: 30_000, maxBytes: 20 * 1024 * 1024 });
    if (/jpe?g/i.test(got.contentType)) {
      renameSync(tmp, join(dir, 'cover.jpg'));
      return true;
    }
    const ffmpeg = findExecutable('ffmpeg', env);
    if (ffmpeg && spawnSync(ffmpeg, ['-y', '-v', 'error', '-i', tmp, join(dir, 'cover.jpg')], { timeout: 60_000 }).status === 0) return true;
    log(`封面是 ${got.contentType}，没转成 jpg，不保存`);
  } catch (err) {
    log(`封面没下成：${errorText(err)}`);
  } finally {
    rmQuiet(tmp);
  }
  return false;
}
