// 网页文章的共用部分（各文章 provider 都用）：解析 HTML、页面元数据（og、JSON-LD、百度新闻源标记）、发布时间、
// 正文转 Markdown（图片和链接改成绝对地址，图片只记链接不下载）、登录墙／验证页／付费墙的判断、地址规范化（去重用）。
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { FetchFail } from './types.ts';

// 用到的 DOM 只有这些（tsconfig 不带 DOM 库，linkedom 的对象按这个形状用）。
export interface DomElement {
  readonly tagName: string;
  textContent: string | null;
  innerHTML: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement> & Iterable<DomElement>;
  remove(): void;
  readonly childNodes: ArrayLike<unknown> & Iterable<unknown>;
  replaceWith(...nodes: unknown[]): void;
}
export interface DomDocument {
  readonly body: DomElement | null;
  readonly documentElement: DomElement;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement> & Iterable<DomElement>;
}

export function parseDocument(html: string): DomDocument {
  return parseHTML(html).document as unknown as DomDocument;
}

export const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? '').replace(/[\s\u00a0\u3000]+/g, ' ').trim();
  return t || null;
};

const attr = (doc: DomDocument, selector: string, name = 'content') => clean(doc.querySelector(selector)?.getAttribute(name));

/** 去掉脚本、样式后页面上能看到的字（判断登录墙、验证页用；脚本里常有“付费”“违规”这类字，不能算）。 */
export function visibleText(doc: DomDocument, without: string[] = []): string {
  const body = doc.body;
  if (!body) return '';
  const removed: DomElement[] = [];
  for (const el of body.querySelectorAll(['script', 'style', 'noscript', 'template', ...without].join(','))) removed.push(el);
  for (const el of removed) el.remove();
  return (body.textContent ?? '').replace(/[\s\u00a0\u3000]+/g, ' ').trim();
}

// ---------- 页面元数据 ----------

export type PageMeta = {
  title: string | null;
  siteName: string | null;
  author: string | null;
  description: string | null;
  image: string | null;
  /** unix 秒。 */
  timestamp: number | null;
  canonical: string | null;
  /** JSON-LD 声明了 isAccessibleForFree: false（付费墙的标准写法）。 */
  paywalled: boolean;
};

type Ld = Record<string, any>;

function jsonLd(doc: DomDocument): Ld[] {
  const out: Ld[] = [];
  const add = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === 'object') {
      out.push(v as Ld);
      if (Array.isArray((v as Ld)['@graph'])) (v as Ld)['@graph'].forEach(add);
    }
  };
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      add(JSON.parse(s.textContent ?? ''));
    } catch {
      // 坏的 JSON-LD 跳过
    }
  }
  return out;
}

const ldName = (v: unknown): string | null => {
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) return clean(v.map(ldName).filter(Boolean).join('、'));
  if (v && typeof v === 'object') return clean((v as Ld).name);
  return null;
};
const ldImage = (v: unknown): string | null => {
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) return ldImage(v[0]);
  if (v && typeof v === 'object') return clean((v as Ld).url);
  return null;
};

const DATE_META = [
  'meta[property="article:published_time"]',
  'meta[name="article:published_time"]',
  'meta[itemprop="datePublished"]',
  'meta[name="pubdate"]',
  'meta[name="PubDate"]',
  'meta[name="publishdate"]',
  'meta[name="publish_time"]',
  'meta[name="publication_date"]',
  'meta[name="date"]',
  'meta[property="og:release_date"]',
];

const ARTICLE_TYPES = /Article|Posting|Report|BlogPosting/i;

export function pageMeta(doc: DomDocument): PageMeta {
  const lds = jsonLd(doc);
  const ld = lds.find((x) => ARTICLE_TYPES.test(String(x['@type'] ?? ''))) ?? {};
  let timestamp: number | null = parseDate(ld.datePublished);
  for (const sel of DATE_META) if (timestamp === null) timestamp = parseDate(attr(doc, sel));
  if (timestamp === null) timestamp = parseDate(attr(doc, 'time[datetime]', 'datetime'));
  // 百度新闻源的标记，国内新闻站多数有
  if (timestamp === null) timestamp = parseDate(clean(doc.querySelector('#pubtime_baidu')?.textContent));
  const metaAuthor = attr(doc, 'meta[name="author"]');
  return {
    title: clean(ld.headline) ?? attr(doc, 'meta[property="og:title"]') ?? attr(doc, 'meta[name="twitter:title"]'),
    siteName: attr(doc, 'meta[property="og:site_name"]') ?? ldName(ld.publisher) ?? attr(doc, 'meta[name="application-name"]'),
    // meta author 写成站点英文名（chinanews 这种）的不算作者
    author: ldName(ld.author) ?? (metaAuthor && !/^[a-z0-9.-]+$/.test(metaAuthor) ? metaAuthor : null) ?? labelled(doc, '#author_baidu', '作者'),
    description: attr(doc, 'meta[property="og:description"]') ?? attr(doc, 'meta[name="description"]'),
    image: attr(doc, 'meta[property="og:image"]') ?? ldImage(ld.image),
    timestamp,
    canonical: attr(doc, 'link[rel="canonical"]', 'href') ?? attr(doc, 'meta[property="og:url"]'),
    paywalled: lds.some((x) => x.isAccessibleForFree === false || x.isAccessibleForFree === 'False' || x.isAccessibleForFree === 'false'),
  };
}

/** “作者：张三”这种带标签的文字，去掉标签。 */
function labelled(doc: DomDocument, selector: string, label: string): string | null {
  const t = clean(doc.querySelector(selector)?.textContent);
  return t ? clean(t.replace(new RegExp(`^${label}\\s*[:：]\\s*`), '')) : null;
}

const TZ = '+08:00';

/**
 * 发布时间 → unix 秒。认 ISO 8601、unix 秒或毫秒、“2026-10-29 10:29:45”“2026年10月29日 10:29”“2026/10/29”；
 * 没写时区的按 +08:00。认不出返回 null。
 */
export function parseDate(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (/^\d{10}$/.test(s)) return Number(s);
  if (/^\d{13}$/.test(s)) return Math.floor(Number(s) / 1000);
  const m = /(20\d{2}|19\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*T?\s*(\d{1,2})\s*[:：时]\s*(\d{2})(?:\s*[:：分]\s*(\d{2}))?)?/.exec(s);
  if (!m) return null;
  const pad = (v: string | undefined) => (v ?? '0').padStart(2, '0');
  const after = s.slice(m.index + m[0].length);
  const zone = /^(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})/i.exec(after)?.[1];
  const tz = zone ? (zone.toUpperCase() === 'Z' ? 'Z' : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone) : TZ;
  const ms = Date.parse(`${m[1]}-${pad(m[2])}-${pad(m[3])}T${pad(m[4])}:${pad(m[5])}:${pad(m[6])}${tz}`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** 页面文字里的第一个日期时间（实在没有元数据时用）。 */
export function dateInText(text: string): number | null {
  const m = /(20\d{2})\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?(?:\s*\d{1,2}\s*[:：]\s*\d{2}(?:\s*[:：]\s*\d{2})?)?/.exec(text);
  return m ? parseDate(m[0]) : null;
}

const SITE_SUFFIX = /^(.{4,}?)\s*[-_|–—]\s*([^-_|–—]{1,12})$/;
const SITE_WORD = /网|报|新闻|日报|频道|在线|客户端|周刊|杂志|博客|News|Times|Daily|Post|Journal|Media|Blog/i;

/** 标题去掉“-中新网”“ | 某某日报”这类站名尾巴；返回标题和尾巴里的站名。 */
export function splitTitle(title: string, siteName: string | null): { title: string; site: string | null } {
  const m = SITE_SUFFIX.exec(title.trim());
  if (!m) return { title: title.trim(), site: null };
  const tail = m[2].trim();
  if ((siteName && tail === siteName) || SITE_WORD.test(tail)) return { title: m[1].trim(), site: tail };
  return { title: title.trim(), site: null };
}

// ---------- 正文 ----------

/** 相对地址、协议相对地址（//img...）改成绝对地址；不是 http(s) 的返回 null。 */
export function absoluteUrl(raw: string | null | undefined, base: string): string | null {
  const s = (raw ?? '').trim();
  if (!s || s.startsWith('data:') || s.startsWith('javascript:')) return null;
  try {
    const u = new URL(s, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const DROP = 'script, style, noscript, template, iframe, svg, form, button, input, select, textarea, canvas, video, audio, object, embed';

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });

/**
 * 正文区域 → Markdown：图片（src 或懒加载的 data-src）和链接改成绝对地址，图片只记链接；
 * 去掉脚本、表单、播放器这类；段首的全角空格、多余空行收掉。返回 Markdown 和正文里的图片地址。
 */
export function toMarkdown(root: DomElement, base: string): { markdown: string; images: string[] } {
  const drop: DomElement[] = [];
  for (const el of root.querySelectorAll(DROP)) drop.push(el);
  for (const el of drop) el.remove();
  const images: string[] = [];
  for (const img of root.querySelectorAll('img')) {
    const src = absoluteUrl(img.getAttribute('data-src') || img.getAttribute('src') || img.getAttribute('data-original'), base);
    if (!src) {
      img.remove();
      continue;
    }
    img.setAttribute('src', src);
    for (const a of ['data-src', 'srcset', 'data-srcset', 'style', 'width', 'height']) img.removeAttribute(a);
    if (!images.includes(src)) images.push(src);
  }
  // 公众号排版常见的套娃加粗、空加粗：拆掉，免得 Markdown 里一串 ****
  const inline = 'strong, b, em, i';
  for (const el of [...root.querySelectorAll('strong strong, b b, strong b, b strong, em em, i i, em i, i em')]) el.replaceWith(...el.childNodes);
  for (const el of [...root.querySelectorAll(inline)]) if (!clean(el.textContent) && !el.querySelector('img')) el.replaceWith(...el.childNodes);
  for (const a of root.querySelectorAll('a[href]')) {
    const href = absoluteUrl(a.getAttribute('href'), base);
    if (href) a.setAttribute('href', href);
    else a.removeAttribute('href');
  }
  let fenced = false;
  const lines = turndown
    .turndown(root.innerHTML)
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) fenced = !fenced;
      // 代码块里原样留；正文段首的全角空格（中文排版的缩进）去掉
      return fenced ? line : line.replace(/^[ \t]*\u3000[\s\u3000]*/, '').replace(/[ \t\u3000]+$/, '');
    });
  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown, images };
}

/** 通用正文提取（Mozilla Readability，Firefox 阅读模式那一套）。会改动 doc，元数据先取。没提取到返回 null。 */
export function readable(doc: DomDocument, base: string): { title: string | null; byline: string | null; siteName: string | null; markdown: string; images: string[]; text: string } | null {
  const reader = new Readability(doc as never, { charThreshold: 200 });
  const out = reader.parse();
  if (!out?.content) return null;
  const holder = parseDocument(`<!doctype html><html><body><div id="vc-article">${out.content}</div></body></html>`).querySelector('#vc-article');
  if (!holder) return null;
  const { markdown, images } = toMarkdown(holder, base);
  return { title: clean(out.title), byline: clean(out.byline), siteName: clean(out.siteName), markdown, images, text: clean(out.textContent) ?? '' };
}

/** Markdown 里的正文字数（去掉图片、链接地址和标记）。 */
export function wordCount(markdown: string): number {
  const text = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]/g, '');
  return (text.match(/[一-鿿]|[A-Za-z0-9]+/g) ?? []).length;
}

// ---------- 边界 ----------

const CAPTCHA_TEXT = /Just a moment\.\.\.|Checking your browser|Attention Required! \| Cloudflare|cf-chl|请完成(安全|人机)?验证|完成验证后即可继续访问|拖动下方滑块|滑动验证|人机验证|访问验证|安全验证|环境异常/i;
const LOGIN_TEXT = /登录后(查看|阅读|继续|可见)|请先登录|登录查看全文|登录即可查看|扫码登录后|log in to (continue|read)|sign in to (continue|read)|please (log|sign) in/i;
const PAYWALL_TEXT = /付费(后)?(阅读|查看)全文|订阅(后|即可)?(阅读|查看)全文|开通会员(后)?(阅读|查看)|会员专享(内容|文章)|subscribe to (continue|read)|subscribers only|this (article|story) is for subscribers/i;

/**
 * 没提取到正文（或正文很短）时看看是不是停在了边界上：验证页 → captcha，登录墙 → login_required，
 * 付费墙 → login_required（restricted）。都不是返回 null。
 */
export function wallOf(text: string): FetchFail | null {
  if (CAPTCHA_TEXT.test(text)) return new FetchFail('captcha', '页面要先做人机验证');
  if (PAYWALL_TEXT.test(text)) return new FetchFail('login_required', '付费或会员才能看全文', { hint: 'restricted' });
  if (LOGIN_TEXT.test(text)) return new FetchFail('login_required', '页面要登录才能看全文');
  return null;
}

/** 正文至少要有这么多字才算提取到了（再短多半是登录墙、导航页或只有视频）。 */
export const MIN_BODY_CHARS = 60;
/** 正文短于这个、页面上又有验证或登录提示的，按验证页、登录墙算。 */
export const SHORT_BODY_CHARS = 500;

// ---------- 地址规范化 ----------

/** 分享、统计用的参数，去重时不算。 */
const TRACKING = /^(utm_\w+|spm|spm_id_from|from|from_source|share\w*|sharer\w*|scene|srcid|clicktime|enterid|isappinstalled|wfr|timestamp|ts|ref|ref_src|fbclid|gclid|mc_cid|mc_eid|vd_source|chksm|exptype|exportkey|pass_ticket|key|ascene|devicetype|version|lang|nettype|abtest_cookie|wx_header|poc_token|session_us|xtrack|_?t)$/i;

/** 去重用的规范化地址：不分 http／https、去掉 www.、片段、分享统计参数、末尾斜杠，剩下的参数排序。 */
export function normalizeUrl(u: URL): string {
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  const path = u.pathname.replace(/\/+$/, '') || '';
  const port = u.port && !['80', '443'].includes(u.port) ? `:${u.port}` : '';
  return `${host}${port}${path}${query}`;
}
