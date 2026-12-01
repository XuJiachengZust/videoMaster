// <Captions> 字幕：读逐词字幕 JSON（Caption[]，vc cut captions 出的），按主题分页、高亮、出字；
// highlights 里的词按关键词（key）或要害词（alert）高亮；带 pop 的（强调大字）在钩子叠排时让字幕整体上移。
// 画法就是快速模式的 CaptionsLayer（src/layers/Captions.tsx）。时间都按口播时间线，所以 from 要和 <ARoll> 一样。
import type React from 'react';
import {forwardRef, useMemo} from 'react';
import {useVideoConfig} from 'remotion';
import {buildPages, markHighlights, type Highlight} from '../src/lib/captions.ts';
import {LAYOUT} from '../src/layout.ts';
import {CaptionsLayer, captionBlockHeight} from '../src/layers/Captions.tsx';
import {popLifts} from '../src/layers/Pops.tsx';
import {captionsFileSchema, formatIssues} from '../src/schema.ts';
import {useLook} from './look.ts';
import {ElementRoot, assetUrl, defineElement, overrideSchema, textField, useJson, useOwnDuration} from './runtime.tsx';

export type CaptionsProps = {
  // 字幕 JSON，工程相对路径
  src: string;
  // 高亮词：毫秒，按口播时间线（从这个元件开始算）
  highlights?: Highlight[];
  style?: React.CSSProperties;
};

const parseCaptions = (json: unknown) => {
  const parsed = captionsFileSchema.safeParse(json);
  if (!parsed.success) throw new Error(`字幕格式不对：${formatIssues(parsed.error).slice(0, 3).join('；')}`);
  return parsed.data;
};

const CaptionsInner = forwardRef<HTMLDivElement, CaptionsProps>(({src, highlights = [], style}, ref) => {
  const {fps} = useVideoConfig();
  const frames = useOwnDuration();
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.body', fontSize: 'captions.fontSize', color: 'captions.color'}, style);
  const captions = useJson(assetUrl(src), parseCaptions);
  const pages = useMemo(
    () =>
      captions
        ? markHighlights(
            buildPages(captions, {maxUnits: spec.captions.maxChars, shortPhraseUnits: Math.min(4, Math.floor(spec.captions.maxChars / 2))}),
            highlights,
          )
        : [],
    [captions, highlights, spec.captions.maxChars],
  );
  const lifts = useMemo(() => popLifts(highlights, spec, fps, frames), [highlights, spec, fps, frames]);
  const height = captionBlockHeight(spec);
  const lift = Math.max(0, ...lifts.map((l) => l.lift));
  const box = {left: 0, top: Math.round(spec.captions.y - height / 2 - lift), width: LAYOUT.width, height: Math.round(height + lift)};
  return (
    <ElementRoot ref={ref} box={box} style={rest}>
      {captions ? <CaptionsLayer pages={pages} style={spec} palette={palette} aRollFrames={frames} lifts={lifts} /> : null}
    </ElementRoot>
  );
});

export const Captions = defineElement({
  name: 'Captions',
  schema: {
    src: textField('字幕 JSON 路径（相对工程目录，如 ../edit/cut/captions.json）'),
    ...overrideSchema({font: '字幕字体', size: '字幕最大字号', color: '字幕字色'}),
  },
  Component: CaptionsInner,
});
