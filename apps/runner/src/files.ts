// 读工作区文件：只放行 data/media/、operations/、reports/；挡住 ../、绝对路径和指向外面的符号链接；支持 Range。
import { createReadStream, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { HttpError } from './util.ts';

export const SERVED = ['data/media/', 'operations/', 'reports/'];

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
};

/** 相对路径 → 工作区里的真实文件路径（只放行 roots 下的，缺省 SERVED）；不合规就抛 HttpError。 */
export function resolveWorkspaceFile(workspace: string, rawRel: string, roots: readonly string[] = SERVED): string {
  const allowed = (rel: string) => roots.some((p) => rel.startsWith(p));
  if (rawRel.includes('\0')) throw new HttpError(400, '路径不对');
  const rel = rawRel.replace(/\\/g, '/');
  if (isAbsolute(rel) || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) throw new HttpError(403, '不能访问这个文件');
  const parts = rel.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) throw new HttpError(403, '不能访问这个文件');
  if (!allowed(rel)) throw new HttpError(403, '不能访问这个文件');
  let real: string;
  let root: string;
  try {
    root = realpathSync(workspace);
    real = realpathSync(join(root, ...parts));
  } catch {
    throw new HttpError(404, '没有这个文件');
  }
  // 符号链接解析后仍要在工作区的放行目录里
  const inside = relative(root, real);
  if (!inside || inside.startsWith('..') || isAbsolute(inside) || !allowed(inside.split(sep).join('/'))) {
    throw new HttpError(403, '不能访问这个文件');
  }
  let st;
  try {
    st = statSync(real);
  } catch {
    throw new HttpError(404, '没有这个文件');
  }
  if (!st.isFile()) throw new HttpError(404, '没有这个文件');
  return real;
}

/** Range 头 → 区间；不认识的写法按整份返回（null），越界返回 'invalid'。 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!suffix || !size) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

export function sendFile(req: IncomingMessage, res: ServerResponse, path: string): void {
  const st = statSync(path);
  const size = st.size;
  const type = TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'Last-Modified': st.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
  };
  // agent 或上传来的 HTML、SVG 放进沙箱：能显示、能跑脚本，但拿不到工作台的 cookie 和接口
  if (type.startsWith('text/html') || type === 'image/svg+xml') {
    headers['Content-Security-Policy'] = 'sandbox allow-scripts allow-popups allow-forms';
  }
  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' });
    res.end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  const length = size ? end - start + 1 : 0;
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'Content-Length': String(length),
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === 'HEAD' || length === 0) {
    res.end();
    return;
  }
  const stream = createReadStream(path, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
