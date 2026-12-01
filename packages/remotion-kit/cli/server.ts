// 渲染期间的本地素材服务：只监听 127.0.0.1，只读 --assets 目录里的文件。
// 浏览器里的 Mediabunny 按 Range 分段读视频，大文件不用整份复制进 bundle；页面和素材不同端口，要带 CORS 头。
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {extensionOf, normalizeRelPath} from '../src/lib/assets.ts';

const TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  json: 'application/json; charset=utf-8',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

// 只认单段 Range：bytes=a-b、bytes=a-、bytes=-n
export const parseRange = (header: string | undefined, size: number): {start: number; end: number} | null | 'invalid' => {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return 'invalid';
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return 'invalid';
  return {start, end};
};

export type AssetServer = {url: string; close: () => Promise<void>};

export const startAssetServer = async (root: string): Promise<AssetServer> => {
  const base = path.resolve(root);
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, CORS).end();
        return;
      }
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      let rel: string | null;
      try {
        rel = normalizeRelPath(decodeURIComponent(pathname).replace(/^\/+/, ''));
      } catch {
        rel = null;
      }
      const file = rel === null ? null : path.join(base, ...rel.split('/'));
      const info = file ? await stat(file).catch(() => null) : null;
      if (!file || !info?.isFile()) {
        res.writeHead(404, CORS).end();
        return;
      }
      const headers: Record<string, string | number> = {
        ...CORS,
        'Content-Type': TYPES[extensionOf(file)] ?? 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        'Last-Modified': info.mtime.toUTCString(),
      };
      const range = parseRange(req.headers.range, info.size);
      if (range === 'invalid') {
        res.writeHead(416, {...CORS, 'Content-Range': `bytes */${info.size}`}).end();
        return;
      }
      const {start, end} = range ?? {start: 0, end: info.size - 1};
      headers['Content-Length'] = info.size === 0 ? 0 : end - start + 1;
      if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD' || info.size === 0) {
        res.end();
        return;
      }
      const stream = createReadStream(file, {start, end});
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(500, CORS);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const {port} = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
