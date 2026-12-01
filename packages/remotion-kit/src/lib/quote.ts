// 原文摘录卡的纯函数（组件和 node --test 共用）：标注落到原文的哪一段哪几个字、什么时候画上，纸有多高、缩多少。
// 纸的高度按字数估算（浏览器排字前不知道确切行宽），估得略保守，宁可纸小一点也不压到字幕。
import type {Annotation, QuoteMark, Tone} from '../schema.ts';
import type {StyleSpec} from '../style.ts';
import {textUnits} from './text.ts';

export type QuoteMarkType = QuoteMark extends {type?: infer T} ? Exclude<T, undefined> : never;

// 摘录卡（props 里的 quotes[]、quote-cards 的 cards[]），截图已经读好尺寸
export type ResolvedQuote = {
  startMs: number;
  endMs: number;
  label?: string | undefined;
  org?: string | undefined;
  heading?: string | undefined;
  lines?: string[] | undefined;
  image?: {url: string; width: number; height: number} | undefined;
  footnote?: string | undefined;
  source: string;
  marks: (QuoteMark | Annotation)[];
  stamp?: {text: string; atMs?: number | undefined; tone?: Tone | undefined} | undefined;
};

export type Segment = {text: string; mark: number | null};

// 文字摘录：每段原文切成几截，标了的那截记下是第几个标注。每个标注只标第一次出现的地方；和前面的标注重叠的不标
export const quoteSegments = (lines: readonly string[], marks: readonly {text?: string | undefined}[]): Segment[][] => {
  const ranges: {line: number; start: number; end: number; mark: number}[] = [];
  marks.forEach((mark, index) => {
    if (!mark.text) return;
    for (let line = 0; line < lines.length; line++) {
      const start = lines[line]!.indexOf(mark.text);
      if (start < 0) continue;
      const end = start + mark.text.length;
      if (!ranges.some((r) => r.line === line && r.start < end && start < r.end)) ranges.push({line, start, end, mark: index});
      return;
    }
  });
  return lines.map((text, line) => {
    const mine = ranges.filter((r) => r.line === line).sort((a, b) => a.start - b.start);
    const segments: Segment[] = [];
    let at = 0;
    for (const r of mine) {
      if (r.start > at) segments.push({text: text.slice(at, r.start), mark: null});
      segments.push({text: text.slice(r.start, r.end), mark: r.mark});
      at = r.end;
    }
    if (at < text.length) segments.push({text: text.slice(at), mark: null});
    return segments;
  });
};

// 标注什么时候画上：写了 atMs 用它，没写的等纸进来后一个接一个（间隔 600ms）
export const quoteMarkMs = (quote: {startMs: number; marks: readonly {atMs?: number | undefined}[]}, index: number) =>
  quote.marks[index]?.atMs ?? quote.startMs + 700 + index * 600;

// 印章：没写 atMs 的，等标注都画完再盖
export const quoteStampMs = (quote: {startMs: number; marks: readonly {atMs?: number | undefined}[]; stamp?: {atMs?: number | undefined} | undefined}) => {
  if (quote.stamp?.atMs !== undefined) return quote.stamp.atMs;
  const last = quote.marks.length ? Math.max(...quote.marks.map((_, i) => quoteMarkMs(quote, i))) : quote.startMs + 300;
  return last + 700;
};

export type QuoteLayout = {
  width: number;
  pad: number;
  bar: number;
  labelSize: number;
  orgSize: number;
  headingSize: number;
  bodySize: number;
  footSize: number;
  sourceSize: number;
  image: {width: number; height: number} | null;
  // 有印章时纸底下多留的高度（印章盖在右下角，不压正文）
  stampRoom: number;
  // 纸本身的高（不含下面的出处）和连出处一共的高
  paperHeight: number;
  height: number;
  scale: number;
};

const BODY_LINE = 1.55;

// 纸的排版：字号和各部分高度；area 是能放的上下范围，放不下时先缩正文字号（最多缩到 65%），再整张等比缩小
export const quoteLayout = (style: StyleSpec, quote: Omit<ResolvedQuote, 'marks' | 'startMs' | 'endMs'>, area: {top: number; bottom: number}, maxWidth = 1000): QuoteLayout => {
  const q = style.quote;
  const width = q.width;
  const pad = Math.round(width * 0.065);
  const inner = width - pad * 2;
  const bar = 10;
  const labelSize = 28;
  const orgSize = 30;
  const headingSize = quote.heading ? Math.min(Math.round(q.fontSize * 0.86), Math.floor(inner / Math.max(textUnits(quote.heading), 1))) : 0;
  const footSize = 25;
  const sourceSize = Math.min(style.inserts.source.fontSize, 30);
  const image = quote.image ? {width: inner, height: Math.round((inner * quote.image.height) / quote.image.width)} : null;

  const head =
    (quote.label ? labelSize * 1.6 + 16 : 0) +
    (quote.org ? orgSize * 1.4 + 6 : 0) +
    (quote.heading ? headingSize * 1.35 : 0) +
    (quote.label || quote.org || quote.heading ? 3 + 52 : 0);
  const foot = quote.footnote ? footSize * 1.4 + 30 : 0;
  const stampRoom = quote.stamp ? Math.max(0, 120 - foot) : 0;
  const sourceRoom = Math.round(sourceSize * 1.9) + 16;
  const bodyHeight = (size: number) => {
    if (image) return image.height;
    const perLine = Math.max(1, Math.floor((inner * 0.97) / size));
    const rows = (quote.lines ?? []).reduce((sum, line) => sum + Math.max(1, Math.ceil(textUnits(line) / perLine)), 0);
    return rows * size * BODY_LINE + Math.max(0, (quote.lines ?? []).length - 1) * size * 0.4;
  };
  const total = (size: number) => bar + pad * 2 + head + bodyHeight(size) + foot + stampRoom;
  const room = area.bottom - area.top - sourceRoom;
  let bodySize = q.fontSize;
  while (!image && bodySize > q.fontSize * 0.65 && total(bodySize) > room) bodySize -= 2;
  const paperHeight = Math.round(total(bodySize));
  const height = paperHeight + sourceRoom;
  const scale = Math.min(1, (area.bottom - area.top) / height, maxWidth / width);
  return {width, pad, bar, labelSize, orgSize, headingSize, bodySize, footSize, sourceSize, image, stampRoom, paperHeight, height, scale};
};

// 出处前面加“出处：”，自己写了“来源”“出处”“据”的不加
export const sourceText = (source: string) => (/^(来源|出处|据|摘自|引自|图源)/.test(source.trim()) ? source.trim() : `出处：${source.trim()}`);
