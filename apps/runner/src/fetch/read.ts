// 网页文章导入的总流程（知识库用，和 vc fetch 的 run.ts 同一套限额日志、HTTP 边界、封面下载）：
// 认链接（文章注册表）→ 占名额（article 类，VC_READ_DAILY_LIMIT）→ 普通请求公开页面（跟随几次跳转，遇到登录、验证、404 就停）
// → provider.extract() → article.md（标题、来源、正文 Markdown，图片只记链接）、cover.jpg（首图）、meta.json → 记日志。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/db.ts';
import { isoTime } from '../util.ts';
import { wordCount } from './article.ts';
import { rmQuiet } from './download.ts';
import { createHttp, getPage, retryNetwork, type Http, type Page } from './http.ts';
import { finish, reserve } from './ledger.ts';
import { articleMessage } from './messages.ts';
import { saveCover } from './post.ts';
import type { ArticleProvider, ArticleRef } from './provider.ts';
import { ARTICLE_PROVIDERS } from './providers/index.ts';
import { exitCodeFor, FetchFail, type Article, type ArticleFile, type ArticleMeta, type ExitCode } from './types.ts';

export type ReadDeps = { http?: Http; articles?: readonly ArticleProvider[]; now?: () => number };
export type ReadInput = { url: string; out: string; env: NodeJS.ProcessEnv };
export type ReadResult = { code: ExitCode; meta: ArticleMeta; log: string[] };

/** 按文章注册表认链接（通用网页 provider 认所有 http(s) 地址）。 */
export function matchArticle(raw: string, providers: readonly ArticleProvider[] = ARTICLE_PROVIDERS): { ref: ArticleRef; provider: ArticleProvider } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  for (const provider of providers) {
    const ref = provider.match(u);
    if (ref) return { ref, provider };
  }
  return null;
}

/** 请求文章页面：provider 的固定请求头，跟随几次跳转（http→https、短网址），遇到登录、验证、404、文件就停；网络错误重试 1 次。 */
export function loadArticlePage(ref: ArticleRef, provider: ArticleProvider, http: Http): Promise<Page> {
  return retryNetwork(() => getPage(ref.url, http, { headers: provider.headers, hops: 5, sameHostHops: 5, blockedStatus: [403, 412, 429], loginStatus: [401], html: true }));
}

/** article.md：标题、来源一行、正文。 */
export function articleMarkdown(a: Article, sourceUrl: string, publishedAt: string | null): string {
  const source = [a.site_name, a.author && a.author !== a.site_name ? a.author : null, publishedAt?.slice(0, 16).replace('T', ' ')].filter(Boolean).join(' · ');
  return [`# ${a.title ?? '（无标题）'}`, '', `> ${source ? `${source} · ` : ''}原文：${sourceUrl}`, '', a.markdown, ''].join('\n');
}

/** 读一篇网页文章到 out：返回退出码和 meta（已写进 out/meta.json）。 */
export async function runRead(db: Db, workspace: string, input: ReadInput, deps: ReadDeps = {}): Promise<ReadResult> {
  const env = input.env;
  const now = deps.now ?? Date.now;
  const log: string[] = [];
  const dir = input.out;
  mkdirSync(dir, { recursive: true });
  const matched = matchArticle(input.url, deps.articles ?? ARTICLE_PROVIDERS);
  const res = reserve(db, workspace, {
    now: now(),
    url: input.url.slice(0, 500),
    platform: matched?.ref.site ?? null,
    itemId: matched?.ref.id ?? null,
    outDir: dir,
    count: Boolean(matched),
    env,
    kind: 'article',
  });
  let article: Article | null = null;
  let finalUrl: string | null = null;
  const files: ArticleFile[] = [];
  let fail: FetchFail | null = null;
  if (!matched) fail = new FetchFail('unsupported', '不是网页地址');
  else if (res.limited) fail = new FetchFail('rate_limited', '今天导入网页文章的次数用完了');
  else {
    const { ref, provider } = matched;
    try {
      const http = deps.http ?? (await createHttp(env));
      const page = await loadArticlePage(ref, provider, http);
      finalUrl = page.url;
      article = provider.extract(page, ref);
      log.push(`正文 ${article.markdown.length} 字符，图片 ${article.images.length} 张（只记链接）`);
      if (article.thumbnail && (await saveCover({ urls: [article.thumbnail] }, dir, http, env, (line) => log.push(line)))) files.push('cover.jpg');
    } catch (err) {
      fail = err instanceof FetchFail ? err : new FetchFail('parse_changed', `出错了：${err instanceof Error ? err.message : String(err)}`);
      log.push(fail.message);
      article = null;
    }
  }
  const publishedAt = article?.timestamp ? isoTime(article.timestamp * 1000) : null;
  if (article && !fail) {
    writeFileSync(join(dir, 'article.md'), articleMarkdown(article, input.url, publishedAt));
    files.unshift('article.md');
  } else {
    rmQuiet(join(dir, 'article.md'));
  }
  const meta: ArticleMeta = {
    status: fail ? 'needs_upload' : 'ok',
    kind: 'article',
    site: matched?.ref.site ?? null,
    source_url: input.url,
    webpage_url: article?.canonical_url ?? finalUrl,
    extractor: matched?.provider.extractor ?? null,
    id: matched?.ref.id ?? null,
    title: article?.title ?? null,
    author: article?.author ?? null,
    site_name: article?.site_name ?? null,
    timestamp: article?.timestamp ?? null,
    published_at: publishedAt,
    description: article?.description ?? null,
    thumbnail: article?.thumbnail ?? null,
    images: article?.images ?? [],
    word_count: article ? wordCount(article.markdown) : null,
    files: fail ? [] : files,
    fetched_at: isoTime(now()),
    method: 'page',
    ...(fail ? { error_code: fail.code, customer_message: articleMessage(fail.code, { label: matched?.provider.label ?? '网页', hint: fail.hint }) } : {}),
  };
  const code = exitCodeFor(meta.error_code ?? null);
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  finish(db, res.rowId, { now: now(), meta: { id: meta.id, status: meta.status }, error: meta.error_code ?? null, exitCode: code });
  return { code, meta, log };
}
