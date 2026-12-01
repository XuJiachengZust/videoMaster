// 托管前端构建产物（VC_WEB_DIST，缺省 apps/web/dist）：
// /assets/* 是 Vite 带哈希的产物，长缓存；找不到的页面路径回 index.html（前端路由）；带扩展名的找不到就 404。
// 静态文件不鉴权（页面里没有数据），/api/* 照旧要 Bearer（server.ts 里先分流）。
import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, posix, sep } from 'node:path';
import { pipeline } from 'node:stream';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
};

function send(res: ServerResponse, status: number, text: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' });
  res.end(text);
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

const NO_DIST = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>页面还没准备好</title></head>
<body style="font:15px/1.7 -apple-system,'PingFang SC',sans-serif;background:#111;color:#ddd;max-width:640px;margin:12vh auto;padding:0 20px">
<h1 style="font-size:20px;color:#fff">页面还没准备好</h1><p>没找到网页文件：在 video-core 仓库的 apps/web 下跑 npm run build。</p></body></html>
`;

/** 处理一个不以 /api/ 开头的 GET／HEAD 请求。dist 要是绝对路径。 */
export function serveStatic(req: IncomingMessage, res: ServerResponse, dist: string, pathname: string): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return send(res, 405, '不支持的方法');
  }
  const index = join(dist, 'index.html');
  if (!isFile(index)) return send(res, 503, NO_DIST, 'text/html; charset=utf-8');
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, '路径不对');
  }
  // 先按 / 规整（../ 到根为止），再拼到 dist 下；拼出来不在 dist 里就 404
  let file = join(dist, posix.normalize('/' + rel));
  if (rel.includes('\0') || (file !== dist && !file.startsWith(dist + sep))) return send(res, 404, '没有这个文件');
  if (!isFile(file)) {
    const ext = extname(rel);
    // 带扩展名的（脚本、图片）找不到就是 404；其余当前端路由，回 index.html
    if (ext && ext !== '.html') return send(res, 404, '没有这个文件');
    file = index;
  }
  const st = statSync(file);
  const immutable = file.startsWith(join(dist, 'assets') + sep);
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': st.size,
    'Last-Modified': st.mtime.toUTCString(),
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  pipeline(createReadStream(file), res, () => {});
}
