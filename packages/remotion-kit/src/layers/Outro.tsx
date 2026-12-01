// 片尾卡：接在口播后面。底色（可渐变）、中间的光、账号名首字头像、@账号名、一句话，都按风格 outro。
import type React from 'react';
import {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'remotion';
import {withAlpha} from '../lib/color.ts';
import {TEXT_WIDTH} from '../layout.ts';
import {animate, fontOf, paint, solid, type Palette} from '../look.ts';
import type {StyleSpec} from '../style.ts';

export const Outro: React.FC<{text: string; name: string | undefined; style: StyleSpec; palette: Palette}> = ({
  text,
  name,
  style,
  palette,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const o = style.outro;
  const account = name?.replace(/^@+/, '').trim();
  const bg = solid(o.background, palette) ?? '#0E0E10';
  const bg2 = solid(o.background2, palette);
  const glow = solid(o.glow, palette);
  const avatarBg = solid(o.avatarColor, palette) ?? '#FFFFFF';
  const at = (delay: number) => animate(o.enter, style.motion, frame - delay, fps);
  const background = [
    glow ? `radial-gradient(circle at 50% 40%, ${withAlpha(glow, 0.34)} 0%, ${withAlpha(glow, 0)} 58%)` : null,
    bg2 ? `linear-gradient(160deg, ${bg} 0%, ${bg2} 100%)` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <AbsoluteFill
      style={{
        backgroundColor: bg,
        background: background || undefined,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 44,
      }}
    >
      {account && o.avatar ? (
        <div
          style={{
            width: 220,
            height: 220,
            borderRadius: 110,
            backgroundColor: avatarBg,
            color: paint('auto', palette, {on: avatarBg}),
            fontFamily: fontOf(style, 'title'),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 110,
            fontWeight: 900,
            boxShadow: `0 0 0 10px ${withAlpha(avatarBg, 0.25)}`,
            ...at(0),
          }}
        >
          {Array.from(account)[0]}
        </div>
      ) : null}
      {account ? (
        <div
          style={{
            fontFamily: fontOf(style, 'title'),
            fontSize: 68,
            fontWeight: 900,
            color: paint(o.nameColor, palette, {on: bg, text: true}),
            ...at(4),
          }}
        >
          @{account}
        </div>
      ) : null}
      {account && !o.avatar ? <div style={{width: 120, height: 3, backgroundColor: paint('accent', palette), ...at(6)}} /> : null}
      <div
        style={{
          maxWidth: TEXT_WIDTH,
          fontFamily: fontOf(style, 'body'),
          fontSize: account ? 54 : 72,
          fontWeight: 800,
          lineHeight: 1.4,
          color: paint(o.textColor, palette, {on: bg, text: true}),
          textAlign: 'center',
          textWrap: 'balance',
          ...at(account ? 9 : 2),
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};
