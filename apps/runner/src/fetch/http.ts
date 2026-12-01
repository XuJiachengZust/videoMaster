// HTTP 请求和边界判断：直连（不读代理环境变量）或 VC_FETCH_PROXY 显式指定的出口代理；网络错误最多重试 1 次；
// 请求页面不自动跟随跳转，跳到登录页、验证页、404 就停。
import { FetchFail } from './types.ts';

/** 和 fetch 同形状，测试里换成假的。 */
export type Http = (url: string, init?: RequestInit) => Promise<Response>;

/** 固定的 iPhone Safari UA：小红书页面和短链都用它，不换。 */
export const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
/** 固定的桌面 Chrome UA：B 站页面、网页文章用它，不换。 */
export const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

export const PROXY_ENV = 'VC_FETCH_PROXY';
/** 本机 shell 里可能设着的代理变量：访问平台一律不用它们（要代理就显式设 VC_FETCH_PROXY）。 */
export const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy'];

export function fetchProxy(env: NodeJS.ProcessEnv): string | null {
  return env[PROXY_ENV]?.trim() || null;
}

/** 子进程（浏览器、yt-dlp）的环境：去掉代理变量。 */
export function directEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !PROXY_VARS.includes(k)) out[k] = v;
  return out;
}

/** 缺省的 Http：Node 原生 fetch（不读代理变量，直连）；设了 VC_FETCH_PROXY 就经它出去。 */
export async function createHttp(env: NodeJS.ProcessEnv): Promise<Http> {
  const proxy = fetchProxy(env);
  if (!proxy) return (url, init) => fetch(url, init);
  const undici = await import('undici');
  const dispatcher = new undici.ProxyAgent(proxy);
  return (url, init) => undici.fetch(url, { ...(init as object), dispatcher } as Parameters<typeof undici.fetch>[1]) as unknown as Promise<Response>;
}

const NET_CODES = /^(ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR|ERR_STREAM_PREMATURE_CLOSE)/;

/** 网络错误：连不上、断流、超时、5xx（FetchFail network）。浏览器起不来、程序出错这类不算。 */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof FetchFail) return err.code === 'network' && !err.retried;
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err instanceof TypeError && /fetch failed|terminated|network/i.test(err.message)) return true;
  const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && NET_CODES.test(code);
}

export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message}（${err.cause.message}）` : err.message;
}

/** 网络错误最多再试 1 次；登录、验证、404 这类不重试。两次都是网络错误就抛 FetchFail network。 */
export async function retryNetwork<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    try {
      return await fn();
    } catch (again) {
      if (again instanceof FetchFail) throw again;
      if (!isNetworkError(again)) throw again;
      throw new FetchFail('network', `网络错误：${errorText(again)}`);
    }
  }
}

/** 通用的停止条件：跳到登录页、验证页、404。平台特有的（小红书“安全限制”）由 provider 的 redirectStop 补。 */
export function redirectStop(raw: string): FetchFail | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return new FetchFail('parse_changed', `跳转地址看不懂：${raw.slice(0, 200)}`);
  }
  const path = u.pathname.toLowerCase();
  const query = decodeURIComponent(u.search);
  if (/captcha|verify/.test(path) || /captcha|verifytype/i.test(query)) return new FetchFail('captcha', `跳到了验证页：${u.origin}${u.pathname}`);
  if (/(^|\/)(website-)?login|passport/.test(path)) return new FetchFail('login_required', `跳到了登录页：${u.origin}${u.pathname}`);
  if (/^\/404/.test(path)) {
    const msg = u.searchParams.get('error_msg');
    return new FetchFail('expired_or_private', `作品打不开${msg ? `：${msg}` : ''}（${u.origin}${u.pathname}）`);
  }
  return null;
}

export type PageOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** 平台特有的跳转停止条件，在通用判断之前。 */
  stop?: (url: URL) => FetchFail | null;
  /** 同一个域名内的跳转（如补斜杠）最多跟几次，缺省 0。 */
  sameHostHops?: number;
  /** 跨域名的跳转最多跟几次，缺省 0（平台页面不跟；网页文章跟几次 http→https、短网址这类）。 */
  hops?: number;
  /** 风控常用的状态码，遇到按 captcha 停。 */
  blockedStatus?: number[];
  /** 要登录的状态码（401），遇到按 login_required 停。 */
  loginStatus?: number[];
  /** 要的是网页：返回的不是 HTML（PDF、图片、压缩包……）就按 unsupported（file）停。 */
  html?: boolean;
  /** 页面最大字节数，缺省 30 MB，超过按 too_large 停。 */
  maxBytes?: number;
};

export type Page = { url: string; status: number; text: string; contentType: string };

const PAGE_MAX_BYTES = 30 * 1024 * 1024;

/** 按 Content-Type 或页面里 <meta charset> 声明的编码解码（国内不少站还是 GBK），缺省 UTF-8。 */
export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  let charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
    charset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const HTML_TYPE = /text\/html|application\/xhtml|text\/plain|^$/i;

/**
 * 请求一个页面：不自动跟随跳转（同域名内补斜杠这类、或调用方允许的几次跨域名跳转可以放行）。跳到登录、验证、404 就停；
 * 404／410 → expired_or_private；风控状态码 → captcha；要登录的状态码 → login_required；其他非 2xx → network（可重试）。
 */
export async function getPage(url: string, http: Http, opts: PageOptions = {}): Promise<Page> {
  let current = url;
  let crossHops = 0;
  for (let hop = 0; ; hop++) {
    const res = await http(current, { redirect: 'manual', headers: opts.headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const target = new URL(res.headers.get('location') ?? '', current);
      const stop = opts.stop?.(target) ?? redirectStop(target.toString());
      if (stop) throw stop;
      if (target.host === new URL(current).host && hop < (opts.sameHostHops ?? 0)) {
        current = target.toString();
        continue;
      }
      if (crossHops < (opts.hops ?? 0) && hop < 10) {
        crossHops++;
        current = target.toString();
        continue;
      }
      throw new FetchFail('parse_changed', `页面跳到了别处：${target.toString().slice(0, 200)}`);
    }
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail('expired_or_private', `页面 HTTP ${res.status}`);
    }
    if ((opts.blockedStatus ?? []).includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail('captcha', `页面被拦下（HTTP ${res.status}）`);
    }
    if ((opts.loginStatus ?? []).includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail('login_required', `页面要登录（HTTP ${res.status}）`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail('network', `页面 HTTP ${res.status}`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (opts.html && !HTML_TYPE.test(contentType.split(';')[0].trim())) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail('unsupported', `链接是文件，不是网页（${contentType}）`, { hint: 'file' });
    }
    const max = opts.maxBytes ?? PAGE_MAX_BYTES;
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > max) {
      await res.body?.cancel().catch(() => {});
      throw new FetchFail('too_large', `页面 ${(declared / 1048576).toFixed(0)} MB，超过上限`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > max) throw new FetchFail('too_large', `页面 ${(bytes.length / 1048576).toFixed(0)} MB，超过上限`);
    return { url: current, status: res.status, text: decodeHtml(bytes, contentType), contentType };
  }
}

/** 页面里 `window.<name> = {...}` 的 JSON（裸的 undefined 换成 null）。找不到或解析不了返回 null。 */
export function embeddedJson(html: string, name: string): Record<string, any> | null {
  const marker = new RegExp(`window\\.${name.replace(/[.$]/g, '\\$&')}\\s*=\\s*`);
  const m = marker.exec(html);
  if (!m) return null;
  const start = m.index + m[0].length;
  if (html[start] !== '{') return null;
  // 按括号配对找到对象结尾（跳过字符串里的括号）
  let depth = 0;
  let inStr: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        const value = JSON.parse(html.slice(start, i + 1).replace(/\bundefined\b/g, 'null'));
        return value && typeof value === 'object' ? value : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}
