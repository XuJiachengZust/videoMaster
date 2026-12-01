// 几种叠在画面上的资料元件：<Progress> 进度标签、<Diagram> 关系图、<Headline> 顶部大字、<Mark> 标注和印章。
// 画法分别是 src/layers 的 ProgressRow、DiagramView、HeadlineBlock、Mark／Stamp；子项的 atMs 都从元件出现算起。
import type React from 'react';
import {forwardRef} from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {LAYOUT, TEXT_WIDTH} from '../src/layout.ts';
import {DiagramView} from '../src/layers/Diagram.tsx';
import {HeadlineBlock} from '../src/layers/Headline.tsx';
import {Mark as MarkView, type MarkKind} from '../src/layers/Marks.tsx';
import {ProgressRow} from '../src/layers/Progress.tsx';
import {contentArea, headlineLayout, progressHeight, progressTop} from '../src/scene.ts';
import {ANNOTATION_TYPES, type DiagramInput, type LayoutMode, type Tone} from '../src/schema.ts';
import {useLook} from './look.ts';
import {ElementRoot, defineElement, enumField, numberField, overrideSchema, textField, useOwnDuration} from './runtime.tsx';

// ---------- 进度标签 ----------

export type ProgressProps = {
  // 标签和点亮时间（毫秒，从元件出现算起，按顺序）
  items: {text: string; atMs: number}[];
  style?: React.CSSProperties;
};

const ProgressInner = forwardRef<HTMLDivElement, ProgressProps>(({items, style}, ref) => {
  const {fps} = useVideoConfig();
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.body', fontSize: 'progress.fontSize', color: 'progress.color'}, style);
  const box = {left: LAYOUT.side, top: Math.round(progressTop(spec)), width: TEXT_WIDTH, height: Math.round(progressHeight(spec))};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      <ProgressRow progress={{startMs: 0, endMs: (frames / fps) * 1000, items}} style={spec} palette={palette} frames={frames} />
    </ElementRoot>
  );
});

export const Progress = defineElement({
  name: 'Progress',
  schema: {...overrideSchema({font: '标签字体', size: '标签字号', color: '没点亮时的字色'})},
  Component: ProgressInner,
});

// ---------- 关系图 ----------

export type DiagramProps = {
  title?: string | undefined;
  nodes: DiagramInput['nodes'];
  links: DiagramInput['links'];
  // 图能占的上下范围（像素）；不写按主题和 stage 算
  area?: {top: number; bottom: number} | undefined;
  // 这时真人画面的版式：full 时垫一块底（主题 diagram.panel），头像、分屏时直接画在背景上
  stage?: LayoutMode | undefined;
  style?: React.CSSProperties;
};

const DiagramInner = forwardRef<HTMLDivElement, DiagramProps>(({title, nodes, links, area, stage = 'full', style}, ref) => {
  const {fps} = useVideoConfig();
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.body', fontSize: 'diagram.fontSize', color: 'diagram.textColor', backgroundColor: 'diagram.panel'}, style);
  const place = area ?? contentArea(spec, {mode: stage});
  const diagram: DiagramInput = {startMs: 0, endMs: (frames / fps) * 1000, title: title || undefined, nodes, links};
  const box = {left: 60, top: Math.round(place.top), width: 960, height: Math.round(place.bottom - place.top)};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      <DiagramView diagram={diagram} style={spec} palette={palette} frames={frames} area={place} mode={stage} />
    </ElementRoot>
  );
});

export const Diagram = defineElement({
  name: 'Diagram',
  schema: {
    title: textField('图的标题（空着不显示）'),
    stage: enumField('这时真人画面的版式（full 时垫底板）', ['full', 'avatar', 'split'] as const, 'full'),
    ...overrideSchema({font: '节点名字字体', size: '节点名字字号', color: '文字颜色', background: '底板颜色'}),
  },
  Component: DiagramInner,
});

// ---------- 顶部大字 ----------

export type HeadlineProps = {line1: string; line2?: string | undefined; style?: React.CSSProperties};

const HeadlineInner = forwardRef<HTMLDivElement, HeadlineProps>(({line1, line2, style}, ref) => {
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.title', fontSize: 'headline.fontSize', color: 'headline.color'}, style);
  const lines = line2 ? [line1, line2] : [line1];
  const layout = headlineLayout(spec, lines);
  const box = {left: LAYOUT.side, top: Math.round(layout.top), width: TEXT_WIDTH, height: Math.round(layout.height)};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      <HeadlineBlock lines={lines} style={spec} palette={palette} frames={frames} />
    </ElementRoot>
  );
});

export const Headline = defineElement({
  name: 'Headline',
  schema: {
    line1: textField('第一行', '顶部大字'),
    line2: textField('第二行（空着只有一行）'),
    ...overrideSchema({font: '大字字体', size: '最大字号', color: '第一行字色'}),
  },
  Component: HeadlineInner,
});

// ---------- 标注和印章 ----------

export type MarkProps = {
  kind: MarkKind;
  // 标注的区域（像素，画面坐标）：框、圈、虚线框画在区域上，勾、叉、锁画在中间，印章盖在中间
  x: number;
  y: number;
  w: number;
  h: number;
  // 印章的字，或虚线框里的字（缺省问号）
  text?: string | undefined;
  tone?: Tone | undefined;
  style?: React.CSSProperties;
};

const MarkInner = forwardRef<HTMLDivElement, MarkProps>(({kind, x, y, w, h, text, tone, style}, ref) => {
  const frame = useCurrentFrame();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.title', color: 'marks.color'}, style);
  return (
    <ElementRoot ref={ref} box={{left: x, top: y, width: w, height: h}} style={rest}>
      <MarkView kind={kind} box={{left: x, top: y, width: w, height: h}} text={text || undefined} tone={tone} style={spec} palette={palette} frame={frame} />
    </ElementRoot>
  );
});

export const Mark = defineElement({
  name: 'Mark',
  schema: {
    kind: enumField('标注：box 框、circle 圈、dashed 虚线缺项框、check 勾、cross 叉、lock 锁、stamp 印章', ANNOTATION_TYPES, 'circle'),
    x: numberField('区域左边（像素）', 340, {min: 0, max: 1080}),
    y: numberField('区域上边（像素）', 760, {min: 0, max: 1920}),
    w: numberField('区域宽（像素）', 400, {min: 1, max: 1080}),
    h: numberField('区域高（像素）', 200, {min: 1, max: 1920}),
    text: textField('印章或虚线框里的字（空着：印章没字，虚线框是问号）'),
    tone: enumField('颜色：key 用标注色，alert 用警示色', ['key', 'alert'] as const, 'key'),
    ...overrideSchema({font: '印章字体', color: '标注颜色'}),
  },
  Component: MarkInner,
});
