// 布局推导：屏幕宽度 → 左栏、参考面板怎么放；左栏按视频分组的对话列表。纯函数，测试在 test/layout.test.ts。
import type { ContentItem, DecisionRecord, SessionMeta } from '../api/types.ts';
import { stageIndex } from './stages.ts';

export type Layout = 'desktop' | 'tablet' | 'mobile';

export function layoutFor(width: number): Layout {
  if (width < 760) return 'mobile';
  if (width < 1180) return 'tablet';
  return 'desktop';
}

/**
 * 各宽度下左栏和面板的摆法：
 * - 桌面：左栏常驻，面板和对话并排；
 * - 平板：左栏变抽屉，面板盖在对话右边；
 * - 手机：左栏是从左滑出的抽屉，面板是全屏页，对话占满屏幕。
 * - 视频工作台开着（桌面、平板）：左边对话、右边 Studio；左栏是抽屉，面板盖在 Studio 上。
 */
export function chrome(layout: Layout, bench = false): { rail: 'docked' | 'drawer'; panel: 'side' | 'overlay' | 'fullscreen' } {
  // 视频工作台开着：Studio 要大块地方，左栏收成抽屉，参考面板盖在 Studio 上（对话不让位）
  if (bench && layout !== 'mobile') return { rail: 'drawer', panel: 'overlay' };
  if (layout === 'desktop') return { rail: 'docked', panel: 'side' };
  if (layout === 'tablet') return { rail: 'drawer', panel: 'overlay' };
  return { rail: 'drawer', panel: 'fullscreen' };
}

const byUpdated = (a: { updatedAt?: string | null; createdAt?: string | null }, b: { updatedAt?: string | null; createdAt?: string | null }) =>
  (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');

export interface RailGroup {
  content: ContentItem;
  sessions: SessionMeta[];
  /** 这条视频有待决定的决策 */
  pending: number;
  running: boolean;
}

/** 对话涉及的视频：runner 给的 videos，旧 runner 只有 content。 */
export function sessionVideos(s: Pick<SessionMeta, 'content' | 'videos'>): string[] {
  if (s.videos?.length) return s.videos;
  return s.content ? [s.content] : [];
}

/** 这个对话在不在这条视频下面（绑定的，或数字员工在对话里动过它）。 */
export function inVideo(s: Pick<SessionMeta, 'content' | 'videos'>, contentId: string): boolean {
  return sessionVideos(s).includes(contentId);
}

/**
 * 左栏：视频是项目，下面是它的对话。进行中的视频在前（最近更新的在上），已交付和取消的收进“已交付”。
 * 一个对话动过几条视频就在这几条下面都列出；哪条视频都不涉及的网页对话和终端会话放“未归属的对话”。
 */
export function railGroups(
  contents: ContentItem[],
  sessions: SessionMeta[],
  decisions: DecisionRecord[],
  isRunning: (id: string) => boolean = () => false,
): { active: RailGroup[]; done: RailGroup[]; loose: SessionMeta[] } {
  const groups = contents.map((content) => {
    const own = sessions.filter((s) => inVideo(s, content.id)).sort(byUpdated);
    return {
      content,
      sessions: own,
      pending: decisions.filter((d) => d.content === content.id && d.status === '待决定').length,
      running: own.some((s) => isRunning(s.id)),
    };
  });
  const latest = (g: RailGroup) => [g.content.updatedAt || '', ...g.sessions.map((s) => s.updatedAt || '')].sort().pop() || '';
  const sort = (a: RailGroup, b: RailGroup) => latest(b).localeCompare(latest(a)) || b.content.id.localeCompare(a.content.id);
  const finished = (g: RailGroup) => g.content.stage === '已交付' || g.content.status === '取消';
  const known = new Set(contents.map((c) => c.id));
  return {
    active: groups.filter((g) => !finished(g)).sort(sort),
    done: groups.filter(finished).sort(sort),
    loose: sessions.filter((s) => !sessionVideos(s).some((id) => known.has(id))).sort(byUpdated),
  };
}

/** 打开某条视频时用哪个对话：它最近的那个；没有就 null（开一个绑这条视频的新对话）。 */
export function latestSession(sessions: SessionMeta[], contentId: string): string | null {
  return sessions.filter((s) => inVideo(s, contentId)).sort(byUpdated)[0]?.id ?? null;
}

/** 最近在做的视频（快捷开头“继续最近的视频”）：没交付、没取消的里面最近更新的。 */
export function recentVideo(contents: ContentItem[]): ContentItem | null {
  return [...contents].filter((c) => c.stage !== '已交付' && c.status !== '取消' && stageIndex(c.stage) >= 0).sort(byUpdated)[0] ?? null;
}
