// <Card> 字卡：小标签、大号关键数字、标题、最多 4 条要点（可带打钩、打叉、锁、缺项的标记），可盖印章。
// 位置缺省按主题 cards.y；area（能占的上下范围）和 y（中线）是展开参数时按版式、进度标签、顶部大字算好的让位结果。
// 画法是 src/layers/Cards.tsx 的 CardView。要点、印章的 atMs 从这张卡出现算起。
import type React from 'react';
import {forwardRef} from 'react';
import {useVideoConfig} from 'remotion';
import {LAYOUT} from '../src/layout.ts';
import {CardView, cardLayout, normalizeCard, type CardItem} from '../src/layers/Cards.tsx';
import type {Tone} from '../src/schema.ts';
import {useLook} from './look.ts';
import {ElementRoot, defineElement, numberField, overrideSchema, textField, useOwnDuration} from './runtime.tsx';

export type CardProps = {
  label?: string | undefined;
  title?: string | undefined;
  number?: string | undefined;
  // 要点：一句话，或 {text, mark?, atMs?}（mark 是 check、cross、lock、missing；atMs 从卡片出现算起，毫秒）
  items?: (string | CardItem)[];
  stamp?: {text: string; atMs?: number | undefined; tone?: Tone | undefined} | undefined;
  // 卡片能占的上下范围（像素）；不写是顶部标题条下面到字幕区上面
  area?: {top: number; bottom: number} | undefined;
  // 卡片垂直中线（像素）；不写按主题 cards.y（给了 area 时放在 area 正中）
  y?: number | undefined;
  style?: React.CSSProperties;
};

const CardInner = forwardRef<HTMLDivElement, CardProps>(({label, title, number, items = [], stamp, area, y, style}, ref) => {
  const {fps} = useVideoConfig();
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook(
    {fontFamily: 'fonts.title', fontSize: 'cards.titleFontSize', color: 'cards.titleColor', backgroundColor: 'cards.background'},
    style,
  );
  const card = normalizeCard({startMs: 0, endMs: (frames / fps) * 1000, label: label || undefined, title: title || undefined, number: number || undefined, items, stamp});
  const bounds = area ? {minTop: area.top, maxBottom: area.bottom} : undefined;
  const layout = cardLayout(spec, card, bounds, y);
  const shown = layout.height * layout.scale;
  const box = {
    left: Math.round((LAYOUT.width - spec.cards.width * layout.scale) / 2),
    top: Math.round(layout.top + (layout.height - shown) / 2),
    width: Math.round(spec.cards.width * layout.scale),
    height: Math.round(shown),
  };
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      <CardView card={card} style={spec} palette={palette} frames={frames} bounds={bounds} center={y} />
    </ElementRoot>
  );
});

export const Card = defineElement({
  name: 'Card',
  schema: {
    label: textField('标题上方的小标签（如“01 交付”，空着不显示）'),
    title: textField('标题（空着不显示）', '标题'),
    number: textField('大号关键数字（如“37%”，空着不显示）'),
    y: numberField('卡片垂直中线（像素，空着按主题）', undefined, {min: 0, max: 1920}),
    ...overrideSchema({font: '标题和数字的字体', size: '标题最大字号', color: '标题字色', background: '卡片底色'}),
  },
  Component: CardInner,
});
