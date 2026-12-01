// 通用网页文章：普通请求公开页面，Mozilla Readability 提取正文转 Markdown；标题、作者、来源、发布时间按
// JSON-LD → og／meta → 百度新闻源标记（#pubtime_baidu）→ 页面文字 的顺序取。认所有 http(s) 地址，放在注册表最后。
import { clean, dateInText, MIN_BODY_CHARS, normalizeUrl, pageMeta, parseDocument, readable, SHORT_BODY_CHARS, splitTitle, visibleText, wallOf } from '../article.ts';
import { DESKTOP_UA, type Page } from '../http.ts';
import type { ArticleProvider, ArticleRef } from '../provider.ts';
import { FetchFail, type Article } from '../types.ts';

export const PAGE_HEADERS = {
  'User-Agent': DESKTOP_UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
};

/** 去掉分享参数后的请求地址。 */
function cleanUrl(u: URL): string {
  const out = new URL(u.toString());
  out.hash = '';
  for (const k of [...out.searchParams.keys()]) if (/^(utm_\w+|spm|share\w*|sharer\w*|from|scene|srcid|fbclid|gclid)$/i.test(k)) out.searchParams.delete(k);
  return out.toString();
}

/** 通用提取：先取元数据（Readability 会改动页面），再提正文。 */
export function extractGeneric(page: Page): Article {
  const doc = parseDocument(page.text);
  const meta = pageMeta(doc);
  const title = clean(doc.querySelector('title')?.textContent) ?? '';
  const text = visibleText(parseDocument(page.text));
  const wall = wallOf(`${title} ${text}`);
  if (meta.paywalled) throw new FetchFail('login_required', '页面声明了付费才能看全文', { hint: 'restricted' });
  const body = readable(doc, page.url);
  if (!body || body.text.length < MIN_BODY_CHARS) throw wall ?? new FetchFail('parse_changed', body ? `正文只有 ${body.text.length} 个字` : '没提取到正文');
  // 付费墙（只露一段开头）不管正文多长都算；验证页、登录墙只在正文很短时算（正常页面的评论区也常有“请先登录”）
  if (wall && (wall.hint === 'restricted' || body.text.length < SHORT_BODY_CHARS)) throw wall;
  const rawTitle = meta.title ?? body.title ?? (title || null);
  const split = rawTitle ? splitTitle(rawTitle, meta.siteName ?? body.siteName) : { title: null, site: null };
  return {
    title: split.title,
    author: meta.author ?? body.byline,
    site_name: meta.siteName ?? body.siteName ?? split.site,
    timestamp: meta.timestamp ?? dateInText(text),
    description: meta.description,
    markdown: body.markdown,
    images: body.images,
    thumbnail: meta.image ?? body.images[0] ?? null,
    canonical_url: meta.canonical,
  };
}

export const web: ArticleProvider = {
  site: 'web',
  extractor: 'readability',
  label: '网页',
  headers: PAGE_HEADERS,
  match(url: URL): ArticleRef | null {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return { site: 'web', url: cleanUrl(url), key: normalizeUrl(url) };
  },
  extract: (page) => extractGeneric(page),
  tests: [
    {
      name: '中新网新闻',
      url: 'https://www.chinanews.com.cn/gn/2026/10-29/10722568.shtml',
      expect: { title: /中国之治/, site_name: '中新网', timestamp: Number, markdown: String },
    },
  ],
};
