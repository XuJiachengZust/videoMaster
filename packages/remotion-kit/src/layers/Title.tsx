// 标题：开头大标题（可带副标题，放上面像栏目名、放下面像副题），停 title.durationMs 后收成顶部标题条，口播结束时一起消失。
// 顶部大字（props.headlines）出现的那几段，标题条收起让位。
import type React from 'react';
import {AbsoluteFill, Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {splitBalanced, textUnits} from '../lib/text.ts';
import {LAYOUT, TEXT_WIDTH, clampFrames, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, strokeExtent, type Palette} from '../look.ts';
import type {StyleSpec} from '../style.ts';
import {StyledText} from './Text.tsx';

const CROSSFADE = 6;

type TitleProps = {title: string; subtitle: string | undefined; style: StyleSpec; palette: Palette};

export const IntroTitle: React.FC<TitleProps & {frames: number}> = ({title, subtitle, style, palette, frames}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const t = style.title;
  const bg = t.background;
  const boxed = bg.type === 'box' || bg.type === 'band';
  const pad = boxed ? 40 : 0;
  const units = textUnits(title);
  const lines = splitBalanced(title, units <= 10 ? 1 : 2);
  const perLine = Math.max(...lines.map(textUnits));
  const fontSize = Math.min(t.fontSize, Math.floor((TEXT_WIDTH - pad * 2 - strokeExtent(t) * 2) / Math.max(perLine, 1)));
  const bgHex = boxed ? solid(bg.color, palette) : null;
  const enter = animate(t.enter, style.motion, frame, fps, frames);
  const subEnter = animate(t.enter, style.motion, frame - 6, fps, frames - 6);
  const left = t.align === 'left';
  const sub = t.subtitle;
  const subBg = solid(sub.background, palette);

  const subtitleEl = subtitle ? (
    <div
      style={{
        alignSelf: left ? 'flex-start' : 'center',
        fontFamily: fontOf(style, 'body'),
        fontSize: sub.fontSize,
        fontWeight: sub.fontWeight,
        lineHeight: 1.3,
        color: paint(sub.color, palette, {on: subBg ?? bgHex, text: true}),
        backgroundColor: subBg ?? undefined,
        padding: subBg ? `${Math.round(sub.fontSize * 0.2)}px ${Math.round(sub.fontSize * 0.6)}px` : 0,
        borderRadius: sub.radius,
        maxWidth: TEXT_WIDTH,
        letterSpacing: subBg ? 1 : 4,
        textShadow: subBg ? undefined : '0 2px 10px rgba(0, 0, 0, 0.5)',
        boxShadow: subBg ? '0 10px 30px rgba(0, 0, 0, 0.25)' : undefined,
        ...subEnter,
      }}
    >
      {subtitle}
    </div>
  ) : null;

  const titleEl = (
    <StyledText
      look={t}
      palette={palette}
      refFontSize={t.fontSize}
      color={paint(t.color, palette, {on: bgHex, text: true})}
      style={{
        fontFamily: fontOf(style, 'title'),
        fontSize,
        fontWeight: t.fontWeight,
        lineHeight: 1.22,
        textAlign: left ? 'left' : 'center',
        whiteSpace: 'pre',
      }}
    >
      {lines.join('\n')}
    </StyledText>
  );

  return (
    <AbsoluteFill>
      {bg.type === 'shade' ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            height: t.y + 560,
            background: `linear-gradient(${paint(bg.color, palette, {opacity: bg.opacity})}, rgba(0, 0, 0, 0))`,
            opacity: enter.opacity,
          }}
        />
      ) : null}
      <div
        style={{
          position: 'absolute',
          left: bg.type === 'band' ? 0 : LAYOUT.side,
          right: bg.type === 'band' ? 0 : LAYOUT.side,
          top: t.y,
          display: 'flex',
          flexDirection: 'column',
          alignItems: left ? 'flex-start' : 'center',
          gap: 24,
          paddingLeft: bg.type === 'band' ? LAYOUT.side : 0,
          paddingRight: bg.type === 'band' ? LAYOUT.side : 0,
          rotate: `${t.rotate}deg`,
          ...enter,
        }}
      >
        {sub.position === 'above' ? subtitleEl : null}
        {boxed ? (
          <div
            style={{
              alignSelf: bg.type === 'band' ? 'stretch' : left ? 'flex-start' : 'center',
              padding: `${pad * 0.6}px ${pad}px`,
              borderRadius: bg.type === 'band' ? 0 : bg.radius,
              backgroundColor: paint(bg.color, palette, {opacity: bg.opacity}),
              boxShadow: boxShadow('soft', palette),
              marginLeft: bg.type === 'band' ? -LAYOUT.side : 0,
              marginRight: bg.type === 'band' ? -LAYOUT.side : 0,
              paddingLeft: bg.type === 'band' ? LAYOUT.side : pad,
              display: 'flex',
              justifyContent: left ? 'flex-start' : 'center',
            }}
          >
            {titleEl}
          </div>
        ) : (
          titleEl
        )}
        {sub.position === 'below' ? subtitleEl : null}
      </div>
    </AbsoluteFill>
  );
};

export const TitleBar: React.FC<{title: string; style: StyleSpec; palette: Palette; frames: number; hidden?: {from: number; to: number}[]}> = ({
  title,
  style,
  palette,
  frames,
  hidden = [],
}) => {
  const frame = useCurrentFrame();
  const b = style.title.bar;
  // hidden 是相对标题条起点的帧段：这些段里淡出
  const away = Math.max(0, ...hidden.map((h) => interpolate(frame, [h.from - 6, h.from, h.to - 1, h.to + 5], [0, 1, 1, 0], clampFrames)));
  const opacity = interpolate(frame, [0, CROSSFADE + 4, frames - 4, frames], [0, 1, 1, 0], clampFrames) * (1 - away);
  const slide = interpolate(frame, [0, CROSSFADE + 4], [-16, 0], clampFrames);
  const bgHex = solid(b.background, palette);
  const text = (
    <div
      style={{
        fontFamily: fontOf(style, 'body'),
        fontSize: b.fontSize,
        fontWeight: b.fontWeight,
        color: paint(b.color, palette, {on: b.style === 'line' ? null : bgHex, text: true}),
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        textShadow: b.style === 'line' ? '0 2px 10px rgba(0, 0, 0, 0.6)' : undefined,
      }}
    >
      {title}
    </div>
  );

  if (b.style === 'tab') {
    // 栏目条：从屏幕左边伸出来的色条，右端带一截第二强调色
    return (
      <div style={{position: 'absolute', left: 0, top: b.y, opacity, translate: `${slide * 2}px 0px`, display: 'flex'}}>
        <div
          style={{
            maxWidth: TEXT_WIDTH,
            padding: `${Math.round(b.fontSize * 0.32)}px 36px ${Math.round(b.fontSize * 0.32)}px ${LAYOUT.side}px`,
            backgroundColor: paint(b.background, palette, {opacity: b.opacity}),
            boxShadow: '0 10px 30px rgba(0, 0, 0, 0.3)',
          }}
        >
          {text}
        </div>
        <div style={{width: 14, backgroundColor: paint(b.accentColor, palette)}} />
      </div>
    );
  }

  if (b.style === 'line') {
    // 细线：靠左一行字，下面一道强调色细线
    return (
      <div style={{position: 'absolute', left: LAYOUT.side, top: b.y, opacity, translate: `0px ${slide}px`, maxWidth: TEXT_WIDTH}}>
        {text}
        <div style={{marginTop: 10, width: 96, height: 3, backgroundColor: paint(b.accentColor, palette)}} />
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: b.y,
        display: 'flex',
        justifyContent: 'center',
        opacity,
        translate: `0px ${slide}px`,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          maxWidth: TEXT_WIDTH,
          padding: `${Math.round(b.fontSize * 0.3)}px 30px ${Math.round(b.fontSize * 0.3)}px 22px`,
          borderRadius: 18,
          backgroundColor: paint(b.background, palette, {opacity: b.opacity}),
        }}
      >
        <div style={{width: 10, height: b.fontSize * 0.95, borderRadius: 5, backgroundColor: paint(b.accentColor, palette), flexShrink: 0}} />
        {text}
      </div>
    </div>
  );
};

export const TitleLayer: React.FC<TitleProps & {aRollFrames: number; headlines?: {startMs: number; endMs: number}[]}> = ({
  title,
  subtitle,
  style,
  palette,
  aRollFrames,
  headlines = [],
}) => {
  const {fps} = useVideoConfig();
  const introFrames = Math.min(msToFrame(style.title.durationMs, fps), aRollFrames);
  const barFrom = Math.max(0, introFrames - CROSSFADE);
  const showBar = style.title.bar.show && aRollFrames - barFrom > fps;
  const hidden = headlines.map((h) => ({from: msToFrame(h.startMs, fps) - barFrom, to: msToFrame(h.endMs, fps) - barFrom}));
  return (
    <>
      <Sequence name="开头大标题" durationInFrames={introFrames} premountFor={fps}>
        <IntroTitle title={title} subtitle={subtitle} style={style} palette={palette} frames={introFrames} />
      </Sequence>
      {showBar ? (
        <Sequence name="顶部标题条" from={barFrom} durationInFrames={aRollFrames - barFrom} premountFor={fps}>
          <TitleBar title={title} style={style} palette={palette} frames={aRollFrames - barFrom} hidden={hidden} />
        </Sequence>
      ) : null}
    </>
  );
};
