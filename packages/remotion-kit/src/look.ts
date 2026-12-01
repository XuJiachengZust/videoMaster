// 把风格对象落成 CSS：颜色引用、描边阴影、入场退场动画、抖动。各图层都用这里的函数，不自己写死样式。
import type React from 'react';
import {interpolate, random, spring} from 'remotion';
import {luminance, parseHex, toHex} from './lib/color.ts';
import {fontFamilyOf} from './font-catalog.ts';
import {clampFrames} from './layout.ts';
import type {Animation, ColorRef, StyleSpec} from './style.ts';

export type Palette = {
  // 色块用的强调色（品牌色优先）
  accent: string;
  // 文字用的强调色：品牌色太深或太浅、当字色看不清时退回风格自己的强调色
  accentText: string;
  accent2: string;
};

export const makePalette = (style: StyleSpec, brandColor?: string): Palette => {
  const accent = toHex(parseHex(brandColor ?? style.colors.accent));
  const level = luminance(accent);
  const accentText = brandColor && (level < 0.12 || level > 0.85) ? toHex(parseHex(style.colors.accent)) : accent;
  return {accent, accentText, accent2: toHex(parseHex(style.colors.accent2))};
};

// 颜色引用落成十六进制；transparent 返回 null。auto 按 on（底色）取黑或白，没有底色按白
export const solid = (ref: ColorRef, palette: Palette, opts: {on?: string | null; text?: boolean} = {}): string | null => {
  if (ref === 'transparent') return null;
  if (ref === 'accent') return opts.text ? palette.accentText : palette.accent;
  if (ref === 'accent2') return palette.accent2;
  if (ref === 'auto') return opts.on && luminance(opts.on) > 0.18 ? '#111111' : '#FFFFFF';
  return toHex(parseHex(ref));
};

export const paint = (ref: ColorRef, palette: Palette, opts: {on?: string | null; text?: boolean; opacity?: number} = {}) => {
  const hex = solid(ref, palette, opts);
  if (!hex) return 'transparent';
  if (opts.opacity === undefined || opts.opacity >= 1) return hex;
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${opts.opacity})`;
};

// 字体：风格 fonts 里的字体库编号落成 CSS font-family（字体文件由组合根上的 useKitFonts 加载，见 fonts.ts）
export const fontOf = (style: StyleSpec, role: 'title' | 'body' | 'label') => fontFamilyOf(style.fonts[role]);

// 这个风格实际用到的字体库编号（给 useKitFonts）；quote 是原文摘录卡的正文字体
export const styleFontIds = (style: StyleSpec, opts: {quote?: boolean} = {}): string[] => [
  style.fonts.title,
  style.fonts.body,
  style.fonts.label,
  ...(opts.quote ? [style.quote.font] : []),
];

type TextLook = {
  stroke: {color: ColorRef; width: number};
  outline: {color: ColorRef; width: number};
  shadow: 'none' | 'soft' | 'hard' | 'glow';
};

// 文字阴影，用 em 跟着字号走
export const textShadow = (shadow: TextLook['shadow'], palette: Palette): string => {
  if (shadow === 'soft') return '0 0.06em 0.3em rgba(0, 0, 0, 0.62), 0 0 0.06em rgba(0, 0, 0, 0.45)';
  if (shadow === 'hard') return '0.03em 0.07em 0 rgba(0, 0, 0, 0.85)';
  if (shadow === 'glow') return `0 0 0.22em ${palette.accent}, 0 0 0.06em ${palette.accent}`;
  return 'none';
};

export const boxShadow = (shadow: TextLook['shadow'], palette: Palette): string => {
  if (shadow === 'soft') return '0 22px 56px rgba(0, 0, 0, 0.42)';
  if (shadow === 'hard') return '10px 14px 0 rgba(0, 0, 0, 0.85)';
  if (shadow === 'glow') return `0 0 48px ${palette.accent}`;
  return 'none';
};

// 描边按“最大字号下的像素”给，换成 em，字号自动缩小时一起缩
export const strokeCss = (look: TextLook, palette: Palette, refFontSize: number) => {
  const em = (px: number) => `${(px / refFontSize).toFixed(4)}em`;
  const front: React.CSSProperties = {paintOrder: 'stroke fill'};
  if (look.stroke.width > 0) {
    front.WebkitTextStroke = `${em(look.stroke.width)} ${paint(look.stroke.color, palette)}`;
  }
  let back: React.CSSProperties | null = null;
  if (look.outline.width > 0) {
    const outline = paint(look.outline.color, palette);
    back = {
      paintOrder: 'stroke fill',
      WebkitTextStroke: `${em(look.stroke.width + look.outline.width * 2)} ${outline}`,
      color: outline,
      textShadow: textShadow(look.shadow, palette),
    };
    front.textShadow = 'none';
  } else {
    front.textShadow = textShadow(look.shadow, palette);
  }
  return {front, back};
};

// 描边和外描边伸出字形外面多少像素（排字时从可用宽度里扣掉）
export const strokeExtent = (look: TextLook) => look.stroke.width / 2 + look.outline.width;

const ease = (t: number) => 1 - (1 - t) ** 3;

// 入场和退场：frame 是元素自己的帧号，total 是元素总帧数（给了才做退场淡出）
export const animate = (
  anim: Animation,
  motion: StyleSpec['motion'],
  frame: number,
  fps: number,
  total?: number,
): React.CSSProperties => {
  const k = motion.intensity;
  const frames = Math.max(1, Math.round((anim.durationMs / 1000) * fps));
  const linear = interpolate(frame, [0, frames], [0, 1], clampFrames);
  const p = ease(linear);
  const springy = spring({
    frame,
    fps,
    durationInFrames: frames,
    config: {damping: interpolate(anim.bounce, [0, 1], [200, 8]), stiffness: 170, mass: 0.9},
  });
  const style: React.CSSProperties = {};
  let opacity = 1;
  switch (anim.type) {
    case 'fade':
      opacity = p;
      break;
    case 'rise':
      opacity = p;
      style.translate = `0px ${((1 - springy) * 44 * k).toFixed(2)}px`;
      break;
    case 'slide':
      opacity = p;
      style.translate = `${(-(1 - springy) * 80 * k).toFixed(2)}px 0px`;
      break;
    case 'pop':
      opacity = interpolate(frame, [0, Math.max(1, frames * 0.4)], [0, 1], clampFrames);
      style.scale = String(interpolate(springy, [0, 1], [Math.max(0.3, 1 - 0.25 * k), 1]));
      break;
    case 'bounce':
      opacity = interpolate(frame, [0, Math.max(1, frames * 0.25)], [0, 1], clampFrames);
      style.scale = String(interpolate(springy, [0, 1], [Math.max(0.15, 1 - 0.6 * k), 1]));
      break;
    case 'wipe': {
      const x = -10 + linear * 125;
      style.clipPath = `polygon(-10% -60%, ${x}% -60%, ${x}% 160%, -10% 160%)`;
      break;
    }
    case 'none':
      break;
  }
  if (total !== undefined && anim.exitMs > 0) {
    const exitFrames = Math.max(1, Math.round((anim.exitMs / 1000) * fps));
    opacity *= interpolate(frame, [total - exitFrames, total], [1, 0], clampFrames);
  }
  style.opacity = opacity;
  return style;
};

// 抖动：出现后半秒内左右晃、轻微转动，越来越小
export const shake = (amount: number, frame: number, fps: number): React.CSSProperties => {
  if (amount <= 0) return {};
  const decay = interpolate(frame, [0, fps * 0.5], [1, 0], clampFrames);
  if (decay <= 0) return {};
  const step = Math.floor(frame / 2);
  const dx = (random(`shake-x-${step}`) - 0.5) * 22 * amount * decay;
  const dy = (random(`shake-y-${step}`) - 0.5) * 14 * amount * decay;
  const rot = (random(`shake-r-${step}`) - 0.5) * 6 * amount * decay;
  return {translate: `${dx.toFixed(2)}px ${dy.toFixed(2)}px`, rotate: `${rot.toFixed(2)}deg`};
};
