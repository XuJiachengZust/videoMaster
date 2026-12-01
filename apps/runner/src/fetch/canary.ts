// canary：跑所有 provider 声明的联网测试用例（同 yt-dlp 的 _TESTS）。视频只校验元数据字段和流地址能不能用（取头 1 KB），
// 不下载整片；文章请求页面、校验提取出来的字段。不经过客户库（不占名额、不记日志）。npm run canary；有失败退出码 1。
import { createBrowser } from './browser.ts';
import { createHttp, errorText, retryNetwork, type Http } from './http.ts';
import { matchUrl, resolveShort } from './links.ts';
import type { ArticleProvider, ArticleTest, Expectation, Provider, ProviderContext, ProviderTest } from './provider.ts';
import { ARTICLE_PROVIDERS, PROVIDERS } from './providers/index.ts';
import { loadArticlePage } from './read.ts';
import { FetchFail, type Article, type Extraction, type Source, type VideoInfo } from './types.ts';
import { createYtDlp } from './ytdlp.ts';

export type CanaryRow = { platform: string; name: string; status: 'ok' | 'fail' | 'skip'; ms: number; detail: string };

/** 一个字段对不对：字面值完全一致，正则匹配，Number／String 表示“是数字／非空字符串”。 */
export function checkField(actual: unknown, want: Expectation): boolean {
  if (want === Number) return typeof actual === 'number' && Number.isFinite(actual);
  if (want === String) return typeof actual === 'string' && actual.length > 0;
  if (want instanceof RegExp) return typeof actual === 'string' && want.test(actual);
  return actual === want;
}

export function checkInfo(info: VideoInfo | Article, expect: Partial<Record<string, Expectation>>): string[] {
  const bad: string[] = [];
  const got = info as Record<string, unknown>;
  for (const [key, want] of Object.entries(expect) as [string, Expectation][]) {
    const v = got[key];
    const shown = typeof v === 'string' && v.length > 80 ? `${JSON.stringify(v.slice(0, 80))}…` : JSON.stringify(v);
    if (!checkField(v, want)) bad.push(`${key}=${shown}（要 ${want === Number ? '数字' : want === String ? '非空字符串' : String(want)}）`);
  }
  return bad;
}

/** 下载方案里第一个能用来试的地址。 */
function probeSource(x: Extraction): Source | null {
  const m = x.media;
  if (m.kind === 'external') return m.probe ?? null;
  return { urls: m.video.urls, headers: m.video.headers };
}

/** 取流地址的头 1 KB：200／206 算能用。 */
async function probe(src: Source, ctx: ProviderContext): Promise<string | null> {
  const url = src.urls[0];
  if (!url) return '没有流地址';
  const res = await ctx.http(url, { headers: { ...src.headers, Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(20_000) });
  await res.body?.cancel().catch(() => {});
  return res.status === 200 || res.status === 206 ? null : `流地址 HTTP ${res.status}`;
}

export async function runCase(provider: Provider, t: ProviderTest, ctx: ProviderContext): Promise<CanaryRow> {
  const started = Date.now();
  const row = (status: CanaryRow['status'], detail: string): CanaryRow => ({ platform: provider.platform, name: t.name, status, ms: Date.now() - started, detail });
  const skip = t.requires?.(ctx.env);
  if (skip) return row('skip', skip);
  try {
    let ref = matchUrl(t.url, [provider]);
    if (ref.short) ref = await retryNetwork(() => resolveShort(ref, ctx.http, [provider]));
    if (ref.reject || !ref.id) return row('fail', `认不出链接：${ref.reject?.message ?? '没有作品编号'}`);
    const x = await retryNetwork(() => provider.extract(ref, ctx));
    const bad = checkInfo(x.info, t.expect);
    if (bad.length) return row('fail', `字段不对：${bad.join('；')}`);
    const src = probeSource(x);
    const streamError = src ? await retryNetwork(() => probe(src, ctx)) : '没有可以试的流地址';
    if (streamError) return row('fail', streamError);
    const kind = x.media.kind === 'split' ? '分轨' : x.media.kind === 'external' ? 'yt-dlp' : '单文件';
    const size = x.info.width && x.info.height ? `${x.info.width}×${x.info.height}` : '';
    return row('ok', [`${x.info.id}`, `${x.info.duration ?? '?'} 秒`, size, kind, x.subtitles.length ? `字幕 ${x.subtitles.length}` : ''].filter(Boolean).join('，'));
  } catch (err) {
    return row('fail', err instanceof FetchFail ? `${err.code}：${err.message}` : `出错了：${errorText(err)}`);
  }
}

/** 文章用例：请求页面（同知识库导入的请求方式）、提取、校验字段。 */
export async function runArticleCase(provider: ArticleProvider, t: ArticleTest, http: Http, env: NodeJS.ProcessEnv): Promise<CanaryRow> {
  const started = Date.now();
  const row = (status: CanaryRow['status'], detail: string): CanaryRow => ({ platform: provider.site, name: t.name, status, ms: Date.now() - started, detail });
  const skip = t.requires?.(env);
  if (skip) return row('skip', skip);
  try {
    const ref = provider.match(new URL(t.url));
    if (!ref) return row('fail', '认不出链接');
    const page = await loadArticlePage(ref, provider, http);
    const a = provider.extract(page, ref);
    const bad = checkInfo(a, t.expect);
    if (bad.length) return row('fail', `字段不对：${bad.join('；')}`);
    return row('ok', [a.title?.slice(0, 20), a.site_name, `正文 ${a.markdown.length} 字符`, `图片 ${a.images.length}`].filter(Boolean).join('，'));
  } catch (err) {
    return row('fail', err instanceof FetchFail ? `${err.code}：${err.message}` : `出错了：${errorText(err)}`);
  }
}

export async function runCanary(
  env: NodeJS.ProcessEnv,
  providers: readonly Provider[] = PROVIDERS,
  log: (line: string) => void = () => {},
  articles: readonly ArticleProvider[] = ARTICLE_PROVIDERS,
): Promise<CanaryRow[]> {
  const ctx: ProviderContext = { http: await createHttp(env), browser: createBrowser(env), ytdlp: createYtDlp(env), env, log };
  const rows: CanaryRow[] = [];
  for (const p of providers) {
    for (const t of p.tests) {
      const tt = p.platform === 'youtube' && !ctx.ytdlp ? { ...t, requires: () => '没装 yt-dlp（VC_YTDLP）' } : t;
      rows.push(await runCase(p, tt, ctx));
    }
  }
  for (const p of articles) for (const t of p.tests) rows.push(await runArticleCase(p, t, ctx.http, env));
  return rows;
}

const width = (s: string) => [...s].reduce((n, ch) => n + (/[⺀-￯]/.test(ch) ? 2 : 1), 0);
const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - width(s)));

/** 结果表（等宽对齐，中文算两格）。 */
export function formatTable(rows: CanaryRow[]): string {
  const mark = { ok: '通过', fail: '失败', skip: '跳过' } as const;
  const cells = [['平台', '用例', '结果', '用时', '说明'], ...rows.map((r) => [r.platform, r.name, mark[r.status], `${(r.ms / 1000).toFixed(1)}s`, r.detail])];
  const widths = cells[0].map((_, i) => Math.max(...cells.map((c) => width(c[i]))));
  return cells.map((c) => c.map((v, i) => pad(v, i === c.length - 1 ? 0 : widths[i])).join('  ').trimEnd()).join('\n');
}
