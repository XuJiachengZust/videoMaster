// 插入的客户材料：full 全屏切换（模糊铺底 + 完整画面，图片缓慢推近），pip 画中画卡片（字幕上方；头像、分屏版式里放大到资料区中间）。
// 转场、推近幅度、说明文字、出处小字、卡片边框（整圈或四角括角）都按风格 inserts；图上的标注按 marks。
// 插入视频一律静音，口播声音不断。
import {Video} from '@remotion/media';
import type React from 'react';
import {AbsoluteFill, CanvasImage, Easing, Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {annotationMs} from '../lib/timing.ts';
import {LAYOUT, captionsTop, clampFrames, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, type Palette} from '../look.ts';
import type {ResolvedInsert} from '../metadata.ts';
import type {Area, Scene} from '../scene.ts';
import type {LayoutMode} from '../schema.ts';
import type {StyleSpec} from '../style.ts';
import {ImageBackdrop, VideoWithBackdrop} from './Backdrop.tsx';
import {Mark, type Box} from './Marks.tsx';

// 第 index 个标注从出现起的帧号（没写 atMs 的按 lib/timing.ts 排）
const annotationFrame = (insert: ResolvedInsert, index: number, frame: number, fps: number) =>
  frame - msToFrame(annotationMs(insert, index) - insert.startMs, fps);

// 标注叠在素材画面上：box 是素材画面（显示出来的那块）在容器里的位置
const Annotations: React.FC<{insert: ResolvedInsert; box: Box; style: StyleSpec; palette: Palette; frame: number}> = ({
  insert,
  box,
  style,
  palette,
  frame,
}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {insert.annotations.map((a, i) => (
        <Mark
          key={i}
          kind={a.type}
          box={{left: box.left + a.x * box.width, top: box.top + a.y * box.height, width: a.w * box.width, height: a.h * box.height}}
          text={a.text}
          tone={a.tone}
          style={style}
          palette={palette}
          frame={annotationFrame(insert, i, frame, fps)}
        />
      ))}
    </>
  );
};

// 出处小字：标签字体，半透明底（画中画在卡片下面，全屏在说明文字上面）
export const SourceTag: React.FC<{text: string; style: StyleSpec; palette: Palette; css?: React.CSSProperties}> = ({text, style, palette, css}) => {
  const src = style.inserts.source;
  const bg = solid(src.background, palette);
  return (
    <div
      style={{
        fontFamily: fontOf(style, 'label'),
        fontSize: src.fontSize,
        fontWeight: 600,
        lineHeight: 1.3,
        letterSpacing: 0.5,
        color: paint(src.color, palette, {on: bg, text: true}),
        backgroundColor: bg ? paint(src.background, palette, {opacity: 0.78}) : undefined,
        padding: bg ? `${Math.round(src.fontSize * 0.25)}px ${Math.round(src.fontSize * 0.5)}px` : 0,
        borderRadius: 8,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        textShadow: bg ? undefined : '0 2px 8px rgba(0, 0, 0, 0.7)',
        ...css,
      }}
    >
      {text}
    </div>
  );
};

const Media: React.FC<{insert: ResolvedInsert; fit: 'cover' | 'contain'; width: number; height: number; style?: React.CSSProperties}> = ({
  insert,
  fit,
  width,
  height,
  style,
}) => {
  const base: React.CSSProperties = {position: 'absolute', left: 0, top: 0, width, height, ...style};
  if (insert.kind === 'image') {
    return <CanvasImage src={insert.url} crossOrigin="anonymous" width={width} height={height} fit={fit} style={base} />;
  }
  return <Video src={insert.url} muted objectFit={fit} style={base} />;
};

// 全屏插入的转场：返回整层的样式和白闪的不透明度
const transition = (style: StyleSpec, frame: number, frames: number, fps: number) => {
  const tr = style.inserts.transition;
  const d = Math.max(1, Math.min(msToFrame(tr.durationMs, fps), Math.floor(frames / 2)));
  const inP = interpolate(frame, [0, d], [0, 1], {...clampFrames, easing: Easing.out(Easing.cubic)});
  const outP = interpolate(frame, [frames - d, frames], [1, 0], {...clampFrames, easing: Easing.in(Easing.cubic)});
  const k = style.motion.intensity;
  switch (tr.type) {
    case 'cut':
      return {layer: {}, flash: 0};
    case 'zoom':
      return {layer: {opacity: Math.min(inP, outP), scale: String(interpolate(inP, [0, 1], [1 + 0.15 * k, 1]))}, flash: 0};
    case 'slide':
      return {layer: {translate: `${((1 - inP) * LAYOUT.width).toFixed(1)}px 0px`, opacity: outP}, flash: 0};
    case 'flash':
      return {
        layer: {scale: String(interpolate(inP, [0, 1], [1 + 0.08 * k, 1])), opacity: outP},
        flash: interpolate(frame, [0, d * 0.35, d], [0.95, 0.6, 0], clampFrames),
      };
    case 'fade':
    default:
      return {layer: {opacity: Math.min(inP, outP)}, flash: 0};
  }
};

const InsertCaption: React.FC<{text: string; style: StyleSpec; palette: Palette}> = ({text, style, palette}) => {
  const c = style.inserts.caption;
  const bg = solid(c.background, palette);
  return (
    <div
      style={{
        fontFamily: fontOf(style, 'body'),
        fontSize: c.fontSize,
        fontWeight: 800,
        color: paint(c.color, palette, {on: bg, text: true}),
        backgroundColor: bg ?? undefined,
        padding: `${Math.round(c.fontSize * 0.28)}px ${Math.round(c.fontSize * 0.75)}px`,
        borderRadius: 999,
        maxWidth: LAYOUT.captionWidth,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        textShadow: bg ? undefined : '0 2px 10px rgba(0, 0, 0, 0.6)',
        boxShadow: bg ? '0 10px 30px rgba(0, 0, 0, 0.35)' : undefined,
      }}
    >
      {text}
    </div>
  );
};

const FullInsert: React.FC<{insert: ResolvedInsert; frames: number; style: StyleSpec; palette: Palette}> = ({
  insert,
  frames,
  style,
  palette,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {width, height} = LAYOUT;
  const {layer, flash} = transition(style, frame, frames, fps);
  const zoom = style.inserts.imageZoom;
  const captionHeight = style.inserts.caption.fontSize * 1.9;
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{backgroundColor: '#000', ...layer}}>
        {insert.kind === 'image' ? (
          <>
            <ImageBackdrop url={insert.url} />
            <AbsoluteFill style={{scale: String(interpolate(frame, [0, frames], [1, 1 + zoom], clampFrames))}}>
              <Media insert={insert} fit="contain" width={width} height={height} />
              <Annotations insert={insert} box={containRect(insert)} style={style} palette={palette} frame={frame} />
            </AbsoluteFill>
          </>
        ) : (
          <VideoWithBackdrop url={insert.url} width={insert.width} height={insert.height} muted style={{left: 0, top: 0, width, height}} />
        )}
        {insert.source ? (
          <div
            style={{
              position: 'absolute',
              left: LAYOUT.side,
              maxWidth: LAYOUT.captionWidth,
              top: captionsTop(style) - 30 - (insert.caption ? captionHeight + 20 : 0) - style.inserts.source.fontSize * 1.9,
              display: 'flex',
            }}
          >
            <SourceTag text={insert.source} style={style} palette={palette} />
          </div>
        ) : null}
        {insert.caption ? (
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: captionsTop(style) - 30 - captionHeight,
              display: 'flex',
              justifyContent: 'center',
            }}
          >
            <InsertCaption text={insert.caption} style={style} palette={palette} />
          </div>
        ) : null}
      </AbsoluteFill>
      {flash > 0 ? <AbsoluteFill style={{backgroundColor: '#FFFFFF', opacity: flash}} /> : null}
    </AbsoluteFill>
  );
};

// 全屏插入的图片按 contain 放进画面后占的那块
const containRect = (insert: {width: number; height: number}): Box => {
  const scale = Math.min(LAYOUT.width / insert.width, LAYOUT.height / insert.height);
  const width = insert.width * scale;
  const height = insert.height * scale;
  return {left: (LAYOUT.width - width) / 2, top: (LAYOUT.height - height) / 2, width, height};
};

// 卡片边框占的宽度：四角括角画在卡片外面，不占
const borderOf = (style: StyleSpec) => (style.inserts.pip.frame === 'border' ? style.inserts.pip.borderWidth : 0);

// 画中画卡片：最大 840×600，按素材比例缩，水平居中，下沿在字幕区上方。
// place 给了资料区（版式段、进度标签、顶部大字让了位）时放进资料区：真人全屏时贴着资料区下沿，
// 头像、分屏版式时最大 960 宽、可以占满资料区的高，放在资料区正中
// 出处小字放在卡片下面，卡片给它让出这么高
export const sourceRoom = (style: StyleSpec, insert: {source?: string | undefined}) =>
  insert.source ? Math.round(Math.min(style.inserts.source.fontSize, 30) * 1.9) + 12 : 0;

export const pipCardRect = (
  style: StyleSpec,
  insert: {width: number; height: number; source?: string | undefined},
  place?: {area: Area & {reserved: boolean}; mode: LayoutMode},
) => {
  const border = borderOf(style);
  const below = sourceRoom(style, insert);
  if (place?.area.reserved) {
    const {area, mode} = place;
    const full = mode === 'full';
    const room = area.bottom - area.top - below;
    const scaleToFit = Math.min((full ? 840 : 960) / insert.width, (full ? Math.min(600, room) : room) / insert.height);
    const width = Math.round(insert.width * scaleToFit) + border * 2;
    const height = Math.round(insert.height * scaleToFit) + border * 2;
    const top = full ? area.bottom - below - height : Math.round(area.top + (room - height) / 2);
    return {left: Math.round((LAYOUT.width - width) / 2), top, width, height};
  }
  const bottom = Math.min(LAYOUT.pipBottom, captionsTop(style) - 40) - below;
  const maxH = Math.min(600, bottom - (style.title.bar.y + 120));
  const scaleToFit = Math.min(840 / insert.width, maxH / insert.height);
  const width = Math.round(insert.width * scaleToFit) + border * 2;
  const height = Math.round(insert.height * scaleToFit) + border * 2;
  return {left: Math.round((LAYOUT.width - width) / 2), top: bottom - height, width, height};
};

export const pipPlace = (scene: Scene, insert: {startMs: number; endMs: number}) => ({area: scene.areaFor(insert), mode: scene.modeAt(insert.startMs)});

// 四角括角：画在卡片外面一圈
const Corners: React.FC<{width: number; height: number; color: string; thickness: number}> = ({width, height, color, thickness}) => {
  const len = Math.min(64, Math.max(28, Math.min(width, height) * 0.12));
  const off = thickness + 8;
  const corner = (h: 'left' | 'right', v: 'top' | 'bottom'): React.CSSProperties => ({
    position: 'absolute',
    [h]: -off,
    [v]: -off,
    width: len,
    height: len,
    [`border${v === 'top' ? 'Top' : 'Bottom'}`]: `${thickness}px solid ${color}`,
    [`border${h === 'left' ? 'Left' : 'Right'}`]: `${thickness}px solid ${color}`,
  });
  return (
    <>
      <div style={corner('left', 'top')} />
      <div style={corner('right', 'top')} />
      <div style={corner('left', 'bottom')} />
      <div style={corner('right', 'bottom')} />
    </>
  );
};

const PipInsert: React.FC<{insert: ResolvedInsert; frames: number; style: StyleSpec; palette: Palette; scene: Scene}> = ({
  insert,
  frames,
  style,
  palette,
  scene,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const pip = style.inserts.pip;
  const card = pipCardRect(style, insert, pipPlace(scene, insert));
  const border = borderOf(style);
  const enterType = style.inserts.transition.type === 'slide' ? 'slide' : style.motion.intensity >= 1 ? 'bounce' : 'pop';
  const enter = animate(
    {type: enterType, durationMs: Math.max(300, style.inserts.transition.durationMs * 1.5), bounce: Math.min(0.6, style.motion.intensity * 0.35), exitMs: 200},
    style.motion,
    frame,
    fps,
    frames,
  );
  return (
    <div
      style={{
        position: 'absolute',
        left: card.left,
        top: card.top,
        width: card.width,
        height: card.height,
        rotate: `${pip.rotate}deg`,
        ...enter,
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          boxSizing: 'border-box',
          border: border > 0 ? `${border}px solid ${paint(pip.borderColor, palette)}` : undefined,
          borderRadius: pip.radius,
          overflow: 'hidden',
          backgroundColor: '#000',
          boxShadow: boxShadow(pip.shadow, palette),
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            scale:
              insert.kind === 'image'
                ? String(interpolate(frame, [0, frames], [1, 1 + style.inserts.imageZoom * 0.6], {...clampFrames, easing: Easing.inOut(Easing.quad)}))
                : undefined,
          }}
        >
          <Media insert={insert} fit="cover" width={card.width - border * 2} height={card.height - border * 2} />
          <Annotations
            insert={insert}
            box={{left: 0, top: 0, width: card.width - border * 2, height: card.height - border * 2}}
            style={style}
            palette={palette}
            frame={frame}
          />
        </div>

        {insert.caption ? (
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              padding: '48px 24px 18px',
              background: 'linear-gradient(rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.78))',
              color: '#fff',
              fontFamily: fontOf(style, 'body'),
              fontSize: Math.min(40, style.inserts.caption.fontSize),
              fontWeight: 700,
              textAlign: 'center',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {insert.caption}
          </div>
        ) : null}
      </div>
      {insert.source ? (
        // 出处小字在卡片下面，左对齐（四角括角时让开括角）
        <div style={{position: 'absolute', left: pip.frame === 'corners' ? -4 : 0, top: card.height + 12 + (pip.frame === 'corners' ? 8 : 0), maxWidth: Math.max(card.width, 600), display: 'flex'}}>
          <SourceTag text={insert.source} style={style} palette={palette} css={{fontSize: Math.min(style.inserts.source.fontSize, 30)}} />
        </div>
      ) : null}
      {pip.frame === 'corners' ? (
        <Corners width={card.width} height={card.height} color={paint(pip.borderColor, palette)} thickness={Math.max(3, pip.borderWidth)} />
      ) : null}
    </div>
  );
};

export const InsertsLayer: React.FC<{inserts: ResolvedInsert[]; scene: Scene; style: StyleSpec; palette: Palette}> = ({inserts, scene, style, palette}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {inserts.map((insert, index) => {
        const from = msToFrame(insert.startMs, fps);
        const frames = msToFrame(insert.endMs, fps) - from;
        if (frames <= 0) return null;
        return (
          <Sequence
            key={index}
            name={`插入 ${index + 1}（${insert.mode === 'full' ? '全屏' : '画中画'}）`}
            from={from}
            durationInFrames={frames}
            premountFor={fps}
          >
            {insert.mode === 'full' ? (
              <FullInsert insert={insert} frames={frames} style={style} palette={palette} />
            ) : (
              <PipInsert insert={insert} frames={frames} style={style} palette={palette} scene={scene} />
            )}
          </Sequence>
        );
      })}
    </>
  );
};
