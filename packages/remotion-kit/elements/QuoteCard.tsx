// <QuoteCard> 原文摘录卡：一张“纸”，上面是文字摘录（lines）或原文截图（image），圈、划线、荧光笔标重点，下面写出处，可盖印章。
// <DataCard> 数据卡：小标签、指标名、滚动的大数字、涨跌、对比条、说明和出处。
// 画法是快速模式的 src/layers/Quote.tsx（QuotesLayer：真人全屏时先压一层底色）和 src/layers/DataCard.tsx 的 DataCardView；
// area、stage 是展开参数时按版式等算好的让位结果。标注、印章的 atMs 从卡片出现算起。
import type React from 'react';
import {forwardRef} from 'react';
import {useVideoConfig} from 'remotion';
import {quoteLayout, type ResolvedQuote} from '../src/lib/quote.ts';
import {dataCardLayout} from '../src/lib/data.ts';
import {DataCardView} from '../src/layers/DataCard.tsx';
import {QuotesLayer} from '../src/layers/Quote.tsx';
import {contentArea} from '../src/scene.ts';
import type {DataCardInput, LayoutMode} from '../src/schema.ts';
import {fixedScene} from './Insert.tsx';
import {useLook} from './look.ts';
import {ElementRoot, assetUrl, defineElement, enumField, overrideSchema, textField, useMediaInfo, useOwnDuration} from './runtime.tsx';

export type QuoteCardProps = Omit<ResolvedQuote, 'startMs' | 'endMs' | 'image' | 'marks'> & {
  // 原文截图，工程相对路径（和 lines 二选一）
  image?: string | undefined;
  marks?: ResolvedQuote['marks'];
  area?: {top: number; bottom: number} | undefined;
  stage?: LayoutMode | undefined;
  style?: React.CSSProperties;
};

const QuoteCardInner = forwardRef<HTMLDivElement, QuoteCardProps>(({image, marks = [], area, stage = 'full', style, ...rest}, ref) => {
  const {fps, width: canvasWidth} = useVideoConfig();
  const frames = useOwnDuration();
  const look = useLook({fontFamily: 'quote.font', fontSize: 'quote.fontSize', color: 'quote.ink', backgroundColor: 'quote.paper'}, style);
  const url = image ? assetUrl(image) : null;
  const info = useMediaInfo(url, 'image');
  if (image && !info) return null;
  const quote: ResolvedQuote = {
    ...rest,
    label: rest.label || undefined,
    org: rest.org || undefined,
    heading: rest.heading || undefined,
    footnote: rest.footnote || undefined,
    startMs: 0,
    endMs: (frames / fps) * 1000,
    marks,
    ...(url && info ? {image: {url, width: info.width, height: info.height}} : {}),
  };
  // 不写 area 时和快速模式一样：顶部标题条下面到字幕区上面（按 stage 让开头像、下半屏框）
  const place = area ?? contentArea(look.spec, {mode: stage});
  const scene = fixedScene(look.spec, place, stage);
  const box = (() => {
    const layout = quoteLayout(look.spec, quote, place, canvasWidth - 60);
    const shown = layout.height * layout.scale;
    return {
      left: Math.round((canvasWidth - layout.width * layout.scale) / 2),
      top: Math.round(place.top + Math.max(0, (place.bottom - place.top - shown) / 2)),
      width: Math.round(layout.width * layout.scale),
      height: Math.round(shown),
    };
  })();
  return (
    <ElementRoot ref={ref} box={box} style={look.rest}>
      <QuotesLayer quotes={[quote]} scene={scene} style={look.spec} palette={look.palette} />
    </ElementRoot>
  );
});

export const QuoteCard = defineElement({
  name: 'QuoteCard',
  schema: {
    label: textField('纸顶上的小标签（如“原文摘录”，空着不显示）'),
    org: textField('发文机构（空着不显示）'),
    heading: textField('文件名或标题（空着不显示）'),
    image: textField('原文截图路径（相对工程目录；和 lines 二选一，空着用 lines）'),
    footnote: textField('纸底部的小字（空着不显示）'),
    source: textField('出处（必填，写在纸下面）', '出处'),
    stage: enumField('这时真人画面的版式（full 时先压一层底色）', ['full', 'avatar', 'split'] as const, 'full'),
    ...overrideSchema({font: '摘录正文字体', size: '摘录正文字号', color: '摘录正文字色', background: '纸的颜色'}),
  },
  Component: QuoteCardInner,
});

// ---------- 数据卡 ----------

export type DataCardProps = Omit<DataCardInput, 'startMs' | 'endMs'> & {
  // 卡片能占的上下范围（像素）；不写是顶部标题条下面到字幕区上面
  area?: {top: number; bottom: number} | undefined;
  style?: React.CSSProperties;
};

const DataCardInner = forwardRef<HTMLDivElement, DataCardProps>(({area, style, ...card}, ref) => {
  const {fps, width: canvasWidth} = useVideoConfig();
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook(
    {fontFamily: 'fonts.title', fontSize: 'cards.titleFontSize', color: 'cards.titleColor', backgroundColor: 'cards.background'},
    style,
  );
  const place = area ?? contentArea(spec, {mode: 'full'});
  const input: DataCardInput = {...card, label: card.label || undefined, title: card.title || undefined, note: card.note || undefined, source: card.source || undefined, startMs: 0, endMs: (frames / fps) * 1000};
  const layout = dataCardLayout(spec, input, place);
  const box = {left: Math.round((canvasWidth - layout.width) / 2), top: Math.round(place.top), width: Math.round(layout.width), height: Math.round(place.bottom - place.top)};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      <DataCardView card={input} style={spec} palette={palette} area={place} frames={frames} />
    </ElementRoot>
  );
});

export const DataCard = defineElement({
  name: 'DataCard',
  schema: {
    label: textField('小标签（如“2025 年报”，空着不显示）'),
    title: textField('指标名（如“全年营收”，空着不显示）', '指标'),
    unit: textField('对比条数值的单位（如“万”“%”）'),
    note: textField('一句说明（空着不显示）'),
    source: textField('出处（空着不显示）'),
    ...overrideSchema({font: '标题和数字的字体', size: '标题字号', color: '标题字色', background: '卡片底色'}),
  },
  Component: DataCardInner,
});
