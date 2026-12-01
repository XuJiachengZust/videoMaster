// <ARoll> 口播画面：真人口播（粗剪片）铺满竖屏，横屏素材模糊铺底；layouts 段里缩成头像或放进下半屏框，
// 露出主题的背景；punches 段里推近（主题 motion.punchZoom，强调大字出现时用）。调色按主题 grade。
// 画法就是快速模式的 ARollLayer（src/layers/ARoll.tsx），位置和取景按 src/scene.ts 的 frameAt。
import type React from 'react';
import {forwardRef} from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {ARollLayer} from '../src/layers/ARoll.tsx';
import {clampFrames} from '../src/layout.ts';
import {frameAt, type LayoutSpan} from '../src/scene.ts';
import {useLook} from './look.ts';
import {FILL, assetUrl, booleanField, defineElement, textField, useMediaInfo} from './runtime.tsx';

export type ARollProps = {
  // 粗剪片，工程相对路径
  src: string;
  // 版式段：毫秒，从这个元件开始算；段外真人全屏
  layouts?: LayoutSpan[];
  // 推近段：帧，从这个元件开始算
  punches?: {from: number; durationInFrames: number}[];
  muted?: boolean;
  style?: React.CSSProperties;
};

// 进 4 帧、出 6 帧（和 TalkingHead 一样）
export const punchScale = (frame: number, ranges: readonly {from: number; durationInFrames: number}[], amount: number) => {
  if (amount <= 0) return 1;
  let level = 0;
  for (const {from, durationInFrames} of ranges) {
    const end = from + durationInFrames;
    level = Math.max(level, interpolate(frame, [from, from + 4, end - 6, end], [0, 1, 1, 0], clampFrames));
  }
  return 1 + amount * level;
};

const ARollInner = forwardRef<HTMLDivElement, ARollProps>(({src, layouts = [], punches = [], muted = false, style}, ref) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {spec, palette, rest} = useLook({}, style);
  const url = assetUrl(src);
  const info = useMediaInfo(url, 'video');
  if (!info) return null;
  const stage = frameAt(spec, layouts, info, (frame / fps) * 1000);
  const punch = 1 + (punchScale(frame, punches, spec.motion.punchZoom) - 1) * (1 - stage.stage);
  return (
    <div ref={ref} style={{...FILL, ...rest}}>
      <div style={{...FILL, scale: String(punch), transformOrigin: '50% 42%'}}>
        <ARollLayer source={{kind: 'video', url, width: info.width, height: info.height}} style={spec} palette={palette} frame={stage} muted={muted} />
      </div>
    </div>
  );
});

export const ARoll = defineElement({
  name: 'ARoll',
  schema: {
    src: textField('粗剪片路径（相对工程目录，如 ../edit/cut/a-roll.mp4）'),
    muted: booleanField('静音（不要口播原声）'),
  },
  Component: ARollInner,
});
