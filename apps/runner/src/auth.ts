// 浏览器访问的令牌：runner 启动时打印 http://127.0.0.1:<端口>/?token=<令牌>，打开它时令牌对就写一个 HttpOnly cookie
// （名字带端口，同一台电脑开几个 runner 不会互相覆盖），跳回不带令牌的地址；之后同源的 /api/* 请求都带着它。
// 脚本和测试照旧用 Authorization: Bearer <令牌>。
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

function same(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** cookie 名：vc_token_<Host 头里的端口>（Host 已由 server.ts 核对过是本机地址）。 */
export function cookieName(req: IncomingMessage): string {
  const port = /:(\d+)$/.exec(req.headers.host ?? '')?.[1] ?? '0';
  return `vc_token_${port}`;
}

function cookieToken(req: IncomingMessage): string | null {
  const name = cookieName(req);
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** 请求带的令牌对不对：Bearer 头或 cookie，有一个对就行。 */
export function authorized(req: IncomingMessage, token: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
  if (m && same(m[1].trim(), token)) return true;
  const c = cookieToken(req);
  return c !== null && same(c, token);
}

/**
 * GET 页面地址带 ?token=：对就写 cookie 并 302 到去掉 token 的地址，返回 true（已回应）；
 * 不对回 401 文字页，也返回 true；没带 token 返回 false，照常处理。
 */
export function tokenLogin(req: IncomingMessage, res: ServerResponse, url: URL, path: string, token: string): boolean {
  const given = url.searchParams.get('token');
  if (given === null || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  if (!same(given, token)) {
    const text = '链接里的令牌不对：请用 runner 启动时打印的链接打开。';
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' });
    res.end(text);
    return true;
  }
  url.searchParams.delete('token');
  const rest = url.searchParams.toString();
  res.writeHead(302, {
    'Set-Cookie': `${cookieName(req)}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`,
    Location: path + (rest ? `?${rest}` : ''),
    'Cache-Control': 'no-store',
  });
  res.end();
  return true;
}
