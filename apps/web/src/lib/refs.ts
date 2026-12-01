// 一键加入对话（docs/mvp.md“网页工作台的组织”）：右侧面板里的东西变成输入框里的引用标签，发消息时随 `refs` 发出。
// 纯函数：构造、去重、标签文字、从事件里规整、点标签打开哪个面板。
import type { ContentItem, DecisionAnswer, DecisionRecord, IpRecord, Material, SendBody, StudioSelection, StyleRecord } from '../api/types.ts';
import { basename } from './paths.ts';
import type { Panel } from './route.ts';

export type Ref =
  | { type: 'knowledge'; id: string; label: string }
  | { type: 'content'; id: string; label: string }
  | { type: 'file'; path: string; label: string }
  | { type: 'media'; path: string; label: string; atMs?: number }
  | { type: 'decision'; id: string; label: string }
  | { type: 'style'; id: string; label: string }
  | { type: 'ip'; id: string; label: string }
  | { type: 'quote'; path: string; label: string; text: string }
  /** 视频工作台（Studio）里点选的画面：哪条视频、第几帧、哪个元件（label 是“<元件名> 说明”，source 是“文件:行”，path 是同帧截图） */
  | { type: 'frame'; id: string; frame: number; label: string; source?: string; composition?: string; path?: string };

export type RefType = Ref['type'];

/** 引用片段最多带多少字（太长的选区截断，标签上只显示前几十个字）。 */
export const QUOTE_MAX = 2000;

/** 同一样东西的键：媒体不管播放位置（再加一次就更新位置），引用片段按原文区分。 */
export function refKey(r: Ref): string {
  switch (r.type) {
    case 'file':
    case 'media':
      return `${r.type}:${r.path}`;
    case 'quote':
      return `quote:${r.path}:${r.text}`;
    case 'frame':
      return `frame:${r.id}:${r.frame}:${r.source || r.label}`;
    default:
      return `${r.type}:${r.id}`;
  }
}

/**
 * 加一个引用：已经有了就不重复加（媒体更新播放位置），返回新列表和是否真的加了。
 * 画面引用一条视频只留一个：Studio 里同时只有一个选中，新选的替换掉输入框里这条视频原来的那个。
 */
export function addRef(list: Ref[], ref: Ref): { list: Ref[]; added: boolean } {
  if (ref.type === 'frame') {
    const key = refKey(ref);
    if (list.some((r) => refKey(r) === key)) return { list, added: false };
    const i = list.findIndex((r) => r.type === 'frame' && r.id === ref.id);
    if (i < 0) return { list: [...list, ref], added: true };
    const next = [...list];
    next[i] = ref;
    return { list: next, added: true };
  }
  const key = refKey(ref);
  const i = list.findIndex((r) => refKey(r) === key);
  if (i < 0) return { list: [...list, ref], added: true };
  const old = list[i];
  if (old.type === 'media' && ref.type === 'media' && old.atMs !== ref.atMs) {
    const next = [...list];
    next[i] = ref;
    return { list: next, added: false };
  }
  return { list, added: false };
}

export function removeRef(list: Ref[], key: string): Ref[] {
  return list.filter((r) => refKey(r) !== key);
}

export const hasRef = (list: Ref[], ref: Ref) => list.some((r) => refKey(r) === refKey(ref));

const KIND: Record<RefType, string> = { knowledge: '资料', content: '视频', file: '文件', media: '画面', decision: '决策', style: '风格', ip: 'IP', quote: '引用', frame: '画面' };

/** 画面引用的名字：runner 给的 label 前面是元件名（“<CardTitle> 字卡标题”），标签上只写后面的说明。 */
export function frameLabel(label: string): string {
  const rest = label.replace(/^\s*<[^>]*>\s*/, '').trim();
  return rest || label.replace(/[<>]/g, '').trim() || '画面';
}

/** 时间位置：12000 → 00:12。 */
export function atText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 片段只显示前几十个字。 */
export function clip(text: string, n = 24): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** 标签上的字：类别 + 名字（媒体带位置，片段带前几十个字和来源）。 */
export function refChip(r: Ref): { kind: string; text: string; title: string } {
  if (r.type === 'frame') return { kind: KIND.frame, text: `第 ${r.frame} 帧 · ${frameLabel(r.label)}`, title: [r.label, r.source].filter(Boolean).join(' · ') };
  if (r.type === 'quote') return { kind: KIND.quote, text: `“${clip(r.text)}”`, title: `${r.label}：${r.text}` };
  if (r.type === 'media') {
    const at = typeof r.atMs === 'number' && r.atMs > 0 ? ` @${atText(r.atMs)}` : '';
    return { kind: /\.(jpe?g|png|webp|gif|avif)$/i.test(r.path) ? '图片' : '画面', text: `${r.label}${at}`, title: r.path };
  }
  if (r.type === 'file') return { kind: KIND.file, text: r.label, title: r.path };
  if (r.type === 'content') return { kind: KIND.content, text: r.label && r.label !== r.id ? `${r.id} ${r.label}` : r.id, title: r.id };
  return { kind: KIND[r.type], text: r.label || r.id, title: r.id };
}

/* ---------- 构造 ---------- */

export const refOf = {
  knowledge: (m: Pick<Material, 'id' | 'name' | 'title'>): Ref => ({ type: 'knowledge', id: m.id, label: m.title || m.name }),
  content: (c: Pick<ContentItem, 'id' | 'title'>): Ref => ({ type: 'content', id: c.id, label: c.title || c.id }),
  file: (path: string, label?: string | null): Ref => ({ type: 'file', path, label: label || basename(path) }),
  media: (path: string, label?: string | null, atMs?: number | null): Ref => ({
    type: 'media',
    path,
    label: label || basename(path),
    ...(typeof atMs === 'number' && atMs > 0 ? { atMs: Math.round(atMs) } : {}),
  }),
  decision: (d: Pick<DecisionRecord, 'id' | 'title'>): Ref => ({ type: 'decision', id: d.id, label: d.title || d.id }),
  style: (s: Pick<StyleRecord, 'id' | 'name'>): Ref => ({ type: 'style', id: s.id, label: s.name || s.id }),
  ip: (ip: Pick<IpRecord, 'id' | 'name'>): Ref => ({ type: 'ip', id: ip.id, label: ip.name || ip.id }),
  quote: (path: string, label: string, text: string): Ref => ({ type: 'quote', path, label, text: text.trim().slice(0, QUOTE_MAX) }),
  /** Studio 里的选中 → 画面引用（docs/mvp.md“点选画面变成引用”） */
  frame: (cid: string, s: Pick<StudioSelection, 'frame' | 'label' | 'source' | 'composition' | 'image'>): Ref => ({
    type: 'frame',
    id: cid,
    frame: s.frame,
    label: s.label,
    ...(s.source ? { source: s.source } : {}),
    ...(s.composition ? { composition: s.composition } : {}),
    ...(s.image ? { path: s.image } : {}),
  }),
};

/* ---------- 从事件里规整 ---------- */

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** `user` 事件里的 refs：字段不全的丢掉。 */
export function normalizeRefs(raw: unknown): Ref[] {
  if (!Array.isArray(raw)) return [];
  const out: Ref[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const type = r.type;
    const id = str(r.id);
    const path = str(r.path);
    const label = str(r.label) || id || (path ? basename(path) : '') || '';
    if ((type === 'knowledge' || type === 'content' || type === 'decision' || type === 'style' || type === 'ip') && id) out.push({ type, id, label });
    else if (type === 'file' && path) out.push({ type, path, label });
    else if (type === 'media' && path) out.push({ type, path, label, ...(typeof r.atMs === 'number' ? { atMs: r.atMs } : {}) });
    else if (type === 'quote' && path && typeof r.text === 'string') out.push({ type, path, label, text: r.text });
    else if (type === 'frame' && id && typeof r.frame === 'number')
      out.push({
        type,
        id,
        frame: r.frame,
        label: str(r.label) || '画面',
        ...(str(r.source) ? { source: str(r.source)! } : {}),
        ...(str(r.composition) ? { composition: str(r.composition)! } : {}),
        ...(path ? { path } : {}),
      });
  }
  return out;
}

/* ---------- 点标签打开哪里 ---------- */

/** 点一个引用标签：在右侧面板里打开它（视频打开那条视频的面板，IP 打开定位说明）。 */
export function refPanel(r: Ref, ctx: { ips?: IpRecord[] } = {}): Panel {
  switch (r.type) {
    case 'knowledge':
      return { id: 'kb', item: r.id };
    case 'content':
      return { id: 'video', cid: r.id };
    case 'file':
    case 'quote':
      return { id: 'doc', path: r.path };
    case 'media':
      return { id: 'doc', path: r.path, ...(r.atMs ? { at: r.atMs } : {}) };
    case 'decision':
      return { id: 'decision', dec: r.id };
    case 'style':
      return { id: 'styles' };
    case 'ip': {
      const doc = ctx.ips?.find((i) => i.id === r.id)?.doc;
      return doc ? { id: 'doc', path: doc } : { id: 'account' };
    }
    case 'frame':
      // 对话里点画面引用会打开视频工作台并跳到这一帧（Conversation 里处理）；这里是没有工作台时的去处：有截图看截图，没有看这条视频
      return r.path ? { id: 'doc', path: r.path } : { id: 'video', cid: r.id };
  }
}

/* ---------- 发消息的请求体 ---------- */

/** 发消息的请求体（不带模式，runner 按对话绑定的视频算）：有引用就带 refs、有动作标签就带 intent（只有标签没写字也能发），绑了视频带 contentId，点卡片带 decision。 */
export function sendBody(o: {
  text: string;
  attachments: string[];
  decision?: DecisionAnswer;
  contentId?: string | null;
  refs?: Ref[];
  intent?: { type: string } | null;
}): SendBody {
  return {
    text: o.text.trim(),
    attachments: o.attachments,
    ...(o.decision ? { decision: o.decision } : {}),
    ...(o.contentId ? { contentId: o.contentId } : {}),
    ...(o.refs?.length ? { refs: o.refs } : {}),
    // 动作只发类型：动作名和内置提示词都由 runner 按自己的表定（docs/mvp.md“内置提示词不对外”）
    ...(o.intent ? { intent: { type: o.intent.type } } : {}),
  };
}
