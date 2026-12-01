// 路由（docs/mvp.md“网页工作台的组织”）：对话是主体，右侧参考面板放在查询参数里。
//   /                          新对话（不归属视频）
//   /chat/<会话>               某个对话（mvp 写的是 /c/<会话>，但 /c/ 已被 server 的访问链接占用，见 README）
//   /videos/<CNT>              这条视频最近的对话（没有就开一个绑这条视频的新对话），缺省展开“这条视频”面板
//   /videos/<CNT>?new=1        这条视频的新对话
// 查询参数：panel=video|board|knowledge|styles|decisions|account|doc|decision|kb|none；
//           doc 带 path=<工作区路径>，decision 带 id=<DEC>，kb（知识库条目详情）带 id=<编号>；video 面板可带 tab=<分页>。
// 模式按视频算（lib/viewmode.ts），不进地址；旧地址里的 mode= 不认，外壳会把它从地址栏去掉。
import type { VideoMode } from '../api/types.ts';

export const VIDEO_TABS = ['选题', '脚本', '录制', '剪辑', '成片', '决策', '文件'] as const;
export type VideoTab = (typeof VIDEO_TABS)[number];

export const PANEL_IDS = ['video', 'board', 'knowledge', 'styles', 'decisions', 'account'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export type Panel =
  /** video 面板可以带 cid 看别的视频（点对话里的视频引用），不带就是当前对话的视频 */
  | { id: PanelId; tab?: VideoTab | null; cid?: string }
  /** doc 打开媒体时 at 是起播位置（毫秒） */
  | { id: 'doc'; path: string; at?: number }
  | { id: 'decision'; dec: string }
  | { id: 'kb'; item: string };

export type View =
  | { kind: 'new' }
  | { kind: 'chat'; sessionId: string }
  | { kind: 'video'; contentId: string; fresh: boolean };

export interface Route {
  view: View;
  /** undefined：地址里没写，按对话的模式取缺省；null：明确收起 */
  panel: Panel | null | undefined;
}

type Loc = { pathname: string; search: string; hash: string };

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

const LEGACY_PANEL: Record<string, PanelId> = { knowledge: 'knowledge', styles: 'styles', decisions: 'decisions', account: 'account', videos: 'board' };

function parsePanel(q: URLSearchParams): Panel | null | undefined {
  const p = q.get('panel');
  if (p === null) return undefined;
  if (p === 'none' || p === '') return null;
  if (p === 'doc') {
    const path = q.get('path');
    const at = Number(q.get('at'));
    return path ? { id: 'doc', path, ...(at > 0 ? { at } : {}) } : undefined;
  }
  if (p === 'decision') {
    const dec = q.get('id');
    return dec ? { id: 'decision', dec } : undefined;
  }
  if (p === 'kb') {
    const item = q.get('id');
    return item ? { id: 'kb', item } : { id: 'knowledge' };
  }
  if ((PANEL_IDS as readonly string[]).includes(p)) {
    if (p !== 'video') return { id: p as PanelId };
    const tab = q.get('tab');
    const cid = q.get('cid');
    return { id: 'video', ...(tab && (VIDEO_TABS as readonly string[]).includes(tab) ? { tab: tab as VideoTab } : {}), ...(cid ? { cid } : {}) };
  }
  return undefined;
}

/** App 的首次设置页：不进工作台外壳，也不请求 /api/*（app:// 下没有 runner） */

export function parseRoute(loc: Loc): Route {
  const q = new URLSearchParams(loc.search);
  const hash = new URLSearchParams(loc.hash.replace(/^#/, ''));
  let panel = parsePanel(q);
  const parts = loc.pathname.replace(/\/+$/, '').split('/').slice(1).map((s) => decode(s) ?? '');
  const [head = '', id = '', ...rest] = parts;
  let view: View = { kind: 'new' };
  if (!rest.length) {
    if ((head === 'chat' || head === 'sessions') && id) view = { kind: 'chat', sessionId: id };
    else if (head === 'videos' && id) {
      view = { kind: 'video', contentId: id, fresh: q.get('new') === '1' };
      // 旧地址 /videos/<CNT>?tab=脚本：展开这条视频面板的那一页
      const tab = q.get('tab');
      if (panel === undefined && tab && (VIDEO_TABS as readonly string[]).includes(tab)) panel = { id: 'video', tab: tab as VideoTab };
    } else if (!id && head in LEGACY_PANEL && panel === undefined) panel = { id: LEGACY_PANEL[head] };
  }
  // 旧链接：#session=<id>
  const legacy = hash.get('session') || q.get('session');
  if (view.kind === 'new' && legacy) view = { kind: 'chat', sessionId: legacy };
  return { view, panel };
}

export function pathFor(view: View): string {
  if (view.kind === 'chat') return `/chat/${encodeURIComponent(view.sessionId)}`;
  if (view.kind === 'video') return `/videos/${encodeURIComponent(view.contentId)}`;
  return '/';
}

export function hrefFor(view: View, panel: Panel | null | undefined): string {
  const q = new URLSearchParams();
  if (view.kind === 'video' && view.fresh) q.set('new', '1');
  if (panel === null) q.set('panel', 'none');
  else if (panel) {
    q.set('panel', panel.id);
    if (panel.id === 'doc') {
      q.set('path', panel.path);
      if (panel.at) q.set('at', String(panel.at));
    } else if (panel.id === 'decision') q.set('id', panel.dec);
    else if (panel.id === 'kb') q.set('id', panel.item);
    else if (panel.id === 'video') {
      if (panel.tab) q.set('tab', panel.tab);
      if (panel.cid) q.set('cid', panel.cid);
    }
  }
  const qs = q.toString();
  return pathFor(view) + (qs ? `?${qs}` : '');
}

/**
 * 面板实际是否打开：地址里写了就照写的；没写时，桌面上专家模式的视频的对话缺省打开“这条视频”，快速模式（和没绑视频的对话）缺省收起。
 * 窄屏上面板会盖住对话，没写就一律收起。/videos/<CNT> 在桌面上缺省展开“这条视频”（defaultVideo）。
 * mode 是这个对话的显示模式（ui.viewMode）。
 */
export function effectivePanel(
  panel: Panel | null | undefined,
  mode: VideoMode,
  contentId: string | null,
  opts: { side?: boolean; defaultVideo?: boolean } = {},
): Panel | null {
  const side = opts.side ?? true;
  let p: Panel | null;
  if (panel !== undefined) p = panel;
  else if (side && contentId && (mode === 'expert' || opts.defaultVideo)) p = { id: 'video' };
  else p = null;
  if (p?.id === 'video' && !contentId && !p.cid) return null;
  return p;
}

export function samePanel(a: Panel | null, b: Panel | null): boolean {
  if (!a || !b) return a === b;
  if (a.id !== b.id) return false;
  if (a.id === 'doc' && b.id === 'doc') return a.path === b.path && (a.at || 0) === (b.at || 0);
  if (a.id === 'video' && b.id === 'video') return (a.cid || '') === (b.cid || '');
  if (a.id === 'decision' && b.id === 'decision') return a.dec === b.dec;
  if (a.id === 'kb' && b.id === 'kb') return a.item === b.item;
  return true;
}

const NAV_EVENT = 'vc:navigate';

export function navigate(href: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) history.replaceState(null, '', href);
  else history.pushState(null, '', href);
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function onNavigate(fn: () => void): () => void {
  window.addEventListener('popstate', fn);
  window.addEventListener(NAV_EVENT, fn);
  return () => {
    window.removeEventListener('popstate', fn);
    window.removeEventListener(NAV_EVENT, fn);
  };
}
