// 数据卡片的纯函数（组件和 node --test 共用）：数字怎么显示、滚到哪了、卡片各部分多高。
import type {DataCardInput} from '../schema.ts';
import type {StyleSpec} from '../style.ts';
import {textUnits} from './text.ts';

// 小数位：写了 decimals 用它，没写按数字自己的位数（最多 3 位）
export const decimalsOf = (value: number, decimals?: number) => {
  if (decimals !== undefined) return decimals;
  const text = String(value);
  const dot = text.indexOf('.');
  return dot < 0 || /e/i.test(text) ? 0 : Math.min(3, text.length - dot - 1);
};

const formatters = new Map<number, Intl.NumberFormat>();

// 千分位、固定小数位：1234.5 → “1,234.5”
export const formatNumber = (value: number, decimals: number) => {
  let formatter = formatters.get(decimals);
  if (!formatter) {
    formatter = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: decimals, maximumFractionDigits: decimals});
    formatters.set(decimals, formatter);
  }
  return formatter.format(value);
};

const ease = (t: number) => 1 - (1 - t) ** 3;

// 大数字滚到第 elapsedMs 毫秒时显示的数字（不含前后缀）
export const countNumber = (value: NonNullable<DataCardInput['value']>, elapsedMs: number, countMs: number) => {
  const decimals = decimalsOf(value.number, value.decimals);
  const from = value.from ?? 0;
  const t = countMs <= 0 ? 1 : ease(Math.min(1, Math.max(0, elapsedMs / countMs)));
  const shown = t >= 1 ? value.number : from + (value.number - from) * t;
  return formatNumber(shown, decimals);
};

// 连前后缀的完整文字
export const countText = (value: NonNullable<DataCardInput['value']>, elapsedMs: number, countMs: number) =>
  `${value.prefix ?? ''}${countNumber(value, elapsedMs, countMs)}${value.suffix ?? ''}`;

// 前后缀按大数字的这么多倍显示
export const AFFIX_SCALE = 0.5;

// 大数字连前后缀一共占几个“字宽”（数字按 0.58 个字算，前后缀按 AFFIX_SCALE 缩小）
export const valueUnits = (value: NonNullable<DataCardInput['value']>) => {
  const digits = countNumber(value, 1, 0);
  const affix = textUnits(value.prefix ?? '') + textUnits(value.suffix ?? '');
  return digits.length * 0.58 + affix * AFFIX_SCALE * 1.1;
};

export const changeText = (change: NonNullable<DataCardInput['change']>) => {
  const abs = Math.abs(change.value);
  const text = `${formatNumber(abs, decimalsOf(abs))}${change.suffix ?? '%'}`;
  return change.value === 0 ? '持平' : text;
};

export const changeDirection = (change: NonNullable<DataCardInput['change']>): 'up' | 'down' | 'flat' =>
  change.value > 0 ? 'up' : change.value < 0 ? 'down' : 'flat';

export const compareText = (item: {value: number; display?: string | undefined}, unit?: string) =>
  item.display ?? `${formatNumber(item.value, decimalsOf(item.value))}${unit ?? ''}`;

export type DataLayout = {
  width: number;
  pad: number;
  labelSize: number;
  titleSize: number;
  valueSize: number;
  changeSize: number;
  rowSize: number;
  rowHeight: number;
  labelColumn: number;
  noteSize: number;
  sourceSize: number;
  height: number;
  scale: number;
};

// 卡片排版：宽度、内边距按风格 cards；大数字按宽度收；整张卡高过 area 时等比缩小
export const dataCardLayout = (style: StyleSpec, card: DataCardInput, area: {top: number; bottom: number}): DataLayout => {
  const c = style.cards;
  // 数据卡片是画面主角，比口播里的字卡宽一些
  const width = Math.min(960, Math.max(c.width, 900));
  const pad = c.padding;
  const inner = width - pad * 2;
  const labelSize = Math.max(26, Math.round(c.titleFontSize * 0.56));
  const titleSize = Math.min(c.titleFontSize, Math.floor(inner / Math.max(textUnits(card.title ?? ''), 1)));
  const valueSize = card.value ? Math.min(style.data.valueFontSize, Math.floor(inner / Math.max(valueUnits(card.value), 1))) : 0;
  const changeSize = Math.round(c.itemFontSize * 0.95);
  const rowSize = Math.round(c.itemFontSize * 0.95);
  const rowHeight = Math.round(rowSize * 2);
  const longestLabel = Math.max(0, ...(card.compare ?? []).map((item) => textUnits(item.label)));
  const labelColumn = Math.min(Math.round(inner * 0.36), Math.ceil(longestLabel * rowSize) + 16);
  const noteSize = Math.round(c.itemFontSize * 0.82);
  const sourceSize = 24;
  const gap = Math.round(c.itemFontSize * 0.5);
  const height =
    pad * 2 +
    (card.label ? labelSize * 1.3 + gap * 0.5 : 0) +
    (card.title ? titleSize * 1.3 + gap : 0) +
    (card.value ? valueSize * 1.08 + gap * 0.6 : 0) +
    (card.change ? changeSize * 1.9 + gap : 0) +
    (card.compare ? card.compare.length * rowHeight + gap : 0) +
    (card.note ? noteSize * 1.5 * Math.max(1, Math.ceil(textUnits(card.note) / Math.max(1, Math.floor(inner / noteSize)))) + gap * 0.5 : 0) +
    (card.source ? sourceSize * 1.4 + gap * 0.5 : 0);
  const scale = Math.min(1, (area.bottom - area.top) / height);
  return {width, pad, labelSize, titleSize, valueSize, changeSize, rowSize, rowHeight, labelColumn, noteSize, sourceSize, height, scale};
};
