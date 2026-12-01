// 字幕：每页一行。字色、描边、底（无、贴字圆角底、横条）、高亮方式（关键词、要害词两种颜色）、入场动画、
// 出字方式（整页或逐词往外蹦）都按风格 captions 来。强调大字压在字幕下方（钩子叠排）放不下时，字幕整体往上挪（lifts）。
import type React from 'react';
import {Sequence, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {activeTokenIndex, type CaptionPage} from '../lib/captions.ts';
import {LAYOUT, clampFrames, msToFrame} from '../layout.ts';
import {animate, fontOf, paint, solid, strokeExtent, type Palette} from '../look.ts';
import type {StyleSpec} from '../style.ts';
import {StyledText} from './Text.tsx';

const LETTER_SPACING = 2;

// 页字号：不超过风格字号，整行塞得进字幕宽度
export const captionFontSize = (style: StyleSpec, page: {text: string; units: number}) => {
  const c = style.captions;
  const pad = (c.background.type === 'none' ? 0 : c.fontSize * 0.9) + strokeExtent(c) * 2;
  const spacing = Array.from(page.text).length * LETTER_SPACING;
  const room = (LAYOUT.captionWidth - pad - spacing) / (Math.max(page.units, 1) * c.highlightScale ** 0.5);
  return Math.min(c.fontSize, Math.floor(room));
};

// 字幕往上挪多少：强调大字压在字幕下方、底部放不下时（见 Pops.tsx 的 hookStack），进出各 5 帧
export type Lift = {from: number; frames: number; lift: number};

export const liftAt = (lifts: readonly Lift[], frame: number) => {
  let lift = 0;
  for (const l of lifts) {
    if (frame < l.from || frame >= l.from + l.frames) continue;
    const ramp = Math.min(5, Math.floor(l.frames / 2));
    lift = Math.max(lift, l.lift * interpolate(frame, [l.from, l.from + ramp, l.from + l.frames - ramp, l.from + l.frames], [0, 1, 1, 0], clampFrames));
  }
  return lift;
};

// 字幕一行（含底）的高度
export const captionBlockHeight = (style: StyleSpec, fontSize = style.captions.fontSize) => {
  const padY = style.captions.background.type === 'none' ? 0 : Math.round(fontSize * 0.22);
  return fontSize * 1.3 + padY * 2;
};

// 这一页是不是逐词出字
export const revealsWords = (style: StyleSpec, page: {startMs: number}) =>
  style.captions.reveal.type === 'word' && (style.captions.reveal.untilMs === 0 || page.startMs < style.captions.reveal.untilMs);

// 逐词出字：说到这个词才出来，缩放弹出、往上一跳。回弹压到最大约 1.03 倍，不压到旁边的字
const wordIn = (sinceMs: number, fps: number): React.CSSProperties => {
  if (sinceMs < 0) return {opacity: 0};
  const f = (sinceMs / 1000) * fps;
  const p = spring({frame: f, fps, durationInFrames: 7, config: {damping: 18, stiffness: 260, mass: 0.7}});
  return {opacity: Math.min(1, f / 2), scale: String(0.45 + 0.55 * p), translate: `0px ${((1 - p) * 0.3).toFixed(3)}em`};
};

export const CaptionLine: React.FC<{
  page: CaptionPage;
  startFrame: number;
  frames: number;
  style: StyleSpec;
  palette: Palette;
  lifts?: readonly Lift[];
}> = ({page, startFrame, frames, style, palette, lifts = []}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const c = style.captions;
  const timeMs = ((startFrame + frame) / fps) * 1000;
  const active = c.highlightCurrentWord ? activeTokenIndex(page, timeMs) : -1;
  const fontSize = captionFontSize(style, page);
  const bg = c.background;
  const bgHex = bg.type === 'none' ? null : solid(bg.color, palette);
  const textColor = paint(c.color, palette, {on: bgHex, text: true});
  const highlight = paint(c.highlightColor, palette, {on: bgHex, text: true});
  const alert = paint(c.alertColor, palette, {on: bgHex, text: true});
  const edge = paint('accent', palette);
  const byWord = revealsWords(style, page);
  const motion = animate(byWord ? {...c.enter, type: 'none'} : c.enter, style.motion, frame, fps, frames);
  const padY = bg.type === 'none' ? 0 : Math.round(fontSize * 0.22);
  const padX = bg.type === 'none' ? 0 : Math.round(fontSize * 0.45);
  const lineHeight = 1.3;
  const height = fontSize * lineHeight + padY * 2;
  const top = c.y - height / 2 - liftAt(lifts, startFrame + frame);
  const left = c.align === 'left';

  const text = (
    <StyledText
      look={c}
      palette={palette}
      refFontSize={c.fontSize}
      color={textColor}
      style={{
        fontFamily: fontOf(style, 'body'),
        fontSize,
        fontWeight: c.fontWeight,
        lineHeight,
        letterSpacing: LETTER_SPACING,
        whiteSpace: 'pre',
      }}
    >
      {page.tokens.map((token, k) => {
        const pieces = token.pieces.map((piece, j) => {
          const on = piece.highlight || k === active;
          return (
            <span
              key={`${k}-${j}`}
              style={
                on
                  ? {
                      color: piece.alert ? alert : highlight,
                      display: 'inline-block',
                      scale: String(c.highlightScale),
                      margin: `0 ${(c.highlightScale - 1) * 0.3}em`,
                    }
                  : undefined
              }
            >
              {piece.text}
            </span>
          );
        });
        return byWord ? (
          <span key={k} style={{display: 'inline-block', whiteSpace: 'pre', ...wordIn(timeMs - token.startMs, fps)}}>
            {pieces}
          </span>
        ) : (
          pieces
        );
      })}
    </StyledText>
  );

  if (bg.type === 'bar') {
    // 横条本身由 CaptionBar 画（连着的几页共用一条，不跟着每页闪），这里只放字
    return (
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top,
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: left ? 'flex-start' : 'center',
          paddingLeft: left ? LAYOUT.captionLeft : 0,
          ...motion,
        }}
      >
        {text}
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: left ? LAYOUT.captionLeft : 0,
        right: left ? undefined : 0,
        top,
        display: 'flex',
        justifyContent: left ? 'flex-start' : 'center',
        ...motion,
      }}
    >
      <div
        style={{
          padding: `${padY}px ${padX}px`,
          borderRadius: bg.radius,
          backgroundColor: bg.type === 'box' ? paint(bg.color, palette, {opacity: bg.opacity}) : undefined,
          borderLeft: bg.type === 'box' && bg.edge ? `8px solid ${edge}` : undefined,
        }}
      >
        {text}
      </div>
    </div>
  );
};

// 字幕条：横贯画面，高度按风格字号算，上沿可加一道强调色
export const CaptionBar: React.FC<{style: StyleSpec; palette: Palette; frames: number; startFrame?: number; lifts?: readonly Lift[]}> = ({
  style,
  palette,
  frames,
  startFrame = 0,
  lifts = [],
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const c = style.captions;
  const height = c.fontSize * 1.3 + Math.round(c.fontSize * 0.22) * 2;
  const fade = animate({type: 'fade', durationMs: 200, bounce: 0, exitMs: 200}, style.motion, frame, fps, frames);
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: c.y - height / 2 - liftAt(lifts, startFrame + frame),
        height,
        opacity: fade.opacity,
        backgroundColor: paint(c.background.color, palette, {opacity: c.background.opacity}),
        borderTop: c.background.edge ? `4px solid ${paint('accent', palette)}` : undefined,
      }}
    />
  );
};

// 连续的几页（中间空当不到 0.5 秒）合成一段，字幕条按段出现
const barRuns = (ranges: {from: number; to: number}[], gap: number) => {
  const runs: {from: number; to: number}[] = [];
  for (const range of ranges) {
    const last = runs.at(-1);
    if (last && range.from - last.to <= gap) last.to = Math.max(last.to, range.to);
    else runs.push({...range});
  }
  return runs;
};

export const CaptionsLayer: React.FC<{pages: CaptionPage[]; style: StyleSpec; palette: Palette; aRollFrames: number; lifts?: readonly Lift[]}> = ({
  pages,
  style,
  palette,
  aRollFrames,
  lifts = [],
}) => {
  const {fps} = useVideoConfig();
  const ranges = pages
    .map((page) => ({from: msToFrame(page.startMs, fps), to: Math.min(msToFrame(page.endMs, fps), aRollFrames)}))
    .filter((r) => r.to > r.from);
  return (
    <>
      {style.captions.background.type === 'bar'
        ? barRuns(ranges, Math.round(fps / 2)).map((run, index) => (
            <Sequence key={`bar-${index}`} name="字幕条" from={run.from} durationInFrames={run.to - run.from} premountFor={fps}>
              <CaptionBar style={style} palette={palette} frames={run.to - run.from} startFrame={run.from} lifts={lifts} />
            </Sequence>
          ))
        : null}
      {pages.map((page, index) => {
        const from = msToFrame(page.startMs, fps);
        const to = Math.min(msToFrame(page.endMs, fps), aRollFrames);
        if (to <= from) return null;
        return (
          <Sequence key={index} name={`字幕：${page.text}`} from={from} durationInFrames={to - from} premountFor={fps}>
            <CaptionLine page={page} startFrame={from} frames={to - from} style={style} palette={palette} lifts={lifts} />
          </Sequence>
        );
      })}
    </>
  );
};
