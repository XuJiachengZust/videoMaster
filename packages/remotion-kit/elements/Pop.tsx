// <Pop> 强调大字：画面中间（或钩子叠排时压在字幕下方）蹦出来的大字，可带上方的小字（kicker）。
// 位置缺省按主题（pop.placement、pop.y）；和画中画、字卡同时出现时，展开参数时会算好让开后的中线写进 y。
// 画法是 src/layers/Pops.tsx 的 PopWord、Kicker。口播推近、字幕上移由 <ARoll> 的 punches、<Captions> 的 highlights 管。
import type React from 'react';
import {forwardRef} from 'react';
import {LAYOUT} from '../src/layout.ts';
import {Kicker, PopWord, hookStack, popHeight} from '../src/layers/Pops.tsx';
import {useLook} from './look.ts';
import {ElementRoot, defineElement, numberField, overrideSchema, textField, useOwnDuration} from './runtime.tsx';

export type PopProps = {
  text: string;
  kicker?: string | undefined;
  // 大字块的垂直中线，像素；不写按主题
  y?: number | undefined;
  style?: React.CSSProperties;
};

const PopInner = forwardRef<HTMLDivElement, PopProps>(({text, kicker, y, style}, ref) => {
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.title', fontSize: 'pop.fontSize', color: 'pop.color', backgroundColor: 'pop.background'}, style);
  const below = spec.pop.placement === 'belowCaptions';
  const center = y ?? (below ? hookStack(spec, text).center : spec.pop.y);
  const height = popHeight(spec, text);
  const kickerBottom = below ? hookStack(spec, text).captionTop - 12 : center - height / 2 - Math.abs(spec.pop.rotate) * 4;
  const top = Math.round(center - height / 2);
  const kickerTop = kicker ? Math.round(kickerBottom - spec.pop.kicker.fontSize * 1.7) : top;
  const box = below || !kicker
    ? {left: LAYOUT.captionLeft, top, width: LAYOUT.captionWidth, height: Math.round(height)}
    : {left: LAYOUT.captionLeft, top: Math.min(top, kickerTop), width: LAYOUT.captionWidth, height: Math.round(top + height - Math.min(top, kickerTop))};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      {kicker ? <Kicker text={kicker} style={spec} palette={palette} frames={frames} bottom={kickerBottom} /> : null}
      <PopWord text={text} style={spec} palette={palette} frames={frames} center={center} />
    </ElementRoot>
  );
});

export const Pop = defineElement({
  name: 'Pop',
  schema: {
    text: textField('大字', '强调'),
    kicker: textField('上方小字（空着不显示）'),
    y: numberField('大字块的垂直中线（像素，空着按主题）', undefined, {min: 0, max: 1920}),
    ...overrideSchema({font: '大字字体', size: '大字最大字号', color: '大字字色', background: '色块底色'}),
  },
  Component: PopInner,
});
