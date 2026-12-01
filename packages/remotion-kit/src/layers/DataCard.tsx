// 数据卡片：小标签、指标名、滚动的大数字、涨跌（箭头加幅度）、对比条（一条一条长出来）、说明和出处。
// 卡片的底、边框、圆角、宽度、标题和小标签的字色、数字颜色、入场按风格 cards，涨跌色、对比条、数字滚动时长按 data。
import type React from 'react';
import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {withAlpha} from '../lib/color.ts';
import {AFFIX_SCALE, changeDirection, changeText, compareText, countNumber, dataCardLayout} from '../lib/data.ts';
import {clampFrames, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, type Palette} from '../look.ts';
import type {Area} from '../scene.ts';
import type {DataCardInput} from '../schema.ts';
import type {StyleSpec} from '../style.ts';

const Arrow: React.FC<{direction: 'up' | 'down' | 'flat'; size: number; color: string}> = ({direction, size, color}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{flexShrink: 0}}>
    {direction === 'flat' ? (
      <rect x="3" y="10" width="18" height="4" rx="2" fill={color} />
    ) : (
      <path d={direction === 'up' ? 'M12 3 L22 19 H2 Z' : 'M12 21 L2 5 H22 Z'} fill={color} strokeLinejoin="round" />
    )}
  </svg>
);

export const DataCardView: React.FC<{card: DataCardInput; style: StyleSpec; palette: Palette; area: Area; frames: number}> = ({card, style, palette, area, frames}) => {
  const frame = useCurrentFrame();
  const {fps, width: canvasWidth} = useVideoConfig();
  const c = style.cards;
  const d = style.data;
  const layout = dataCardLayout(style, card, area);
  const bg = solid(c.background, palette);
  const on = bg ?? '#000000';
  const text = paint(d.textColor, palette, {on, text: true});
  const enter = animate(c.enter, style.motion, frame, fps, frames);
  const inner = layout.width - layout.pad * 2;
  const left = c.align === 'left';
  // 卡片进来一半后数字开始滚，滚完涨跌弹出来，对比条接着一条条长
  const countStart = msToFrame(c.enter.durationMs * 0.4, fps);
  const countFrames = msToFrame(d.countMs, fps);
  const elapsedMs = ((frame - countStart) / fps) * 1000;
  const changeAt = countStart + (card.value ? countFrames : 0);
  const changeIn = spring({frame: frame - changeAt, fps, durationInFrames: Math.round(fps * 0.4), config: {damping: 14, stiffness: 180}});
  const barsAt = changeAt + (card.change ? msToFrame(250, fps) : 0);
  const max = Math.max(1e-9, ...(card.compare ?? []).map((item) => item.value));
  const shown = layout.height * layout.scale;
  const top = area.top + Math.max(0, (area.bottom - area.top - shown) / 2);
  const direction = card.change ? changeDirection(card.change) : 'flat';
  const changeColor = direction === 'up' ? paint(d.upColor, palette) : direction === 'down' ? paint(d.downColor, palette) : text;
  const track = solid(d.barTrack, palette);
  return (
    <div
      style={{
        position: 'absolute',
        left: (canvasWidth - layout.width) / 2,
        top,
        width: layout.width,
        transformOrigin: 'top center',
        scale: String(layout.scale),
        rotate: `${c.rotate}deg`,
        ...enter,
      }}
    >
      <div
        style={{
          boxSizing: 'border-box',
          width: layout.width,
          padding: layout.pad,
          borderRadius: c.radius,
          backgroundColor: bg ? paint(c.background, palette, {opacity: c.opacity}) : undefined,
          border: c.border.width > 0 ? `${c.border.width}px solid ${paint(c.border.color, palette)}` : undefined,
          boxShadow: boxShadow(c.shadow, palette),
          display: 'flex',
          flexDirection: 'column',
          alignItems: left ? 'flex-start' : 'center',
          textAlign: left ? 'left' : 'center',
          gap: Math.round(c.itemFontSize * 0.5),
        }}
      >
        {card.label ? (
          <div style={{fontFamily: fontOf(style, 'label'), fontSize: layout.labelSize, fontWeight: 800, letterSpacing: 2, color: paint(c.labelColor, palette, {on, text: true})}}>
            {card.label}
          </div>
        ) : null}
        {card.title ? (
          <div style={{fontFamily: fontOf(style, 'title'), fontSize: layout.titleSize, fontWeight: 800, lineHeight: 1.3, color: paint(c.titleColor, palette, {on, text: true}), whiteSpace: 'nowrap'}}>
            {card.title}
          </div>
        ) : null}
        {card.value ? (
          <div
            style={{
              fontFamily: fontOf(style, 'title'),
              fontSize: layout.valueSize,
              fontWeight: 900,
              lineHeight: 1.08,
              letterSpacing: -1,
              fontVariantNumeric: 'tabular-nums',
              color: paint(c.numberColor, palette, {on, text: true}),
              whiteSpace: 'nowrap',
            }}
          >
            {card.value.prefix ? <span style={{fontSize: `${AFFIX_SCALE}em`, marginRight: '0.08em'}}>{card.value.prefix}</span> : null}
            {countNumber(card.value, Math.max(0, elapsedMs), d.countMs)}
            {card.value.suffix ? <span style={{fontSize: `${AFFIX_SCALE}em`, marginLeft: '0.08em', letterSpacing: 0}}>{card.value.suffix}</span> : null}
          </div>
        ) : null}
        {card.change ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: Math.round(layout.changeSize * 0.3),
              fontFamily: fontOf(style, 'body'),
              fontSize: layout.changeSize,
              fontWeight: 800,
              color: changeColor,
              padding: `${Math.round(layout.changeSize * 0.2)}px ${Math.round(layout.changeSize * 0.5)}px`,
              borderRadius: 999,
              backgroundColor: changeColor.startsWith('#') ? withAlpha(changeColor, 0.14) : undefined,
              opacity: Math.min(1, changeIn * 1.5),
              scale: String(interpolate(changeIn, [0, 1], [0.6, 1])),
              transformOrigin: left ? 'left center' : 'center',
            }}
          >
            <Arrow direction={direction} size={Math.round(layout.changeSize * 0.8)} color={changeColor} />
            <span>{changeText(card.change)}</span>
            {card.change.label ? <span style={{fontSize: '0.72em', fontWeight: 600, opacity: 0.85}}>{card.change.label}</span> : null}
          </div>
        ) : null}
        {card.compare ? (
          <div style={{alignSelf: 'stretch', display: 'flex', flexDirection: 'column'}}>
            {card.compare.map((item, i) => {
              const grow = interpolate(frame, [barsAt + i * msToFrame(c.itemStaggerMs, fps), barsAt + i * msToFrame(c.itemStaggerMs, fps) + msToFrame(600, fps)], [0, 1], {
                ...clampFrames,
                easing: (t) => 1 - (1 - t) ** 3,
              });
              const barArea = inner - layout.labelColumn - 16;
              const valueRoom = Math.round(layout.rowSize * 4.2);
              const full = Math.max(8, (barArea - valueRoom) * (item.value / max));
              const color = paint(item.highlight ? d.barHighlight : d.barColor, palette);
              return (
                <div key={i} style={{display: 'flex', alignItems: 'center', height: layout.rowHeight, gap: 16}}>
                  <div
                    style={{
                      width: layout.labelColumn,
                      flexShrink: 0,
                      fontFamily: fontOf(style, 'body'),
                      fontSize: layout.rowSize,
                      fontWeight: item.highlight ? 800 : 600,
                      color: text,
                      textAlign: 'right',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    {item.label}
                  </div>
                  <div style={{position: 'relative', width: barArea, height: Math.round(layout.rowSize * 1.15), display: 'flex', alignItems: 'center'}}>
                    {track ? (
                      <div style={{position: 'absolute', left: 0, top: 0, bottom: 0, width: barArea - valueRoom, borderRadius: 999, backgroundColor: paint(d.barTrack, palette, {opacity: 0.12})}} />
                    ) : null}
                    <div style={{position: 'relative', width: full * grow, height: '100%', borderRadius: 999, backgroundColor: color}} />
                    <div
                      style={{
                        position: 'relative',
                        marginLeft: 12,
                        fontFamily: fontOf(style, 'label'),
                        fontSize: layout.rowSize,
                        fontWeight: 800,
                        fontVariantNumeric: 'tabular-nums',
                        color: item.highlight ? paint(d.barHighlight, palette, {on, text: true}) : text,
                        opacity: grow,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {compareText(item, card.unit)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {card.note ? (
          <div style={{fontFamily: fontOf(style, 'body'), fontSize: layout.noteSize, fontWeight: c.itemWeight, lineHeight: 1.5, color: paint(c.itemColor, palette, {on, text: true})}}>{card.note}</div>
        ) : null}
        {card.source ? (
          <div style={{fontFamily: fontOf(style, 'label'), fontSize: layout.sourceSize, lineHeight: 1.4, color: text, opacity: 0.62}}>{card.source}</div>
        ) : null}
      </div>
    </div>
  );
};
