// 视频工作台（docs/mvp.md“视频工作台”）：专家模式的视频，大块区域嵌 runner 起的 Remotion Studio，对话收窄在左边照常用。
// 纯函数：选中变成画面引用、版本的写法、对话栏宽度。测试在 test/expert.test.ts。
import type { ContentItem, StudioState, StudioVersion } from '../api/types.ts';
import type { Layout } from './layout.ts';
import { refOf, type Ref } from './refs.ts';

/** 工作台开着时多久查一次 Studio 的选中（mvp：每秒一次）。 */
export const STUDIO_POLL_MS = 1000;

/**
 * 这次查到的选中要不要加进输入框：seq 和上次看到的不一样才算新选的。
 * 刚打开工作台的第一次（seen 为 undefined）只记下 seq，不加——那是以前选的。
 */
export function nextSelection(seen: number | null | undefined, state: StudioState, cid: string): { seen: number | null; ref: Ref | null } {
  const sel = state.selection;
  const seq = sel ? sel.seq : null;
  if (seen === undefined) return { seen: seq, ref: null };
  if (!sel || seq === seen) return { seen: seq ?? seen, ref: null };
  return { seen: seq, ref: refOf.frame(cid, sel) };
}

/** 这条视频能不能开工作台：专家模式，而且窗口够宽（手机上不给）。 */
export function canOpenBench(c: Pick<ContentItem, 'mode'> | null | undefined, layout: Layout): boolean {
  return !!c && c.mode === 'expert' && layout !== 'mobile';
}

/** 版本号的写法：3 → v003，已经带 v 的照旧。 */
export function versionName(v: string): string {
  return /^\d+$/.test(v) ? `v${v.padStart(3, '0')}` : v;
}

/** 版本列表一行的说明：改了几个文件。 */
export function versionFiles(v: StudioVersion): string {
  const n = v.files.length || v.fileCount;
  return n ? `改了 ${n} 个文件` : '';
}

/** 版本按新到旧排（runner 给的顺序不一定）。 */
export function sortVersions(list: StudioVersion[]): StudioVersion[] {
  const n = (v: string) => Number(v.replace(/\D/g, '')) || 0;
  return [...list].sort((a, b) => (b.at || '').localeCompare(a.at || '') || n(b.version) - n(a.version));
}

/** 对话栏宽度：缺省约占三分之一，至少 360、最多 560，并且给 Studio 留至少 560。 */
export const CHAT_MIN = 360;
export const CHAT_MAX = 560;
export const STUDIO_MIN = 560;

export function benchChatWidth(wanted: number | null | undefined, viewport: number): number {
  const fallback = Math.round(viewport * 0.32);
  const w = typeof wanted === 'number' && Number.isFinite(wanted) ? wanted : fallback;
  const max = Math.min(CHAT_MAX, Math.max(CHAT_MIN, viewport - STUDIO_MIN));
  return Math.round(Math.min(max, Math.max(CHAT_MIN, w)));
}
