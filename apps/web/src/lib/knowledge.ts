// 知识库（docs/mvp.md“知识库”）：条目就是素材记录。这里放纯函数：来源分组、筛选和搜索、详情推导、字幕解析、粘贴链接识别。
import type { ContentItem, KnowledgeText, Material, StyleRecord } from '../api/types.ts';
import { detectVideoLink, type LinkPlatform } from './compose.ts';
import { duration as durationText } from './format.ts';

export const SOURCES = ['上传', '抖音', '小红书', 'B 站', 'YouTube', '网页', '其他'] as const;
export type Source = (typeof SOURCES)[number];
export type SourceFilter = Source | '全部';

const VIDEO_PLATFORM: Record<string, LinkPlatform> = { douyin: '抖音', xiaohongshu: '小红书', xhs: '小红书', bilibili: 'B 站', youtube: 'YouTube' };

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function videoPlatformOf(m: Pick<Material, 'platform' | 'sourceUrl'>): LinkPlatform | null {
  const key = (m.platform || '').toLowerCase();
  if (VIDEO_PLATFORM[key]) return VIDEO_PLATFORM[key];
  const label = Object.values(VIDEO_PLATFORM).find((v) => v === m.platform);
  if (label) return label;
  return m.sourceUrl ? (detectVideoLink(m.sourceUrl)?.platform ?? null) : null;
}

/** 条目属于哪个来源：上传、四个视频平台、网页文章；视频号这类不能导入的视频链接算“其他”。 */
export function sourceOf(m: Pick<Material, 'origin' | 'platform' | 'sourceUrl'>): Source {
  if (m.origin === 'article') return '网页';
  if (m.origin === 'link') return videoPlatformOf(m) || '其他';
  return '上传';
}

/** 网页文章的出处：公众号或域名。 */
export function siteOf(m: Pick<Material, 'platform' | 'sourceUrl'>): string | null {
  const p = (m.platform || '').toLowerCase();
  const host = hostOf(m.sourceUrl);
  if (p === 'weixin' || p === 'wechat' || p === 'mp' || host === 'mp.weixin.qq.com') return '公众号';
  if (p === 'shipinhao' || host === 'channels.weixin.qq.com') return '视频号';
  return host;
}

export const isImporting = (m: Pick<Material, 'status'>) => m.status === 'queued' || m.status === 'processing';
export const needsUpload = (m: Pick<Material, 'status'>) => m.status === 'needs_upload';

/** 正在跑的那一步（第几步、共几步）。 */
export function currentStep(m: Pick<Material, 'steps'>): { index: number; total: number; name: string; detail?: string | null } | null {
  const steps = m.steps || [];
  const i = steps.findIndex((s) => s.status === 'running' || s.status === 'processing');
  const j = i >= 0 ? i : steps.findIndex((s) => s.status === 'pending' || s.status === 'queued');
  if (j < 0) return null;
  return { index: j + 1, total: steps.length, name: steps[j].name, detail: steps[j].detail };
}

/** 列表上的状态字；处理完了返回空串。 */
export function stateLabel(m: Pick<Material, 'status' | 'steps'>): string {
  if (needsUpload(m)) return '需要你上传';
  if (m.status === 'error') return '出错了';
  if (m.status === 'queued' && !(m.steps || []).some((s) => s.status === 'done' || s.status === 'running')) return '排队中';
  if (isImporting(m)) {
    const s = currentStep(m);
    return s ? `${s.name}（${s.index}/${s.total}）` : '导入中';
  }
  return '';
}

/** 链接的短写法：域名 + 路径，太长截断。 */
export function shortUrl(url: string, max = 36): string {
  const s = url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 标题：有标题用标题；链接导入还没取到标题的用短链接；上传的用文件名。 */
export function itemTitle(m: Pick<Material, 'title' | 'name'> & Partial<Pick<Material, 'origin' | 'sourceUrl'>>): string {
  if (m.title) return m.title;
  if (m.origin && m.origin !== 'upload' && m.sourceUrl && m.name === m.sourceUrl) return shortUrl(m.sourceUrl);
  return m.name;
}

/** 封面框的形状：抖音、小红书和上传的视频是竖的，B 站、YouTube 是横的，其余方的。 */
export function coverShape(m: Pick<Material, 'origin' | 'kind' | 'platform' | 'sourceUrl'>): 'tall' | 'wide' | 'square' {
  const src = sourceOf(m);
  if (src === 'B 站' || src === 'YouTube') return 'wide';
  if (src === '抖音' || src === '小红书' || (src === '上传' && m.kind === 'video')) return 'tall';
  return 'square';
}

export function isVideoItem(m: Pick<Material, 'origin' | 'kind'>): boolean {
  return m.origin === 'link' || m.kind === 'video';
}

/** 字数：3200 字、1.2 万字。 */
export function charsText(n: number): string {
  return n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万字` : `${n} 字`;
}

/** 时长或字数，按条目类型取一个。 */
export function lengthLabel(m: Pick<Material, 'duration' | 'chars' | 'origin' | 'kind'>): string {
  const isText = m.origin === 'article' || m.kind === 'doc';
  if (!isText && m.duration) return durationText(m.duration * 1000);
  if (m.chars) return charsText(m.chars);
  if (m.duration) return durationText(m.duration * 1000);
  return '';
}

/** 作者或出处。 */
export function authorLabel(m: Pick<Material, 'uploader' | 'origin' | 'platform' | 'sourceUrl'>): string {
  if (m.origin === 'article') {
    const site = siteOf(m);
    return [m.uploader, site].filter(Boolean).join('，');
  }
  return m.uploader || '';
}

export function dateLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return '';
  const year = new Date().getFullYear();
  return Number(m[1]) === year ? `${Number(m[2])} 月 ${Number(m[3])} 日` : `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日`;
}

/** 用在了哪些视频和模板，带上名字。 */
export function usedByLabels(m: Pick<Material, 'usedBy'>, contents: Map<string, ContentItem>, styles: StyleRecord[] = []): { id: string; kind: 'video' | 'style' | 'other'; label: string }[] {
  return (m.usedBy || []).map((id) => {
    if (/^CNT-/.test(id)) return { id, kind: 'video' as const, label: contents.get(id)?.title || id };
    if (/^STY-/.test(id)) return { id, kind: 'style' as const, label: styles.find((s) => s.id === id)?.name || id };
    return { id, kind: 'other' as const, label: id };
  });
}

function haystack(m: Material): string {
  return [m.title, m.name, m.uploader, m.sourceUrl, m.platform, sourceOf(m), siteOf(m), m.scope, ...(m.usedBy || []), m.id].filter(Boolean).join('\n').toLowerCase();
}

/** 关键词（空格分开的几个词都要有）。 */
export function matchesQuery(m: Material, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const h = haystack(m);
  return words.every((w) => h.includes(w));
}

function rank(m: Material): number {
  if (needsUpload(m)) return 0;
  if (isImporting(m)) return 1;
  if (m.status === 'error') return 2;
  return 3;
}

/** 要你处理的（需要上传、导入中、出错）排前面，其余新的在前。 */
export function sortKnowledge(items: Material[]): Material[] {
  const indexed = items.map((m, i) => ({ m, i }));
  indexed.sort((a, b) => {
    const r = rank(a.m) - rank(b.m);
    if (r) return r;
    const ta = a.m.createdAt ? Date.parse(a.m.createdAt) : NaN;
    const tb = b.m.createdAt ? Date.parse(b.m.createdAt) : NaN;
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
    return b.i - a.i;
  });
  return indexed.map((x) => x.m);
}

/**
 * 列表筛选：来源 + 关键词。serverSearched 为真时关键词已经由 `GET /api/knowledge?q=` 搜过（可能搜到全文），
 * 这里不再按标题二次过滤。
 */
export function filterKnowledge(items: Material[], f: { source: SourceFilter; q?: string; serverSearched?: boolean }): Material[] {
  return sortKnowledge(items.filter((m) => (f.source === '全部' || sourceOf(m) === f.source) && (f.serverSearched || !f.q || matchesQuery(m, f.q))));
}

export function sourceCounts(items: Material[]): Record<SourceFilter, number> {
  const out = { 全部: items.length } as Record<SourceFilter, number>;
  for (const s of SOURCES) out[s] = 0;
  for (const m of items) out[sourceOf(m)] += 1;
  return out;
}

/* ---------- 详情 ---------- */

const TEXT_LABEL: Record<KnowledgeText['kind'], string> = { captions: '字幕', transcript: '转写', article: '正文', evidence: '分析笔记', other: '文字' };
export const textLabel = (k: KnowledgeText['kind']) => TEXT_LABEL[k] || '文字';

/** 全文的几份文字，按条目类型排：视频先字幕后转写，文章先正文。同类型有多份时标上序号。 */
export function detailTexts(m: Pick<Material, 'texts' | 'origin'>): (KnowledgeText & { key: string; label: string })[] {
  const order: KnowledgeText['kind'][] = m.origin === 'article' ? ['article', 'captions', 'transcript', 'evidence', 'other'] : ['captions', 'transcript', 'article', 'evidence', 'other'];
  const texts = [...(m.texts || [])].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const seen: Record<string, number> = {};
  return texts.map((t, i) => {
    const n = (seen[t.kind] = (seen[t.kind] || 0) + 1);
    const same = texts.filter((x) => x.kind === t.kind).length;
    return { ...t, key: `${t.kind}-${i}`, label: same > 1 ? `${textLabel(t.kind)} ${n}` : textLabel(t.kind) };
  });
}

/** 文字怎么显示：带时间的字幕（srt／vtt）、Markdown、纯文本。 */
export function textFormat(t: Pick<KnowledgeText, 'path' | 'text'>): 'cues' | 'markdown' | 'plain' {
  if (/\.(srt|vtt)$/i.test(t.path)) return 'cues';
  if (/\.(md|markdown)$/i.test(t.path)) return 'markdown';
  if (!t.path && t.text && /^\s*(WEBVTT|\d+\s*\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->)/.test(t.text)) return 'cues';
  // runner 详情的全文：字幕、转写按“[01:02] …”一行一句
  if (!t.path && t.text && /^\[(?:\d+:)?\d{1,2}:\d{2}\]/m.test(t.text)) return 'cues';
  if (!t.path && t.text && /^\s*#{1,3}\s/m.test(t.text)) return 'markdown';
  return 'plain';
}

export interface Cue {
  start: number;
  end: number | null;
  text: string;
}

function seconds(tc: string): number {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})(?:[,.](\d{1,3}))?/.exec(tc);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] || '0').padEnd(3, '0')) / 1000;
}

/** 解析 SRT／VTT 字幕成一条条带时间的句子（多行合成一行，去掉 VTT 的样式标签）。 */
export function parseCues(text: string): Cue[] {
  const out: Cue[] = [];
  const blocks = text.replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const body = lines
      .slice(i + 1)
      .map((l) => l.replace(/<[^>]+>/g, ''))
      .filter(Boolean);
    if (!body.length) continue;
    // 中文字幕多行直接接上；英文之间留一个空格
    const joined = body.reduce((acc, l) => (acc && /[a-z0-9]$/i.test(acc) && /^[a-z0-9]/i.test(l) ? `${acc} ${l}` : acc + l), '');
    out.push({ start: seconds(a), end: b ? seconds(b) : null, text: joined });
  }
  return out;
}

/** “[01:02] 一句话”这样一行一句的全文：带时间的行变成字幕，前面的说明行（平台字幕还是转写、简介）另放。 */
export function parseTimedLines(text: string): { intro: string[]; cues: Cue[] } {
  const intro: string[] = [];
  const cues: Cue[] = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^\[((?:\d+:)?\d{1,2}:\d{2})\]\s*(.*)$/.exec(line);
    if (m) cues.push({ start: seconds(m[1]), end: null, text: m[2] });
    else if (!cues.length) intro.push(line);
    else cues[cues.length - 1].text += line;
  }
  return { intro, cues };
}

/** 字幕时间：00:12、1:02:03。 */
export function cueTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 1234 → 1234，12345 → 1.2 万，1234567 → 123 万。 */
export function compactNumber(n: number): string {
  if (n < 10000) return String(n);
  const w = n / 10000;
  return `${w >= 100 ? Math.round(w) : w.toFixed(1).replace(/\.0$/, '')} 万`;
}

const STAT_LABEL: [keyof NonNullable<Material['stats']>, string][] = [
  ['views', '播放'],
  ['likes', '点赞'],
  ['comments', '评论'],
  ['collects', '收藏'],
  ['shares', '转发'],
];

export function statItems(stats: Material['stats']): { label: string; value: string }[] {
  if (!stats) return [];
  return STAT_LABEL.filter(([k]) => typeof stats[k] === 'number').map(([k, label]) => ({ label, value: compactNumber(stats[k]!) }));
}

/** 详情页的事实表（不含归属、用在了、原链接，这几项要能点，组件里单独画）。 */
export function detailFacts(m: Material): [string, string][] {
  const out: [string, string][] = [];
  const src = sourceOf(m);
  out.push(['来源', src === '网页' ? siteOf(m) || '网页' : src === '上传' ? '上传的文件' : src]);
  if (m.uploader) out.push(['作者', m.uploader]);
  if (m.publishedAt) out.push(['发布', dateLabel(m.publishedAt) || m.publishedAt]);
  const len = lengthLabel(m);
  if (len) out.push([m.origin === 'article' || (!m.duration && m.chars) ? '字数' : '时长', len]);
  if (m.meta?.width && m.meta?.height) out.push(['画面', `${m.meta.width}×${m.meta.height}`]);
  if (m.createdAt) out.push([m.origin === 'upload' ? '上传' : '导入', dateLabel(m.createdAt) || m.createdAt]);
  return out;
}

/* ---------- 粘贴的链接 ---------- */

export type PastedLink = { kind: 'video'; platform: LinkPlatform; url: string } | { kind: 'article'; site: string; url: string } | { kind: 'unsupported'; platform: string; url: string };

const LOCAL_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])/;

/**
 * 一段文字（可能是整段分享文案）里的第一个链接：平台视频、网页文章，或者不能导入的（视频号）。
 * 本机地址和本站地址不算。
 */
export function detectLink(text: string, selfHost?: string): PastedLink | null {
  const video = detectVideoLink(text);
  if (video) return { kind: 'video', platform: video.platform, url: video.url };
  const m = /https?:\/\/[^\s，。、；！？“”"'<>）)]+/i.exec(text);
  if (!m) return null;
  const url = m[0].replace(/[.,;:!?]+$/, '');
  const host = hostOf(url);
  if (!host || LOCAL_HOST.test(host) || (selfHost && host === selfHost.replace(/^www\./, ''))) return null;
  if (host === 'channels.weixin.qq.com' || host.endsWith('.channels.weixin.qq.com')) return { kind: 'unsupported', platform: '视频号', url };
  return { kind: 'article', site: host === 'mp.weixin.qq.com' ? '公众号' : host, url };
}

/** 对话框里粘贴链接后的提示：一句话和几个动作（加入知识库直接 POST；拆成模板加动作标签；视频号只能上传）。 */
export function linkHint(link: PastedLink): { text: string; actions: ('add' | 'teardown' | 'upload')[] } {
  if (link.kind === 'video') return { text: `这是${link.platform}的视频链接。`, actions: ['add', 'teardown'] };
  if (link.kind === 'article') return { text: link.site === '公众号' ? '这是一篇公众号文章。' : `这是一个网页（${link.site}）。`, actions: ['add'] };
  return { text: `${link.platform}的视频不能直接导入，保存到手机后上传。`, actions: ['upload'] };
}

/** 加进知识库以后输入框里还剩什么：只贴了链接（或整段分享文案）就清空，客户另外写了话就留着。 */
export function draftAfterImport(draft: string, pasted: string): string {
  return draft.trim() === pasted.trim() ? '' : draft;
}

/** 导入请求返回后的一句话。 */
export function importResultText(r: { status: string; existing: boolean }): string {
  if (r.existing || r.status === 'done') return '知识库里已经有这条';
  if (r.status === 'needs_upload') return '这条导不进来，需要你上传';
  return '已加入知识库，后台正在导入';
}

/** 算不算这条视频的参考资料：链接导入的归到它或用在它上；上传的只算用在它上的（归到它的上传是口播素材）。 */
export function isReference(m: Pick<Material, 'origin' | 'scope' | 'usedBy'>, contentId: string): boolean {
  if (m.usedBy?.includes(contentId)) return true;
  return (m.origin === 'link' || m.origin === 'article') && m.scope === contentId;
}

/** 导不进来的条目能不能补传挂回这一条（replaces）：只有视频链接条目接受视频文件；文章失败的照旧单独上传。 */
export function canReplace(m: Pick<Material, 'origin' | 'status'>): boolean {
  return m.status === 'needs_upload' && m.origin === 'link';
}
