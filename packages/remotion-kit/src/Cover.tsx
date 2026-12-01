// 封面静帧：取粗剪片 cover.atMs 那一帧当底图（按风格 grade 调色），叠封面大字（缺省用 title）。样子按风格 cover。
// 大字块的垂直中线由风格给，范围限制在 3:4 裁切区（y 240–1680）里，平台裁成 3:4 封面也看得全。
import type React from 'react';
import {AbsoluteFill, useVideoConfig} from 'remotion';
import {useKitFonts} from './fonts.ts';
import {splitBalanced, textUnits} from './lib/text.ts';
import {LAYOUT, TEXT_WIDTH, msToFrame} from './layout.ts';
import {ARollLayer} from './layers/ARoll.tsx';
import {StyledText} from './layers/Text.tsx';
import {boxShadow, fontOf, makePalette, paint, solid, strokeExtent, type Palette} from './look.ts';
import type {TalkingHeadProps} from './metadata.ts';
import {resolveStyleSpec} from './resolve-style.ts';
import type {StyleSpec} from './style.ts';

export const CoverText: React.FC<{text: string; style: StyleSpec; palette: Palette}> = ({text, style, palette}) => {
  const cv = style.cover;
  const boxed = cv.background.type === 'box';
  const pad = boxed ? 44 : 0;
  const units = textUnits(text);
  const lines = splitBalanced(text, units <= 6 ? 1 : units <= 12 ? 2 : 3);
  const perLine = Math.max(...lines.map(textUnits));
  const fontSize = Math.min(cv.fontSize, Math.floor((TEXT_WIDTH - pad * 2 - strokeExtent(cv) * 2) / Math.max(perLine, 1)));
  const lineHeight = 1.18;
  const blockHeight = lines.length * fontSize * lineHeight + pad * 1.2;
  const bgHex = boxed ? solid(cv.background.color, palette) : null;
  const left = cv.align === 'left';
  return (
    <div
      style={{
        position: 'absolute',
        left: LAYOUT.side,
        right: LAYOUT.side,
        top: cv.y - blockHeight / 2,
        display: 'flex',
        justifyContent: left ? 'flex-start' : 'center',
        rotate: `${cv.rotate}deg`,
      }}
    >
      <div
        style={{
          padding: boxed ? `${pad * 0.6}px ${pad}px` : 0,
          borderRadius: cv.background.radius,
          backgroundColor: boxed ? paint(cv.background.color, palette, {opacity: cv.background.opacity}) : undefined,
          boxShadow: boxed ? boxShadow('soft', palette) : undefined,
        }}
      >
        <StyledText
          look={cv}
          palette={palette}
          refFontSize={cv.fontSize}
          color={paint(cv.color, palette, {on: bgHex, text: true})}
          style={{
            fontFamily: fontOf(style, 'title'),
            fontSize,
            fontWeight: cv.fontWeight,
            lineHeight,
            textAlign: left ? 'left' : 'center',
            whiteSpace: 'pre',
          }}
        >
          {lines.map((line, index) => (
            <div
              key={index}
              style={
                lines.length > 1 && index === lines.length - 1
                  ? {color: paint(cv.lastLineColor, palette, {on: bgHex, text: true})}
                  : undefined
              }
            >
              {line}
            </div>
          ))}
        </StyledText>
      </div>
    </div>
  );
};

export const Cover: React.FC<TalkingHeadProps> = (props) => {
  const {fps} = useVideoConfig();
  const resolved = props.resolved;
  if (!resolved) {
    throw new Error('缺少 resolved：Cover 要经 calculateMetadata 读素材');
  }
  const style = resolveStyleSpec(props);
  const palette = makePalette(style, props.brand?.color);
  useKitFonts([style.fonts.title]);
  const shade = style.cover.shade;
  return (
    <AbsoluteFill style={{backgroundColor: '#000'}}>
      <ARollLayer
        source={{kind: 'video', url: resolved.aRoll.url, width: resolved.aRoll.width, height: resolved.aRoll.height}}
        style={style}
        palette={palette}
        muted
        trimBefore={msToFrame(resolved.coverAtMs, fps)}
      />
      {shade > 0 ? (
        <AbsoluteFill
          style={{
            background: `linear-gradient(rgba(0, 0, 0, ${shade * 0.6}) 0%, rgba(0, 0, 0, ${shade * 0.15}) 30%, rgba(0, 0, 0, ${shade * 0.4}) 45%, rgba(0, 0, 0, ${shade}) 80%, rgba(0, 0, 0, ${shade * 0.7}) 100%)`,
          }}
        />
      ) : null}
      <CoverText text={props.cover?.title ?? props.title} style={style} palette={palette} />
    </AbsoluteFill>
  );
};
