// mock 用的工作区：放在 apps/web/var/mock-workspace（不进 Git），成片视频用 ffmpeg 现生成。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED = ['data/media/', 'operations/', 'reports/'];

function ffmpeg(args: string[]): boolean {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.error) return false;
  return r.status === 0;
}

let warned = false;
function warnNoFfmpeg() {
  if (warned) return;
  warned = true;
  console.warn('[mock] 没找到可用的 ffmpeg，成片视频和缩略图不会生成（网页里视频会加载失败）');
}

export class Workspace {
  root: string;
  baseVideo: string;
  baseCover: string;

  constructor(root: string) {
    this.root = root;
    this.baseVideo = path.join(root, 'data/media/_demo/base.mp4');
    this.baseCover = path.join(root, 'data/media/_demo/base.jpg');
  }

  /** 跑一次 ffmpeg（知识库的封面、联系表用）；没有 ffmpeg 时返回 false。 */
  ffmpeg(args: string[]): boolean {
    const ok = ffmpeg(args);
    if (!ok) warnNoFfmpeg();
    return ok;
  }

  abs(rel: string): string {
    return path.join(this.root, rel);
  }

  write(rel: string, text: string) {
    const p = this.abs(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }

  copy(fromAbs: string, rel: string) {
    if (!fs.existsSync(fromAbs)) return;
    const p = this.abs(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.copyFileSync(fromAbs, p);
  }

  /** 生成一段 8 秒竖屏小视频和一张封面，后面所有“成片”都从它复制。 */
  prepare() {
    for (const d of ['data/media/_inbox/uploads', 'data/media/_demo', 'operations/contents', 'reports']) fs.mkdirSync(this.abs(d), { recursive: true });
    if (!fs.existsSync(this.baseVideo)) {
      const common = ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', '8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-shortest', this.baseVideo];
      const ok =
        ffmpeg(['-f', 'lavfi', '-i', 'gradients=s=360x640:r=30:c0=0xff7a1a:c1=0x161718:c2=0x08090a:nb_colors=3:speed=0.02', ...common]) ||
        ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', ...common]);
      if (!ok) warnNoFfmpeg();
    }
    if (fs.existsSync(this.baseVideo) && !fs.existsSync(this.baseCover)) {
      if (!ffmpeg(['-ss', '2', '-i', this.baseVideo, '-frames:v', '1', '-q:v', '3', this.baseCover])) warnNoFfmpeg();
    }
  }

  /** 交付：把底片复制成某条内容的成片和封面。 */
  deliver(cid: string) {
    this.copy(this.baseVideo, `data/media/${cid}/final/成片-v001.mp4`);
    this.copy(this.baseCover, `data/media/${cid}/final/封面-v001.jpg`);
  }

  /** 上传的视频截一帧当缩略图；返回工作区相对路径。 */
  thumbnail(rel: string): string | undefined {
    const out = `${rel}.work/thumb.jpg`;
    fs.mkdirSync(path.dirname(this.abs(out)), { recursive: true });
    if (ffmpeg(['-ss', '1', '-i', this.abs(rel), '-frames:v', '1', '-vf', 'scale=240:-2', '-q:v', '4', this.abs(out)])) return out;
    // 截不出来（比如不是视频）就用底片封面顶一下
    if (fs.existsSync(this.baseCover)) {
      fs.copyFileSync(this.baseCover, this.abs(out));
      return out;
    }
    return undefined;
  }

  /** /api/files/<路径>：只放行三个目录，拒绝 ..。 */
  resolve(rel: string): string | null {
    const clean = path.posix.normalize(rel);
    if (clean.startsWith('..') || path.posix.isAbsolute(clean)) return null;
    if (!ALLOWED.some((a) => clean.startsWith(a))) return null;
    const abs = path.join(this.root, clean);
    if (!abs.startsWith(this.root + path.sep)) return null;
    return abs;
  }
}

export const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
};

export function kindOf(name: string): string {
  const ext = path.extname(name).toLowerCase();
  if (['.mp4', '.mov', '.webm', '.m4v', '.mkv'].includes(ext)) return 'video';
  if (['.mp3', '.m4a', '.wav', '.aac'].includes(ext)) return 'audio';
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic'].includes(ext)) return 'image';
  if (['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.md', '.txt'].includes(ext)) return 'doc';
  return 'other';
}
