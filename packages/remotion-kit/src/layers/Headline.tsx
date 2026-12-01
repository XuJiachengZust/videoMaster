// 顶部大字（props.headlines）：一两行，第一行用 headline.color，最后一行用 headline.lastLineColor（白字一行＋红字一行），
// 停到 endMs（没写就到口播结束）。出现时顶部标题条收起（TitleLayer 按 headlines 让开）。样子按风格 headline。
import type React from 'react';
import {AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig} from 'remotion';
import {LAYOUT, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, type Palette} from '../look.ts';
import {headlineLayout, type HeadlineSpan} from '../scene.ts';
import type {StyleSpec} from '../style.ts';
import {StyledText} from './Text.tsx';

export const HeadlineBlock: React.FC<{lines: string[]; style: StyleSpec; palette: Palette; frames: number}> = ({lines, style, palette, frames}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const h = style.headline;
  const layout = headlineLayout(style, lines);
  const bg = h.background;
  const bgHex = bg.type === 'box' ? solid(bg.color, palette) : null;
  const left = h.align === 'left';
  const enter = (delay: number) => animate(h.enter, style.motion, frame - delay, fps, frames - delay);
  return (
    <AbsoluteFill>
      {bg.type === 'shade' ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            height: layout.bottom + 240,
            background: `linear-gradient(${paint(bg.color, palette, {opacity: bg.opacity})} 55%, rgba(0, 0, 0, 0))`,
            opacity: enter(0).opacity,
          }}
        />
      ) : null}
      <div
        style={{
          position: 'absolute',
          left: LAYOUT.side,
          right: LAYOUT.side,
          top: h.y,
          display: 'flex',
          justifyContent: left ? 'flex-start' : 'center',
        }}
      >
        <div
          style={{
            padding: bgHex ? `${layout.pad * 0.6}px ${layout.pad}px` : 0,
            borderRadius: 16,
            backgroundColor: bgHex ? paint(bg.color, palette, {opacity: bg.opacity}) : undefined,
            boxShadow: bgHex ? boxShadow('soft', palette) : undefined,
            ...(bgHex ? enter(0) : {}),
          }}
        >
          {lines.map((line, i) => (
            // 一行一行出来，第二行晚 5 帧
            <div key={i} style={bgHex ? undefined : enter(i * 5)}>
              <StyledText
                look={h}
                palette={palette}
                refFontSize={h.fontSize}
                color={paint(i === lines.length - 1 && lines.length > 1 ? h.lastLineColor : h.color, palette, {on: bgHex, text: true})}
                style={{
                  fontFamily: fontOf(style, 'title'),
                  fontSize: layout.fontSize,
                  fontWeight: h.fontWeight,
                  lineHeight: layout.lineHeight,
                  textAlign: left ? 'left' : 'center',
                  whiteSpace: 'pre',
                  ...(bgHex ? enter(i * 5) : {}),
                }}
              >
                {line}
              </StyledText>
            </div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const HeadlinesLayer: React.FC<{headlines: HeadlineSpan[]; style: StyleSpec; palette: Palette; aRollFrames: number}> = ({
  headlines,
  style,
  palette,
  aRollFrames,
}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {headlines.map((headline, index) => {
        const from = msToFrame(headline.startMs, fps);
        const frames = Math.min(msToFrame(headline.endMs, fps), aRollFrames) - from;
        if (frames <= 0) return null;
        return (
          <Sequence key={index} name={`顶部大字：${headline.lines.join('／')}`} from={from} durationInFrames={frames} premountFor={fps}>
            <HeadlineBlock lines={headline.lines} style={style} palette={palette} frames={frames} />
          </Sequence>
        );
      })}
    </>
  );
};
