// <IntroTitle> 开头大标题（可带副标题）和 <TitleBar> 顶部标题条。快速模式里两者是一个标题：大标题停 title.durationMs
// 后收成标题条；专家工程里拆成两个元件，各自的出现时间写在调用处。画法是 src/layers/Title.tsx 的 IntroTitle、TitleBar。
import type React from 'react';
import {forwardRef} from 'react';
import {IntroTitle as IntroTitleView, TitleBar as TitleBarView} from '../src/layers/Title.tsx';
import {splitBalanced, textUnits} from '../src/lib/text.ts';
import {LAYOUT, TEXT_WIDTH} from '../src/layout.ts';
import {strokeExtent} from '../src/look.ts';
import type {StyleSpec} from '../src/style.ts';
import {useLook} from './look.ts';
import {ElementRoot, defineElement, overrideSchema, textField, useOwnDuration} from './runtime.tsx';

// 大标题块大概占的地方（选中框用）
const introBox = (spec: StyleSpec, text: string, subtitle: string | undefined) => {
  const t = spec.title;
  const boxed = t.background.type === 'box' || t.background.type === 'band';
  const pad = boxed ? 40 : 0;
  const lines = splitBalanced(text, textUnits(text) <= 10 ? 1 : 2);
  const perLine = Math.max(1, ...lines.map(textUnits));
  const fontSize = Math.min(t.fontSize, Math.floor((TEXT_WIDTH - pad * 2 - strokeExtent(t) * 2) / perLine));
  const sub = subtitle ? t.subtitle.fontSize * 1.3 + Math.round(t.subtitle.fontSize * 0.4) + 24 : 0;
  const height = lines.length * fontSize * 1.22 + pad * 1.2 + sub;
  return {left: LAYOUT.side, top: t.y, width: TEXT_WIDTH, height: Math.round(height)};
};

export type IntroTitleProps = {text: string; subtitle?: string | undefined; style?: React.CSSProperties};

const IntroTitleInner = forwardRef<HTMLDivElement, IntroTitleProps>(({text, subtitle, style}, ref) => {
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.title', fontSize: 'title.fontSize', color: 'title.color'}, style);
  return (
    <ElementRoot ref={ref} box={introBox(spec, text, subtitle)} style={rest}>
      <IntroTitleView title={text} subtitle={subtitle || undefined} style={spec} palette={palette} frames={frames} />
    </ElementRoot>
  );
});

export const IntroTitle = defineElement({
  name: 'IntroTitle',
  schema: {
    text: textField('标题文字', '标题'),
    subtitle: textField('副标题（空着不显示）'),
    ...overrideSchema({font: '标题字体', size: '标题最大字号', color: '标题字色'}),
  },
  Component: IntroTitleInner,
});

export type TitleBarProps = {
  text: string;
  // 这几段收起让位（帧，从这个元件开始算，to 不含），比如顶部大字出现的时候
  hideDuring?: {from: number; to: number}[];
  style?: React.CSSProperties;
};

const TitleBarInner = forwardRef<HTMLDivElement, TitleBarProps>(({text, hideDuring = [], style}, ref) => {
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.body', fontSize: 'title.bar.fontSize', color: 'title.bar.color'}, style);
  if (!spec.title.bar.show) return null;
  const b = spec.title.bar;
  // pill 居中，tab 从屏幕左边伸出，line 靠左
  const box = {left: b.style === 'tab' ? 0 : LAYOUT.side, top: b.y, width: b.style === 'tab' ? TEXT_WIDTH + LAYOUT.side : TEXT_WIDTH, height: Math.round(b.fontSize * 1.9)};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      <TitleBarView title={text} style={spec} palette={palette} frames={frames} hidden={hideDuring} />
    </ElementRoot>
  );
});

export const TitleBar = defineElement({
  name: 'TitleBar',
  schema: {
    text: textField('标题条文字', '标题'),
    ...overrideSchema({font: '标题条字体', size: '标题条字号', color: '标题条字色'}),
  },
  Component: TitleBarInner,
});
