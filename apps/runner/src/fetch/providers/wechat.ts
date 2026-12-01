// 公众号文章（mp.weixin.qq.com/s/…）：普通请求公开的文章页（不登录、不带 cookie），正文取 #js_content，
// 标题 #activity-name、公众号名 #js_name、作者 meta author、发布时间页面脚本里的 ct（unix 秒）、首图 msg_cdn_url。
// 页面里内联的脚本有“违规”“付费”这类字，边界只看去掉脚本后能看到的字。
import { clean, normalizeUrl, pageMeta, parseDocument, toMarkdown, visibleText, wallOf } from '../article.ts';
import type { Page } from '../http.ts';
import { isHost } from '../links.ts';
import type { ArticleProvider, ArticleRef } from '../provider.ts';
import { FetchFail, type Article } from '../types.ts';
import { extractGeneric, PAGE_HEADERS } from './web.ts';

/** 已删除、违规、被投诉、账号迁移或封禁：文章打不开。 */
const GONE = /该内容已被发布者删除|已被发布者删除|此内容因违规无法查看|此内容被投诉且经审核|涉嫌侵权，无法查看|内容已被删除|该公众号已迁移|帐号已迁移|账号已迁移|此帐号已被屏蔽|此账号已被屏蔽|此帐号已被封|此账号已被封|该文章已被删除|链接已过期|参数错误/;
/** 只能在微信里看（要登录微信）。 */
const WECHAT_ONLY = /请在微信客户端打开链接|仅限微信内(打开|查看)|请使用微信扫描二维码/;
/** 付费文章：正文外面的付费提示。 */
const PAID = /付费阅读|付费后(可)?阅读|阅读全文需付费|该内容需付费|解锁全文|试读结束/;

/** 页面脚本里的 `var name = "..."`（或 '...'、htmlDecode("...")）。 */
export function scriptVar(html: string, name: string): string | null {
  const m = new RegExp(`\\bvar\\s+${name}\\s*=\\s*(?:htmlDecode\\()?\\s*(["'])((?:\\\\.|(?!\\1).)*)\\1`).exec(html);
  if (!m) return null;
  const raw = m[2].replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(["'\\/])/g, '$1');
  return clean(decodeEntities(raw));
}

function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 认链接：/s/<编号>，或 /s?__biz=&mid=&idx=（键用这三个参数）。 */
function matchWechat(url: URL): ArticleRef | null {
  if (!isHost(url, 'mp.weixin.qq.com')) return null;
  const short = /^\/s\/([\w-]{6,})\/?$/.exec(url.pathname);
  if (short) return { site: 'wechat', url: `https://mp.weixin.qq.com/s/${short[1]}`, key: short[1], id: short[1] };
  if (/^\/s\/?$/.test(url.pathname)) {
    const biz = url.searchParams.get('__biz');
    const mid = url.searchParams.get('mid');
    const idx = url.searchParams.get('idx') ?? '1';
    const sn = url.searchParams.get('sn');
    if (biz && mid) {
      const keep = new URLSearchParams({ __biz: biz, mid, idx, ...(sn ? { sn } : {}) });
      return { site: 'wechat', url: `https://mp.weixin.qq.com/s?${keep.toString()}`, key: `${biz}_${mid}_${idx}`, id: `${biz}_${mid}_${idx}` };
    }
  }
  // 公众号的其他页面（主页、合集）：当普通网页
  return { site: 'wechat', url: url.toString(), key: normalizeUrl(url) };
}

export function extractWechat(page: Page): Article {
  const doc = parseDocument(page.text);
  const content = doc.querySelector('#js_content');
  if (!content || (!clean(content.textContent) && !content.querySelector('img'))) {
    const text = visibleText(doc);
    if (GONE.test(text)) throw new FetchFail('expired_or_private', `文章打不开：${GONE.exec(text)![0]}`);
    if (WECHAT_ONLY.test(text)) throw new FetchFail('login_required', '只能在微信里打开');
    const wall = wallOf(text);
    if (wall) throw wall;
    // 图片消息、纯文字消息这类没有 #js_content 的，退到通用提取
    return extractGeneric(page);
  }
  const meta = pageMeta(doc);
  const title = clean(doc.querySelector('#activity-name')?.textContent) ?? meta.title ?? scriptVar(page.text, 'msg_title');
  const siteName = clean(doc.querySelector('#js_name')?.textContent) ?? scriptVar(page.text, 'nickname');
  const author = clean(doc.querySelector('meta[name="author"]')?.getAttribute('content')) ?? clean(doc.querySelector('#js_author_name')?.textContent);
  const ct = Number(scriptVar(page.text, 'ct') ?? scriptVar(page.text, 'create_time'));
  const description = scriptVar(page.text, 'msg_desc') ?? meta.description;
  const cover = scriptVar(page.text, 'msg_cdn_url') ?? meta.image;
  const { markdown, images } = toMarkdown(content, page.url);
  // 付费提示在正文外面：去掉正文后再看
  const outside = visibleText(doc, ['#js_content']);
  if (PAID.test(outside)) throw new FetchFail('login_required', '付费文章，只能看到开头', { hint: 'restricted' });
  return {
    title,
    author: author && author !== siteName ? author : null,
    site_name: siteName,
    timestamp: Number.isFinite(ct) && ct > 0 ? ct : meta.timestamp,
    description,
    markdown,
    images,
    thumbnail: cover ?? images[0] ?? null,
    canonical_url: meta.canonical,
  };
}

export const wechat: ArticleProvider = {
  site: 'wechat',
  extractor: 'wechat',
  label: '公众号文章',
  headers: PAGE_HEADERS,
  match: matchWechat,
  extract: (page) => extractWechat(page),
  tests: [
    {
      name: '公众号文章（人民日报）',
      url: 'https://mp.weixin.qq.com/s/gwjwcDAZ6ETECfm8_BVA1A',
      expect: { title: String, site_name: String, timestamp: Number, markdown: String },
    },
  ],
};
