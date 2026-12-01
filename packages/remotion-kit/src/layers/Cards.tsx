// 字卡（props.cards）：小标签、大号关键数字、标题、最多 4 条要点（可带打钩、打叉、锁、缺项的标记），可盖印章。
// 样子按风格 cards（标记和印章按 marks）；字号按卡片宽度收，整张卡太高时等比缩小，保证落在资料区里
// （缺省是顶部标题条和字幕区之间；版式段、进度标签、顶部大字会让出地方，见 scene.ts）。
import type React from 'react';
import {Sequence, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {textUnits} from '../lib/text.ts';
import {cardMarkMs, cardStampMs} from '../lib/timing.ts';
import {LAYOUT, captionsTop, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, type Palette} from '../look.ts';
import type {Tone} from '../schema.ts';
import type {Scene} from '../scene.ts';
import type {StyleSpec} from '../style.ts';
import {Mark, Stamp, markColor} from './Marks.tsx';

export type CardItem = {text: string; mark?: 'check' | 'cross' | 'lock' | 'missing' | undefined; atMs?: number | undefined};
export type Card = {
  startMs: number;
  endMs: number;
  label?: string | undefined;
  title?: string | undefined;
  items: CardItem[];
  number?: string | undefined;
  stamp?: {text: string; atMs?: number | undefined; tone?: Tone | undefined} | undefined;
};

// props 里的要点可以直接写一句话
export const normalizeCard = (card: Omit<Card, 'items'> & {items: (string | CardItem)[]}): Card => ({
  ...card,
  items: card.items.map((item) => (typeof item === 'string' ? {text: item} : item)),
});

const fit = (max: number, width: number, units: number) => Math.min(max, Math.floor(width / Math.max(units, 1)));

// bounds：卡片能占的上下范围，缺省是顶部标题条下面到字幕区上面
export type Bounds = {minTop: number; maxBottom: number};

// 要点前要不要留符号的位置：风格给了符号，或要点自己带标记
const bulletRoomOf = (style: StyleSpec, card: Card) =>
  style.cards.bullet === 'none' && !card.items.some((item) => item.mark) ? 0 : style.cards.bullet === 'index' ? 1.7 : 1.4;

// center：卡片垂直中线，缺省按风格 cards.y（给了 bounds 没给 center 时放在 bounds 正中）
export const cardLayout = (style: StyleSpec, card: Card, bounds?: Bounds, center?: number) => {
  const c = style.cards;
  const inner = c.width - c.padding * 2;
  const band = c.header === 'band' && Boolean(card.title);
  const longest = Math.max(0, ...card.items.map((item) => textUnits(item.text) + (item.mark === 'missing' ? 1.6 : 0)));
  const item = fit(c.itemFontSize, inner, longest + bulletRoomOf(style, card));
  const title = fit(c.titleFontSize, inner, textUnits(card.title ?? ''));
  const number = fit(c.numberFontSize, inner, textUnits(card.number ?? '') * 0.62);
  const label = Math.max(24, Math.round(c.titleFontSize * 0.56));
  const gap = Math.round(item * 0.45);
  const height =
    (band ? title * 1.3 + c.padding * 0.9 : 0) +
    c.padding * 2 +
    (card.label ? label * 1.3 + gap * 0.5 : 0) +
    (card.number ? number * 1.05 + gap : 0) +
    (card.title && !band ? title * 1.3 + gap : 0) +
    (card.items.length ? card.items.length * item * 1.4 + (card.items.length - 1) * gap * 0.6 : 0);
  const minTop = bounds?.minTop ?? style.title.bar.y + 110;
  const maxBottom = bounds?.maxBottom ?? captionsTop(style) - 40;
  const scale = Math.min(1, (maxBottom - minTop) / height);
  const shown = height * scale;
  const middle = center ?? (bounds ? (minTop + maxBottom) / 2 : c.y);
  const top = Math.min(Math.max(middle - shown / 2, minTop), maxBottom - shown);
  return {item, title, number, label, gap, band, height, scale, top: top - (height - shown) / 2};
};

// 字卡在资料区里的位置参数：真人全屏且没有让位时照原样（按 cards.y）；否则放进 scene 给的资料区
export const cardPlacement = (scene: Scene, card: Card): {bounds?: Bounds; center?: number} => {
  const area = scene.areaFor(card);
  if (!area.reserved) return {};
  const bounds = {minTop: area.top, maxBottom: area.bottom};
  return scene.modeAt(card.startMs) === 'full' ? {bounds, center: scene.style.cards.y} : {bounds};
};

// 卡片实际占的上沿（强调大字避让用）
export const cardTop = (scene: Scene, card: Card) => {
  const {bounds, center} = cardPlacement(scene, card);
  const layout = cardLayout(scene.style, card, bounds, center);
  return layout.top + (layout.height * (1 - layout.scale)) / 2;
};

const Bullet: React.FC<{kind: StyleSpec['cards']['bullet']; index: number; size: number; color: string; on: string; font: string}> = ({
  kind,
  index,
  size,
  color,
  on,
  font,
}) => {
  if (kind === 'none') return null;
  const box: React.CSSProperties = {width: size, height: size, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center'};
  if (kind === 'index') {
    return (
      <div style={{...box, width: size * 1.3, justifyContent: 'flex-start', fontFamily: font, fontSize: size * 0.72, fontWeight: 800, color, letterSpacing: 1}}>
        {String(index + 1).padStart(2, '0')}
      </div>
    );
  }
  if (kind === 'number') {
    return (
      <div style={{...box, borderRadius: size / 2, backgroundColor: color, color: on, fontSize: size * 0.62, fontWeight: 900, lineHeight: 1}}>
        {index + 1}
      </div>
    );
  }
  if (kind === 'check') {
    return (
      <div style={box}>
        <svg width={size} height={size} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill={color} />
          <path d="M6.5 12.5l3.6 3.6 7.4-8" fill="none" stroke={on} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    );
  }
  return (
    <div style={box}>
      <div style={{width: size * 0.36, height: size * 0.36, borderRadius: size, backgroundColor: color}} />
    </div>
  );
};

// 要点自己的标记，替代符号：勾、叉先是一个空圈，到点画上；锁弹出来；缺项是问号（要点本身画成虚线框）
// 勾和锁用字卡的符号色（cards.bulletColor，和卡片底色配好的），叉和缺项用 marks.alertColor
const ItemMark: React.FC<{item: CardItem; size: number; style: StyleSpec; palette: Palette; frame: number; ring: string; tint: string}> = ({
  item,
  size,
  style,
  palette,
  frame,
  ring,
  tint,
}) => {
  const {fps} = useVideoConfig();
  const box: React.CSSProperties = {position: 'relative', width: size, height: size, flexShrink: 0};
  const area = {left: 0, top: 0, width: size, height: size};
  if (item.mark === 'missing') {
    // 问号弹出来（要点本身由 CardView 画成虚线框）
    const s = frame < 0 ? 0 : spring({frame, fps, durationInFrames: Math.round(fps * 0.4), config: {damping: 10, stiffness: 200}});
    return (
      <div
        style={{
          ...box,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: markColor(style, palette, 'dashed', undefined),
          fontFamily: fontOf(style, 'title'),
          fontWeight: 900,
          fontSize: size * 1.05,
          lineHeight: 1,
          scale: String(s),
        }}
      >
        ?
      </div>
    );
  }
  if (item.mark === 'lock') {
    return (
      <div style={box}>
        <Mark kind="lock" box={area} style={style} palette={palette} frame={frame} color={item.mark === 'lock' ? tint : undefined} />
      </div>
    );
  }
  return (
    <div style={box}>
      <div style={{position: 'absolute', inset: size * 0.06, borderRadius: size, border: `${Math.max(2, size * 0.07)}px solid ${ring}`, opacity: 0.55}} />
      <Mark
        kind={item.mark === 'cross' ? 'cross' : 'check'}
        box={{left: size * 0.12, top: size * 0.12, width: size * 0.76, height: size * 0.76}}
        style={style}
        palette={palette}
        frame={frame}
        color={item.mark === 'check' ? tint : undefined}
      />
    </div>
  );
};

export const CardView: React.FC<{card: Card; style: StyleSpec; palette: Palette; frames: number; bounds?: Bounds; center?: number}> = ({
  card,
  style,
  palette,
  frames,
  bounds,
  center,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const c = style.cards;
  const layout = cardLayout(style, card, bounds, center);
  const bgHex = solid(c.background, palette);
  const enter = animate(c.enter, style.motion, frame, fps, frames);
  const left = c.align === 'left';
  const bandHex = solid('accent', palette);
  const bulletColor = solid(c.bulletColor, palette) ?? '#FFFFFF';
  const itemColor = paint(c.itemColor, palette, {on: bgHex, text: true});
  const stagger = msToFrame(c.itemStaggerMs, fps);
  const itemsStart = Math.round(msToFrame(c.enter.durationMs, fps) * 0.5);
  const itemAnim = {...c.enter, type: c.enter.type === 'none' ? ('none' as const) : c.enter.type === 'wipe' ? ('wipe' as const) : ('rise' as const), exitMs: 0};
  // 标记和印章什么时候画上（lib/timing.ts，自动音效也按它）
  const since = (ms: number) => frame - msToFrame(ms - card.startMs, fps);
  const markFrame = (_item: CardItem, index: number) => since(cardMarkMs(style, card, index));
  const hasMarks = card.items.some((item) => item.mark);
  const labelEl = card.label ? (
    <div
      style={{
        fontFamily: fontOf(style, 'label'),
        fontSize: layout.label,
        fontWeight: 700,
        lineHeight: 1.3,
        letterSpacing: 3,
        // 在强调色横条里时按横条取黑或白，免得和横条同色
        color: layout.band ? paint('auto', palette, {on: bandHex}) : paint(c.labelColor, palette, {on: bgHex, text: true}),
        opacity: layout.band ? 0.85 : 1,
        whiteSpace: 'nowrap',
      }}
    >
      {card.label}
    </div>
  ) : null;

  return (
    <div
      style={{
        position: 'absolute',
        left: Math.round((LAYOUT.width - c.width) / 2),
        top: layout.top,
        width: c.width,
        scale: String(layout.scale),
      }}
    >
      <div style={{rotate: `${c.rotate}deg`, ...enter}}>
        <div
          style={{
            position: 'relative',
            boxSizing: 'border-box',
            borderRadius: c.radius,
            backgroundColor: paint(c.background, palette, {opacity: c.opacity}),
            border: c.border.width > 0 ? `${c.border.width}px solid ${paint(c.border.color, palette)}` : undefined,
            boxShadow: boxShadow(c.shadow, palette),
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {layout.band ? (
            <div
              style={{
                backgroundColor: bandHex ?? undefined,
                padding: `${Math.round(c.padding * 0.45)}px ${c.padding}px`,
                fontFamily: fontOf(style, 'title'),
                fontSize: layout.title,
                fontWeight: 800,
                lineHeight: 1.3,
                color: paint(c.titleColor, palette, {on: bandHex, text: true}),
                textAlign: left ? 'left' : 'center',
                whiteSpace: 'nowrap',
              }}
            >
              {labelEl ? <div style={{fontSize: layout.label, marginBottom: 2}}>{labelEl}</div> : null}
              {card.title}
            </div>
          ) : null}
          <div
            style={{
              padding: c.padding,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              alignItems: left ? 'flex-start' : 'center',
              gap: layout.gap,
            }}
          >
            {labelEl && !layout.band ? <div style={{marginBottom: -layout.gap * 0.5}}>{labelEl}</div> : null}
            {card.number ? (
              <div
                style={{
                  fontFamily: fontOf(style, 'title'),
                  fontSize: layout.number,
                  fontWeight: 900,
                  lineHeight: 1.05,
                  letterSpacing: -2,
                  color: paint(c.numberColor, palette, {on: bgHex, text: true}),
                  whiteSpace: 'nowrap',
                }}
              >
                {card.number}
              </div>
            ) : null}
            {card.title && !layout.band ? (
              <div
                style={{
                  fontFamily: fontOf(style, 'title'),
                  fontSize: layout.title,
                  fontWeight: 800,
                  lineHeight: 1.3,
                  color: paint(c.titleColor, palette, {on: bgHex, text: true}),
                  whiteSpace: 'nowrap',
                }}
              >
                {card.title}
              </div>
            ) : null}
            {card.items.length ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: layout.gap * 0.6, alignItems: left ? 'stretch' : 'center'}}>
                {card.items.map((item, index) => (
                  <div
                    key={index}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: Math.round(layout.item * 0.4),
                      fontFamily: fontOf(style, 'body'),
                      fontSize: layout.item,
                      fontWeight: c.itemWeight,
                      lineHeight: 1.4,
                      color: itemColor,
                      whiteSpace: 'nowrap',
                      ...(stagger > 0 ? animate(itemAnim, style.motion, frame - itemsStart - index * stagger, fps) : {}),
                    }}
                  >
                    {item.mark ? (
                      <ItemMark
                        item={item}
                        size={Math.round(layout.item * 0.95)}
                        style={style}
                        palette={palette}
                        frame={markFrame(item, index)}
                        ring={itemColor}
                        tint={bulletColor}
                      />
                    ) : hasMarks && c.bullet === 'none' ? (
                      <div style={{width: Math.round(layout.item * 0.95), flexShrink: 0}} />
                    ) : (
                      <Bullet
                        kind={c.bullet}
                        index={index}
                        size={Math.round(layout.item * 0.95)}
                        color={bulletColor}
                        on={paint('auto', palette, {on: bulletColor})}
                        font={fontOf(style, 'label')}
                      />
                    )}
                    <span
                      style={
                        item.mark === 'missing'
                          ? {
                              padding: `0 ${Math.round(layout.item * 0.3)}px`,
                              borderRadius: Math.round(layout.item * 0.2),
                              outline: `${Math.max(2, Math.round(style.marks.width * 0.4))}px dashed ${markColor(style, palette, 'dashed', undefined)}`,
                              outlineOffset: 2,
                              opacity: markFrame(item, index) >= 0 ? 0.75 : 1,
                            }
                          : undefined
                      }
                    >
                      {item.text}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          {card.stamp ? (
            <Stamp
              text={card.stamp.text}
              box={{left: c.width * 0.48, top: layout.height * 0.3, width: c.width * 0.48, height: layout.height * 0.6}}
              color={markColor(style, palette, 'stamp', card.stamp.tone)}
              style={style}
              frame={since(cardStampMs(style, card))}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
};

export const CardsLayer: React.FC<{cards: Card[]; scene: Scene; style: StyleSpec; palette: Palette; aRollFrames: number}> = ({
  cards,
  scene,
  style,
  palette,
  aRollFrames,
}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {cards.map((card, index) => {
        const from = msToFrame(card.startMs, fps);
        const frames = Math.min(msToFrame(card.endMs, fps), aRollFrames) - from;
        if (frames <= 0) return null;
        return (
          <Sequence key={index} name={`字卡 ${index + 1}`} from={from} durationInFrames={frames} premountFor={fps}>
            <CardView card={card} style={style} palette={palette} frames={frames} {...cardPlacement(scene, card)} />
          </Sequence>
        );
      })}
    </>
  );
};
