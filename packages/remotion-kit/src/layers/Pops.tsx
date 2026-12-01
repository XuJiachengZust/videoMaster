// 强调大字（highlights 里 pop: true 的词），可带上方的小字（kicker）。样子按风格 pop.look：box 色块、flower 花字、line 字加细线；
// 至少停留 pop.minDurationMs。位置按 pop.placement：free 按 pop.y，同时有画中画、字卡时挪到卡片上方；
// belowCaptions 压在字幕下方（钩子叠排：小字、字幕、大字自上而下），底部放不下时连字幕一起往上挪。
import type React from 'react';
import {Sequence, useCurrentFrame, useVideoConfig} from 'remotion';
import type {Highlight} from '../lib/captions.ts';
import {textUnits} from '../lib/text.ts';
import {LAYOUT, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, shake, solid, strokeExtent, type Palette} from '../look.ts';
import type {ResolvedInsert} from '../metadata.ts';
import type {Scene} from '../scene.ts';
import type {StyleSpec} from '../style.ts';
import {cardTop, type Card} from './Cards.tsx';
import {captionBlockHeight, type Lift} from './Captions.tsx';
import {pipCardRect, pipPlace} from './Inserts.tsx';
import {StyledText} from './Text.tsx';

const PAD_Y = 18;

export const popFontSize = (style: StyleSpec, text: string, max = style.pop.fontSize) => {
  const p = style.pop;
  const padX = (p.look === 'box' ? 100 : 40) + strokeExtent(p) * 2;
  return Math.min(max, Math.floor((LAYOUT.captionWidth - padX) / Math.max(textUnits(text), 1)));
};

export const popHeight = (style: StyleSpec, text: string, max?: number) => popFontSize(style, text, max) * 1.2 + PAD_Y * 2 + (style.pop.look === 'line' ? 20 : 0);

// 钩子叠排：大字压在字幕下方；整摞的下沿进了抖音底部遮挡就连字幕一起往上挪 lift
export const hookStack = (style: StyleSpec, text: string) => {
  const capH = captionBlockHeight(style);
  const popH = popHeight(style, text);
  const top = style.captions.y + capH / 2 + 8;
  const lift = Math.max(0, top + popH - LAYOUT.safeBottom);
  return {center: top + popH / 2 - lift, lift, captionTop: style.captions.y - capH / 2 - lift};
};

// 垂直中线：缺省按风格；和画中画、字卡同时出现时放到卡片上沿上方，但不压到顶部标题条
export const popCenter = (
  style: StyleSpec,
  text: string,
  startMs: number,
  endMs: number,
  inserts: readonly ResolvedInsert[],
  cards: readonly Card[],
  scene: Scene,
) => {
  if (style.pop.placement === 'belowCaptions') return hookStack(style, text).center;
  const height = popHeight(style, text);
  const overlaps = (item: {startMs: number; endMs: number}) => item.startMs < endMs && item.endMs > startMs;
  const cardTops = [
    ...inserts.filter((insert) => insert.mode === 'pip' && overlaps(insert)).map((insert) => pipCardRect(style, insert, pipPlace(scene, insert)).top),
    ...cards.filter(overlaps).map((card) => cardTop(scene, card)),
  ];
  if (!cardTops.length) return style.pop.y;
  // 倾斜的字块上下会多占一点地方
  const above = Math.min(...cardTops) - 40 - Math.abs(style.pop.rotate) * 6 - height / 2;
  return Math.max(style.title.bar.y + 120 + height / 2, Math.min(style.pop.y, above));
};

// 小字：free 时在大字上方，belowCaptions 时在字幕上方（bottom 是它的下沿）
export const Kicker: React.FC<{text: string; style: StyleSpec; palette: Palette; frames: number; bottom: number}> = ({
  text,
  style,
  palette,
  frames,
  bottom,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const k = style.pop.kicker;
  const bg = solid(k.background, palette);
  const enter = animate({...style.pop.enter, type: style.pop.enter.type === 'none' ? 'none' : 'rise'}, style.motion, frame - 3, fps, frames - 3);
  const padY = bg ? Math.round(k.fontSize * 0.18) : 0;
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: bottom - k.fontSize * 1.3 - padY * 2,
        display: 'flex',
        justifyContent: style.captions.align === 'left' && style.pop.placement === 'belowCaptions' ? 'flex-start' : 'center',
        paddingLeft: style.captions.align === 'left' && style.pop.placement === 'belowCaptions' ? LAYOUT.captionLeft : 0,
        ...enter,
      }}
    >
      <div
        style={{
          fontFamily: fontOf(style, 'body'),
          fontSize: k.fontSize,
          fontWeight: k.fontWeight,
          lineHeight: 1.3,
          letterSpacing: 2,
          color: paint(k.color, palette, {on: bg, text: true}),
          backgroundColor: bg ?? undefined,
          padding: bg ? `${padY}px ${Math.round(k.fontSize * 0.5)}px` : 0,
          borderRadius: 8,
          textShadow: bg ? undefined : '0 2px 10px rgba(0, 0, 0, 0.65)',
          whiteSpace: 'nowrap',
        }}
      >
        {text}
      </div>
    </div>
  );
};

export const PopWord: React.FC<{text: string; style: StyleSpec; palette: Palette; frames: number; center: number; maxFontSize?: number}> = ({
  text,
  style,
  palette,
  frames,
  center,
  maxFontSize,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const p = style.pop;
  const fontSize = popFontSize(style, text, maxFontSize);
  const bgHex = p.look === 'box' ? solid(p.background, palette) : null;
  const enter = animate(p.enter, style.motion, frame, fps, frames);
  const jitter = shake(style.motion.shake, frame, fps);
  const color = paint(p.color, palette, {on: bgHex, text: true});

  const word = (
    <StyledText
      look={p}
      palette={palette}
      refFontSize={p.fontSize}
      color={color}
      style={{fontFamily: fontOf(style, 'title'), fontSize, fontWeight: p.fontWeight, lineHeight: 1.2, whiteSpace: 'nowrap'}}
    >
      {text}
    </StyledText>
  );

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: center - popHeight(style, text, maxFontSize) / 2,
        display: 'flex',
        justifyContent: 'center',
        ...jitter,
      }}
    >
      <div style={{rotate: `${p.rotate}deg`, ...enter}}>
        {p.look === 'box' ? (
          <div
            style={{
              backgroundColor: bgHex ?? undefined,
              padding: `${PAD_Y}px 50px`,
              borderRadius: 28,
              boxShadow: boxShadow(p.shadow === 'none' ? 'none' : 'soft', palette),
            }}
          >
            {word}
          </div>
        ) : p.look === 'line' ? (
          <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, padding: `${PAD_Y}px 0`}}>
            {word}
            <div
              style={{
                height: 6,
                width: `${Math.min(80, 30 + textUnits(text) * 8)}%`,
                backgroundColor: paint('accent', palette),
                scale: `${enter.opacity ?? 1} 1`,
              }}
            />
          </div>
        ) : (
          <div style={{padding: `${PAD_Y}px 0`}}>{word}</div>
        )}
      </div>
    </div>
  );
};

export const PopsLayer: React.FC<{
  highlights: Highlight[];
  inserts: ResolvedInsert[];
  cards: Card[];
  scene: Scene;
  style: StyleSpec;
  palette: Palette;
  aRollFrames: number;
}> = ({highlights, inserts, cards, scene, style, palette, aRollFrames}) => {
  const {fps} = useVideoConfig();
  const below = style.pop.placement === 'belowCaptions';
  return (
    <>
      {popRanges(highlights, style, fps, aRollFrames).map(({highlight, from, frames}, index) => {
        const center = popCenter(style, highlight.text, highlight.startMs, ((from + frames) / fps) * 1000, inserts, cards, scene);
        const kickerBottom = below
          ? hookStack(style, highlight.text).captionTop - 12
          : center - popHeight(style, highlight.text) / 2 - Math.abs(style.pop.rotate) * 4;
        return (
          <Sequence key={index} name={`弹出：${highlight.text}`} from={from} durationInFrames={frames} premountFor={fps}>
            {highlight.kicker ? <Kicker text={highlight.kicker} style={style} palette={palette} frames={frames} bottom={kickerBottom} /> : null}
            <PopWord text={highlight.text} style={style} palette={palette} frames={frames} center={center} />
          </Sequence>
        );
      })}
    </>
  );
};

// 钩子叠排时字幕要往上挪的时间段
export const popLifts = (highlights: readonly Highlight[], style: StyleSpec, fps: number, aRollFrames: number): Lift[] =>
  style.pop.placement === 'belowCaptions'
    ? popRanges(highlights, style, fps, aRollFrames)
        .map(({highlight, from, frames}) => ({from, frames, lift: hookStack(style, highlight.text).lift}))
        .filter((l) => l.lift > 0)
    : [];

// 每个强调大字占哪几帧（口播画面推近也按这个算）
export const popRanges = (highlights: readonly Highlight[], style: StyleSpec, fps: number, aRollFrames: number) =>
  highlights
    .filter((h) => h.pop)
    .map((highlight) => {
      const from = msToFrame(highlight.startMs, fps);
      const frames = Math.min(
        Math.max(msToFrame(highlight.endMs, fps) - from, msToFrame(style.pop.minDurationMs, fps)),
        aRollFrames - from,
      );
      return {highlight, from, frames};
    })
    .filter((r) => r.frames > 0);
