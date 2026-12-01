// 版式和资料区（纯函数，组件和 node --test 共用）：
// - 某一时刻真人画面在哪（全屏、头像、下半屏框），切换时在两种版式之间平滑变过去；
// - 资料（字卡、画中画、关系图）能占画面的哪一段：避开顶部标题条、字幕、头像或下半屏框、进度标签、顶部大字。
import {splitBalanced, textUnits} from './lib/text.ts';
import {LAYOUT, TEXT_WIDTH, captionsTop} from './layout.ts';
import {strokeExtent} from './look.ts';
import type {LayoutMode} from './schema.ts';
import type {StyleSpec} from './style.ts';

export type Rect = {left: number; top: number; width: number; height: number};
export type Area = {top: number; bottom: number};
export type Timed = {startMs: number; endMs: number};
export type LayoutSpan = Timed & {mode: Exclude<LayoutMode, 'full'>};
export type HeadlineSpan = Timed & {lines: string[]};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

export const isWide = (width: number, height: number) => width / height > 0.75;

export const modeAt = (layouts: readonly LayoutSpan[], ms: number): LayoutMode =>
  layouts.find((l) => l.startMs <= ms && ms < l.endMs)?.mode ?? 'full';

// ---------- 真人画面 ----------

export type Frame = {
  rect: Rect;
  radius: number;
  // 取景：在 cover 铺满的基础上再放大多少、对准画面里哪一点（0–1）
  zoom: number;
  focusX: number;
  focusY: number;
  // 背景露出的程度：0 全屏（看不到背景），1 版式里
  stage: number;
  borderWidth: number;
  // 边框、阴影用哪种版式的设置（全屏时没有）
  look: Exclude<LayoutMode, 'full'> | null;
};

// 全屏：竖屏铺满；横屏或方形按宽度放在中间（上下是模糊铺底）
export const fullRect = (videoWidth: number, videoHeight: number): Rect => {
  if (!isWide(videoWidth, videoHeight)) return {left: 0, top: 0, width: LAYOUT.width, height: LAYOUT.height};
  const height = Math.round((LAYOUT.width * videoHeight) / videoWidth);
  return {left: 0, top: Math.round((LAYOUT.height - height) / 2), width: LAYOUT.width, height};
};

export const modeFrame = (style: StyleSpec, mode: LayoutMode, video: {width: number; height: number}): Frame => {
  const st = style.stage;
  if (mode === 'avatar') {
    const a = st.avatar;
    return {
      rect: {left: a.x - a.size / 2, top: a.y - a.size / 2, width: a.size, height: a.size},
      radius: a.shape === 'circle' ? a.size / 2 : a.size * 0.22,
      zoom: a.zoom,
      focusX: st.focusX,
      focusY: st.focusY,
      stage: 1,
      borderWidth: a.border.width,
      look: 'avatar',
    };
  }
  if (mode === 'split') {
    const sp = st.split;
    return {
      rect: {left: sp.side, top: sp.top, width: LAYOUT.width - sp.side * 2, height: sp.bottom - sp.top},
      radius: sp.radius,
      zoom: sp.zoom,
      focusX: st.focusX,
      focusY: st.focusY,
      stage: 1,
      borderWidth: sp.border.width,
      look: 'split',
    };
  }
  return {rect: fullRect(video.width, video.height), radius: 0, zoom: 1, focusX: 0.5, focusY: 0.5, stage: 0, borderWidth: 0, look: null};
};

const mixFrames = (a: Frame, b: Frame, t: number): Frame => ({
  rect: {
    left: lerp(a.rect.left, b.rect.left, t),
    top: lerp(a.rect.top, b.rect.top, t),
    width: lerp(a.rect.width, b.rect.width, t),
    height: lerp(a.rect.height, b.rect.height, t),
  },
  // 圆角按短边的比例变，免得半路变成椭圆角
  radius: lerp(a.radius, b.radius, t),
  zoom: lerp(a.zoom, b.zoom, t),
  focusX: lerp(a.focusX, b.focusX, t),
  focusY: lerp(a.focusY, b.focusY, t),
  stage: lerp(a.stage, b.stage, t),
  borderWidth: lerp(a.borderWidth, b.borderWidth, t),
  look: t < 0.5 ? (a.look ?? b.look) : (b.look ?? a.look),
});

// 版式切换点：[时间, 切到的版式]，连着的两段（前一段结束就是后一段开始）中间不回全屏
export const layoutChanges = (layouts: readonly LayoutSpan[]): {atMs: number; from: LayoutMode; to: LayoutMode}[] => {
  const sorted = [...layouts].sort((a, b) => a.startMs - b.startMs);
  const changes: {atMs: number; from: LayoutMode; to: LayoutMode}[] = [];
  let current: LayoutMode = 'full';
  sorted.forEach((l, i) => {
    if (l.mode !== current) changes.push({atMs: l.startMs, from: current, to: l.mode});
    current = l.mode;
    const next = sorted[i + 1];
    if (!next || next.startMs > l.endMs) {
      changes.push({atMs: l.endMs, from: current, to: 'full'});
      current = 'full';
    }
  });
  return changes;
};

// 某一时刻真人画面的位置和取景：切换从切换点开始，用 stage.transitionMs 变过去
export const frameAt = (
  style: StyleSpec,
  layouts: readonly LayoutSpan[],
  video: {width: number; height: number},
  ms: number,
): Frame => {
  const changes = layoutChanges(layouts);
  let last: (typeof changes)[number] | undefined;
  for (const change of changes) if (change.atMs <= ms) last = change;
  if (!last) return modeFrame(style, 'full', video);
  const duration = style.stage.transitionMs;
  const t = duration <= 0 ? 1 : clamp((ms - last.atMs) / duration, 0, 1);
  if (t >= 1) return modeFrame(style, last.to, video);
  return mixFrames(modeFrame(style, last.from, video), modeFrame(style, last.to, video), ease(t));
};

// 视频按 cover 铺进 rect，再放大 zoom 倍，让 (focusX, focusY) 尽量落在 rect 中间，但不露出空边
export const coverPlacement = (rect: Rect, video: {width: number; height: number}, zoom: number, focusX: number, focusY: number) => {
  const scale = Math.max(rect.width / video.width, rect.height / video.height) * zoom;
  const width = video.width * scale;
  const height = video.height * scale;
  return {
    left: clamp(rect.width / 2 - focusX * width, rect.width - width, 0),
    top: clamp(rect.height / 2 - focusY * height, rect.height - height, 0),
    width,
    height,
  };
};

// ---------- 资料区 ----------

export const progressHeight = (style: StyleSpec) => {
  const p = style.progress;
  return Math.round(p.fontSize * 1.3) + Math.round(p.fontSize * 0.36) * 2;
};

// 进度标签这一行的上沿：按 progress.y，但不压到字幕上
export const progressTop = (style: StyleSpec) =>
  Math.max(LAYOUT.safeTop + 16, Math.min(style.progress.y, captionsTop(style) - 20 - progressHeight(style)));

// 顶部大字块：字号按最长一行收到放得下
export const headlineLayout = (style: StyleSpec, lines: readonly string[]) => {
  const h = style.headline;
  const boxed = h.background.type === 'box';
  const pad = boxed ? 36 : 0;
  const perLine = Math.max(1, ...lines.map(textUnits));
  const fontSize = Math.min(h.fontSize, Math.floor((TEXT_WIDTH - pad * 2 - strokeExtent(h) * 2) / perLine));
  const lineHeight = 1.18;
  const height = lines.length * fontSize * lineHeight + pad * 1.2;
  return {fontSize, lineHeight, pad, top: h.y, height, bottom: h.y + height};
};

const GAP = 28;
// 让完位只剩这么点时才不让（宁可资料小一点，也不压到顶部大字、进度标签）
const MIN_AREA = 160;

// 资料能占的上下范围。reserved 为 false 时就是原来的范围（顶部标题条下面到字幕区上面）
export const contentArea = (
  style: StyleSpec,
  opts: {mode: LayoutMode; progress?: boolean; headline?: readonly string[] | null},
): Area & {reserved: boolean} => {
  let top = style.title.bar.y + 110;
  let bottom = captionsTop(style) - 40;
  const base = {top, bottom};
  const reserve = (bandTop: number, bandBottom: number) => {
    if ((bandTop + bandBottom) / 2 < LAYOUT.height / 2) top = Math.max(top, bandBottom + GAP);
    else bottom = Math.min(bottom, bandTop - GAP);
  };
  if (opts.mode === 'avatar') {
    const a = style.stage.avatar;
    reserve(a.y - a.size / 2, a.y + a.size / 2);
  }
  if (opts.mode === 'split') bottom = Math.min(bottom, style.stage.split.top - GAP);
  if (opts.progress) reserve(progressTop(style), progressTop(style) + progressHeight(style));
  if (opts.headline?.length) {
    const h = headlineLayout(style, opts.headline);
    reserve(h.top, h.bottom);
  }
  if (bottom - top < MIN_AREA) top = Math.max(LAYOUT.safeTop + 20, bottom - MIN_AREA);
  return {top, bottom, reserved: top !== base.top || bottom !== base.bottom || opts.mode !== 'full'};
};

const overlaps = (a: Timed, b: Timed) => a.startMs < b.endMs && b.startMs < a.endMs;

// 开头大标题块（含副标题）的下沿，和 layers/Title.tsx 的 IntroTitle 一样算字号和行数
export const introTitleBottom = (style: StyleSpec, title: string, subtitle?: string) => {
  const t = style.title;
  const boxed = t.background.type === 'box' || t.background.type === 'band';
  const pad = boxed ? 40 : 0;
  const lines = splitBalanced(title, textUnits(title) <= 10 ? 1 : 2);
  const perLine = Math.max(1, ...lines.map(textUnits));
  const fontSize = Math.min(t.fontSize, Math.floor((TEXT_WIDTH - pad * 2 - strokeExtent(t) * 2) / perLine));
  const sub = subtitle ? t.subtitle.fontSize * 1.3 + t.subtitle.fontSize * 0.4 + 24 : 0;
  return t.y + lines.length * fontSize * 1.22 + pad * 1.2 + sub;
};

// 新片型（没有真人）里卡片能占的上下范围：顶部标题条下面（开头大标题还在时在大标题下面）到字幕上面（没有字幕到底部遮挡线上面）
export const templateArea = (
  style: StyleSpec,
  opts: {title: string; subtitle?: string | undefined; introMs: number; captions: boolean},
  item: Timed,
): Area => {
  let top = style.title.bar.show ? style.title.bar.y + 110 : LAYOUT.safeTop + 40;
  if (item.startMs < opts.introMs) top = Math.max(top, introTitleBottom(style, opts.title, opts.subtitle) + 40);
  const bottom = opts.captions ? captionsTop(style) - 40 : LAYOUT.safeBottom - 40;
  return {top, bottom: Math.max(bottom, top + MIN_AREA)};
};

export type Scene = {
  style: StyleSpec;
  layouts: readonly LayoutSpan[];
  modeAt: (ms: number) => LayoutMode;
  // 资料在 item 这段时间里能占的范围：版式按出现那一刻，进度标签、顶部大字只要中途出现就让开
  areaFor: (item: Timed) => Area & {reserved: boolean};
};

export const makeScene = (
  style: StyleSpec,
  input: {layouts?: readonly LayoutSpan[]; progress?: Timed | null; headlines?: readonly HeadlineSpan[]} = {},
): Scene => {
  const layouts = input.layouts ?? [];
  const headlines = input.headlines ?? [];
  const progress = input.progress ?? null;
  return {
    style,
    layouts,
    modeAt: (ms) => modeAt(layouts, ms),
    areaFor: (item) => {
      const during = headlines.filter((h) => overlaps(h, item));
      return contentArea(style, {
        mode: modeAt(layouts, item.startMs),
        progress: Boolean(progress && overlaps(progress, item)),
        // 中途有两条顶部大字时按行数多的让
        headline: during.sort((a, b) => b.lines.length - a.lines.length)[0]?.lines ?? null,
      });
    },
  };
};
