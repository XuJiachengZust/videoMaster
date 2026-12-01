// 进度标签（props.progress）：一行“01 交付 › 02 权限 › 03 验收”，各自到 atMs 点亮，点亮后一直亮着，刚点亮的那一下放大一点。
// 编号用标签字体（可设等宽）。样子按风格 progress；字多时整行缩小到放得下。
import type React from 'react';
import {Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {textUnits} from '../lib/text.ts';
import {LAYOUT, TEXT_WIDTH, clampFrames, msToFrame} from '../layout.ts';
import {animate, fontOf, paint, solid, type Palette} from '../look.ts';
import type {ResolvedProgress} from '../metadata.ts';
import {progressHeight, progressTop} from '../scene.ts';
import type {StyleSpec} from '../style.ts';

const GAP = 44;

export const ProgressRow: React.FC<{progress: ResolvedProgress; style: StyleSpec; palette: Palette; frames: number}> = ({
  progress,
  style,
  palette,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const p = style.progress;
  // 每个标签的宽约等于（“01 ”+ 字）× 字号 + 左右内边距；放不下就整体缩小字号
  const units = progress.items.reduce((sum, item) => sum + textUnits(item.text) + 1.6, 0);
  const padX = (size: number) => Math.round(size * 0.6);
  const fits = (size: number) => units * size + progress.items.length * padX(size) * 2 + (progress.items.length - 1) * GAP <= TEXT_WIDTH;
  let fontSize = p.fontSize;
  while (fontSize > 18 && !fits(fontSize)) fontSize -= 1;
  const height = progressHeight({...style, progress: {...p, fontSize}});
  const enter = animate(p.enter, style.motion, frame, fps, frames);
  const lit = (index: number) => frame - msToFrame(progress.items[index]!.atMs - progress.startMs, fps);
  const left = p.align === 'left';
  const dimBg = solid(p.background, palette);
  const onBg = solid(p.activeBackground, palette);

  return (
    <div
      style={{
        position: 'absolute',
        left: LAYOUT.side,
        right: LAYOUT.side,
        top: progressTop(style),
        height: progressHeight(style),
        display: 'flex',
        alignItems: 'center',
        justifyContent: left ? 'flex-start' : 'center',
        gap: GAP,
        ...enter,
      }}
    >
      {progress.items.map((item, index) => {
        const since = lit(index);
        const on = interpolate(since, [0, 6], [0, 1], clampFrames);
        const pulse = interpolate(since, [0, 4, 10], [1, 1.12, 1], clampFrames);
        const next = progress.items[index + 1];
        return (
          <div key={index} style={{position: 'relative', display: 'flex', alignItems: 'center'}}>
            <div
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'baseline',
                gap: Math.round(fontSize * 0.35),
                height,
                boxSizing: 'border-box',
                padding: `0 ${padX(fontSize)}px`,
                alignContent: 'center',
                borderRadius: p.radius,
                scale: String(pulse),
                opacity: p.opacity + (1 - p.opacity) * on,
              }}
            >
              <div style={{position: 'absolute', inset: 0, borderRadius: p.radius, backgroundColor: dimBg ?? undefined}} />
              <div style={{position: 'absolute', inset: 0, borderRadius: p.radius, backgroundColor: onBg ?? undefined, opacity: on}} />
              {[false, true].map((active) => (
                // 没点亮和点亮两层叠着，交叉淡入
                <div
                  key={String(active)}
                  style={{
                    position: active ? 'absolute' : 'relative',
                    inset: active ? 0 : undefined,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: Math.round(fontSize * 0.35),
                    height,
                    opacity: active ? on : 1 - on,
                    color: paint(active ? p.activeColor : p.color, palette, {on: active ? onBg : dimBg, text: true}),
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span style={{fontFamily: fontOf(style, 'label'), fontSize: fontSize * 0.86, fontWeight: 800, letterSpacing: 1}}>
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span style={{fontFamily: fontOf(style, 'body'), fontSize, fontWeight: p.fontWeight}}>{item.text}</span>
                </div>
              ))}
            </div>
            {next ? (
              <div
                style={{
                  position: 'absolute',
                  right: -GAP + 10,
                  width: GAP - 20,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: paint(lit(index + 1) >= 0 ? p.activeBackground : p.background, palette, {opacity: lit(index + 1) >= 0 ? 1 : 0.7}),
                }}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export const ProgressLayer: React.FC<{progress: ResolvedProgress | null; style: StyleSpec; palette: Palette; aRollFrames: number}> = ({
  progress,
  style,
  palette,
  aRollFrames,
}) => {
  const {fps} = useVideoConfig();
  if (!progress) return null;
  const from = msToFrame(progress.startMs, fps);
  const frames = Math.min(msToFrame(progress.endMs, fps), aRollFrames) - from;
  if (frames <= 0) return null;
  return (
    <Sequence name="进度标签" from={from} durationInFrames={frames} premountFor={fps}>
      <ProgressRow progress={progress} style={style} palette={palette} frames={frames} />
    </Sequence>
  );
};
