// 口播画面。竖屏（比 3:4 更窄）直接铺满；横屏或方形时，同一画面模糊放大铺底，原画面居中。
// 有版式段（props.layouts）时，真人画面从全屏变成头像或下半屏框（位置和取景由 scene.ts 的 frameAt 算），
// 露出风格的背景（stage.background）。调色（风格 grade）只调真人画面。预览图的底图是图片时也走这里。
import {Video} from '@remotion/media';
import type React from 'react';
import {useCallback, useRef} from 'react';
import {AbsoluteFill, CanvasImage} from 'remotion';
import {withAlpha} from '../lib/color.ts';
import {LAYOUT} from '../layout.ts';
import {boxShadow, paint, solid, type Palette} from '../look.ts';
import {coverPlacement, isWide, modeFrame, type Frame} from '../scene.ts';
import type {StyleSpec} from '../style.ts';
import {BACKDROP_STYLE, ImageBackdrop, drawCover} from './Backdrop.tsx';

export {isWide};

export type ARollSource = {kind: 'video' | 'image'; url: string; width: number; height: number};

type Props = {
  source: ARollSource;
  style: StyleSpec;
  palette: Palette;
  muted?: boolean;
  trimBefore?: number;
  // 版式里的位置；不给就是全屏
  frame?: Frame;
};

// 调色：亮度、对比度、饱和度用 CSS filter（都是 1 时不加）
export const gradeFilter = (grade: StyleSpec['grade']): string | undefined => {
  const parts: string[] = [];
  if (grade.brightness !== 1) parts.push(`brightness(${grade.brightness})`);
  if (grade.contrast !== 1) parts.push(`contrast(${grade.contrast})`);
  if (grade.saturation !== 1) parts.push(`saturate(${grade.saturation})`);
  return parts.length ? parts.join(' ') : undefined;
};

// 暗角和色调叠在画面上
export const GradeOverlay: React.FC<{grade: StyleSpec['grade']; palette: Palette}> = ({grade, palette}) => {
  const tint = solid(grade.tint, palette);
  return (
    <>
      {tint && grade.tintOpacity > 0 ? (
        <AbsoluteFill style={{backgroundColor: tint, opacity: grade.tintOpacity, mixBlendMode: 'soft-light'}} />
      ) : null}
      {grade.vignette > 0 ? (
        <AbsoluteFill
          style={{
            background: `radial-gradient(ellipse 75% 65% at 50% 45%, rgba(0, 0, 0, 0) 40%, rgba(0, 0, 0, ${(grade.vignette * 0.85).toFixed(3)}) 100%)`,
          }}
        />
      ) : null}
    </>
  );
};

// 版式段里露出的背景：底色（可渐变）+ 网格或点阵 + 中间偏上的一团光
export const StageBackground: React.FC<{style: StyleSpec; palette: Palette; opacity?: number}> = ({style, palette, opacity = 1}) => {
  const bg = style.stage.background;
  const base = solid(bg.color, palette) ?? '#0B0D12';
  const base2 = solid(bg.color2, palette);
  const line = solid(bg.lineColor, palette);
  const glow = solid(bg.glow, palette);
  const layers: string[] = [];
  const sizes: string[] = [];
  const positions: string[] = [];
  if (glow) {
    layers.push(`radial-gradient(circle at 50% 36%, ${withAlpha(glow, 0.5)} 0%, ${withAlpha(glow, 0)} 52%)`);
    sizes.push('100% 100%');
    positions.push('0 0');
  }
  if (line && bg.lineOpacity > 0) {
    const c = withAlpha(line, bg.lineOpacity);
    // 网格以画面中线对齐
    const offset = `${(LAYOUT.width / 2) % bg.size}px ${(LAYOUT.height / 2) % bg.size}px`;
    if (bg.type === 'grid') {
      layers.push(`linear-gradient(${c} 2px, transparent 2px)`, `linear-gradient(90deg, ${c} 2px, transparent 2px)`);
      sizes.push(`${bg.size}px ${bg.size}px`, `${bg.size}px ${bg.size}px`);
      positions.push(offset, offset);
    } else if (bg.type === 'dots') {
      layers.push(`radial-gradient(circle, ${c} 3px, transparent 3.5px)`);
      sizes.push(`${bg.size}px ${bg.size}px`);
      positions.push(offset);
    }
  }
  layers.push(`linear-gradient(180deg, ${base} 0%, ${base2 ?? base} 100%)`);
  sizes.push('100% 100%');
  positions.push('0 0');
  return (
    <AbsoluteFill
      style={{
        backgroundColor: base,
        backgroundImage: layers.join(', '),
        backgroundSize: sizes.join(', '),
        backgroundPosition: positions.join(', '),
        opacity,
      }}
    />
  );
};

export const ARollLayer: React.FC<Props> = ({source, style, palette, muted = false, trimBefore, frame}) => {
  const backdrop = useRef<HTMLCanvasElement>(null);
  const wide = isWide(source.width, source.height);
  const onVideoFrame = useCallback(
    (image: CanvasImageSource) => drawCover(backdrop.current, image, source.width, source.height),
    [source.width, source.height],
  );
  const f = frame ?? modeFrame(style, 'full', source);
  const place = coverPlacement(f.rect, source, f.zoom, f.focusX, f.focusY);
  const filter = gradeFilter(style.grade);
  const look = f.look ? style.stage[f.look] : null;
  const media: React.CSSProperties = {position: 'absolute', left: place.left, top: place.top, width: place.width, height: place.height, filter};
  return (
    <AbsoluteFill>
      {wide && f.stage < 1 ? (
        source.kind === 'video' ? (
          <canvas ref={backdrop} width={108} height={192} style={{...BACKDROP_STYLE, opacity: 1 - f.stage}} />
        ) : (
          <AbsoluteFill style={{opacity: 1 - f.stage}}>
            <ImageBackdrop url={source.url} />
          </AbsoluteFill>
        )
      ) : null}
      {f.stage > 0 ? <StageBackground style={style} palette={palette} opacity={Math.min(1, f.stage * 1.5)} /> : null}
      <div
        style={{
          position: 'absolute',
          left: f.rect.left,
          top: f.rect.top,
          width: f.rect.width,
          height: f.rect.height,
          borderRadius: f.radius,
          overflow: 'hidden',
          backgroundColor: '#000',
          boxShadow: look ? boxShadow(look.shadow, palette) : wide ? '0 0 60px rgba(0, 0, 0, 0.35)' : undefined,
        }}
      >
        {source.kind === 'video' ? (
          <Video
            name="口播"
            src={source.url}
            muted={muted}
            trimBefore={trimBefore}
            objectFit="fill"
            onVideoFrame={wide ? onVideoFrame : undefined}
            style={media}
          />
        ) : (
          <CanvasImage
            src={source.url}
            crossOrigin="anonymous"
            width={Math.round(place.width)}
            height={Math.round(place.height)}
            fit="fill"
            style={media}
          />
        )}
        <GradeOverlay grade={style.grade} palette={palette} />
      </div>
      {look && f.borderWidth > 0.5 ? (
        <div
          style={{
            position: 'absolute',
            left: f.rect.left,
            top: f.rect.top,
            width: f.rect.width,
            height: f.rect.height,
            boxSizing: 'border-box',
            borderRadius: f.radius,
            border: `${f.borderWidth.toFixed(2)}px solid ${paint(look.border.color, palette)}`,
          }}
        />
      ) : null}
    </AbsoluteFill>
  );
};
