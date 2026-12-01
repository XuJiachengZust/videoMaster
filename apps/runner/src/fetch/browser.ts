// 无头浏览器会话（playwright-core）：每次全新会话、默认 UA、不导入 cookie、不伪装指纹；以匿名访客打开页面，
// 截获页面自己（由它自己的脚本签名）请求回来的 JSON。浏览器显式不走代理（设了 VC_FETCH_PROXY 才经它出去）。
// 页面里的视频流请求直接拦掉（下载另走一路），省带宽。
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { directEnv, fetchProxy } from './http.ts';
import { FetchFail } from './types.ts';

/** 要截获的请求：test 认 URL；required 的都到了才算完。 */
export type Capture = { name: string; test: (url: string) => boolean; required?: boolean };

export type BrowserResult = {
  /** 截获到的 JSON，按 capture 名字。 */
  json: Record<string, unknown>;
  finalUrl: string;
  /** 页面正文（没等到要的请求时用来判断原因）。 */
  text: string;
  /** 页面真去要了验证码题目。 */
  captcha: boolean;
  elapsedMs: number;
};

export type BrowserOptions = {
  /** 页面打开后最多等多久（毫秒），缺省 25 秒。 */
  timeoutMs?: number;
  /** 认“真弹了验证码”的请求（加载验证 SDK 脚本不算）。 */
  captchaApi?: RegExp;
  /** required 的都到了以后，再等 optional 的多久（毫秒），缺省 1 秒。 */
  graceMs?: number;
};

/** 打开 url，截获 captures。打不开页面抛 FetchFail network；其余情况把拿到的交回去，由 provider 判断。 */
export type BrowserRun = (url: string, captures: Capture[], opts?: BrowserOptions) => Promise<BrowserResult>;

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/**
 * 开发时的兜底：仓库里包装模板（packages/remotion-kit）的 Chrome Headless Shell 缓存目录，同它的 cli/cache.ts。
 * 打进 App 以后这个相对路径不存在，只在目录真有时才用；App 里由 VC_BROWSER_EXECUTABLE 或 VC_RENDER_CACHE_READONLY 给。
 */
function repoTemplateCache(): string | null {
  try {
    const dir = fileURLToPath(new URL('../../../../packages/remotion-kit/.cache/', import.meta.url));
    return existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}

/** Chrome Headless Shell 可执行文件的名字（Windows 版带 .exe）。 */
const SHELL_NAMES = ['chrome-headless-shell', 'chrome-headless-shell.exe'];

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** 在缓存目录里找 Chrome Headless Shell：VC_RENDER_CACHE_READONLY（App 构建时备好的，只读）→ VC_RENDER_CACHE → 开发时仓库里的 → ~/.cache/vc-render。 */
function cachedHeadlessShell(env: NodeJS.ProcessEnv): string | null {
  const roots = [
    env.VC_RENDER_CACHE_READONLY?.trim(),
    env.VC_RENDER_CACHE?.trim(),
    repoTemplateCache(),
    join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), '.cache'), 'vc-render'),
  ].filter((d): d is string => Boolean(d));
  for (const root of roots) {
    const base = join(root, 'chrome-headless-shell');
    let versions: string[];
    try {
      versions = readdirSync(base).sort().reverse();
    } catch {
      continue;
    }
    for (const version of versions) {
      let platforms: string[];
      try {
        platforms = readdirSync(join(base, version));
      } catch {
        continue;
      }
      for (const platform of platforms) {
        for (const name of SHELL_NAMES) {
          const file = join(base, version, platform, `chrome-headless-shell-${platform}`, name);
          if (executable(file)) return file;
        }
      }
    }
  }
  return null;
}

/** VC_BROWSER_EXECUTABLE（App 里指向自带的 chrome-headless-shell）→ macOS 的 Google Chrome → 缓存里的 Chrome Headless Shell；都没有就报清楚。 */
export function findBrowser(env: NodeJS.ProcessEnv, platform = process.platform): string {
  const given = env.VC_BROWSER_EXECUTABLE?.trim();
  if (given) {
    if (!executable(given)) throw new Error(`VC_BROWSER_EXECUTABLE 不是可执行文件：${given}`);
    return given;
  }
  if (platform === 'darwin' && executable(MAC_CHROME)) return MAC_CHROME;
  const cached = cachedHeadlessShell(env);
  if (cached) return cached;
  throw new Error('找不到浏览器：设 VC_BROWSER_EXECUTABLE（容器里是 /usr/bin/chromium），或装 Google Chrome，或先跑一次 vc-render 让它缓存 Chrome Headless Shell');
}

/** 真起浏览器的 BrowserRun。 */
export function createBrowser(env: NodeJS.ProcessEnv): BrowserRun {
  return async (url, captures, opts = {}) => {
    const { chromium } = await import('playwright-core');
    const started = Date.now();
    const proxy = fetchProxy(env);
    const browser = await chromium.launch({
      executablePath: findBrowser(env),
      headless: true,
      // 本机 shell 里设了远程代理变量：去掉它们、显式不走代理；要走就只走 VC_FETCH_PROXY
      args: proxy ? [] : ['--no-proxy-server'],
      ...(proxy ? { proxy: { server: proxy } } : {}),
      env: directEnv(env),
      timeout: 30_000,
    });
    try {
      const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1366, height: 900 } });
      const page = await context.newPage();
      await page.route('**/*', (route) => (route.request().resourceType() === 'media' ? route.abort() : route.continue()));
      const json: Record<string, unknown> = {};
      let captchaAt = 0;
      page.on('response', (res) => {
        const u = res.url();
        if (!captchaAt && opts.captchaApi?.test(u)) captchaAt = Date.now();
        for (const c of captures) {
          if (c.name in json || !c.test(u)) continue;
          json[c.name] = null; // 占位，同一个请求只取第一次
          res.json().then(
            (j) => (json[c.name] = j),
            () => delete json[c.name],
          );
        }
      });
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/net::ERR_|ECONN|ENOTFOUND|EAI_AGAIN|Timeout/i.test(msg)) throw new FetchFail('network', `打不开页面：${msg.split('\n')[0]}`);
        throw err;
      }
      const required = captures.filter((c) => c.required);
      const done = () => required.every((c) => json[c.name] !== undefined && json[c.name] !== null);
      // 页面打开后最多等 timeoutMs；真弹了验证码，再等 5 秒还没好就不等了（验证码不会自己消失）
      const until = Date.now() + (opts.timeoutMs ?? 25_000);
      while (!done() && Date.now() < until) {
        if (captchaAt && Date.now() - captchaAt > 5_000) break;
        await page.waitForTimeout(250);
      }
      if (done()) {
        const grace = Date.now() + (opts.graceMs ?? 1_000);
        while (captures.some((c) => json[c.name] === undefined || json[c.name] === null) && Date.now() < grace) await page.waitForTimeout(100);
      }
      for (const k of Object.keys(json)) if (json[k] === null) delete json[k];
      const text = done() ? '' : await page.locator('body').innerText({ timeout: 2_000 }).catch(() => '');
      return { json, finalUrl: page.url(), text, captcha: Boolean(captchaAt), elapsedMs: Date.now() - started };
    } finally {
      await browser.close().catch(() => {});
    }
  };
}
