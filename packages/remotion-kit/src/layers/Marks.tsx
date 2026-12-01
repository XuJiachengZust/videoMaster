// 标注和印章：框选、圈出、虚线缺项框（带问号）、打钩、打叉、锁、印章。样子按风格 marks：
// 框、圈、勾、叉按 marks.drawMs 一笔画出来，虚线框和锁弹出来，印章从大到小砸下来。
// 坐标都是像素，相对所在的图片或字卡；frame 是从标注出现那一刻数起的帧号（小于 0 时不画）。
import type React from 'react';
import {interpolate, spring, useVideoConfig} from 'remotion';
import {textUnits} from '../lib/text.ts';
import {clampFrames, msToFrame} from '../layout.ts';
import {fontOf, paint, type Palette} from '../look.ts';
import type {Tone} from '../schema.ts';
import type {StyleSpec} from '../style.ts';

export type MarkKind = 'box' | 'circle' | 'dashed' | 'check' | 'cross' | 'lock' | 'stamp' | 'highlight' | 'underline' | 'strike';
export type Box = {left: number; top: number; width: number; height: number};

// 打叉、虚线缺项框、删除线默认用警示色；tone 写了就按 tone；荧光笔用 quote.highlight
export const markColor = (style: StyleSpec, palette: Palette, kind: MarkKind, tone: Tone | undefined) => {
  const m = style.marks;
  const alert = tone === 'alert' || (tone === undefined && (kind === 'cross' || kind === 'dashed' || kind === 'strike'));
  if (kind === 'stamp') return paint(tone === 'alert' ? m.alertColor : m.stamp.color, palette);
  if (kind === 'highlight') return paint(tone === 'alert' ? m.alertColor : style.quote.highlight, palette);
  return paint(alert ? m.alertColor : m.color, palette);
};

const drawProgress = (style: StyleSpec, frame: number, fps: number) => {
  const frames = msToFrame(style.marks.drawMs, fps);
  if (frames <= 0) return 1;
  return interpolate(frame, [0, frames], [0, 1], {...clampFrames, easing: (t) => 1 - (1 - t) ** 2});
};

const popIn = (frame: number, fps: number, bounce = 0.5) =>
  spring({frame, fps, durationInFrames: Math.round(fps * 0.4), config: {damping: interpolate(bounce, [0, 1], [200, 9]), stiffness: 200, mass: 0.8}});

// 一笔画出来的路径：pathLength=1，dashoffset 从 1 走到 0
const Stroke: React.FC<{d: string; color: string; width: number; progress: number; start?: number; end?: number}> = ({
  d,
  color,
  width,
  progress,
  start = 0,
  end = 1,
}) => {
  const local = Math.min(1, Math.max(0, (progress - start) / (end - start)));
  if (local <= 0) return null;
  return (
    <path
      d={d}
      pathLength={1}
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray="1 1"
      strokeDashoffset={1 - local}
    />
  );
};

const LockIcon: React.FC<{size: number; color: string}> = ({size, color}) => (
  <svg width={size} height={size} viewBox="0 0 24 24">
    <path d="M7.5 10.5V8a4.5 4.5 0 0 1 9 0v2.5" fill="none" stroke={color} strokeWidth="2.6" strokeLinecap="round" />
    <rect x="4.5" y="10.5" width="15" height="11" rx="2.5" fill={color} />
    <circle cx="12" cy="15.4" r="1.7" fill="rgba(0, 0, 0, 0.45)" />
    <rect x="11.2" y="15.6" width="1.6" height="3.2" rx="0.8" fill="rgba(0, 0, 0, 0.45)" />
  </svg>
);

// 印章第二行小字的大小（相对大字）
const SMALL = 0.42;

export const Stamp: React.FC<{text: string; box: Box; color: string; style: StyleSpec; frame: number; rotate?: number}> = ({
  text,
  box,
  color,
  style,
  frame,
  rotate,
}) => {
  const {fps} = useVideoConfig();
  if (frame < 0) return null;
  const st = style.marks.stamp;
  // 有空格的分两行：前一段是大字，后面一行小字（“拍板 负责人”“草稿 待审核”）
  const [head, ...rest] = text.trim().split(/\s+/);
  const lines = rest.length ? [head!, rest.join(' ')] : [head ?? ''];
  const units = Math.max(textUnits(lines[0]!), textUnits(lines[1] ?? '') * SMALL, 1);
  const fontSize = Math.max(18, Math.min(st.fontSize, (box.width * 0.78) / units, (box.height * 0.7) / (1.15 + (lines.length - 1) * SMALL * 1.15)));
  const border = Math.max(3, Math.round(fontSize * 0.08));
  // 砸下来：前 5 帧从 1.8 倍缩到 1，略微回弹
  const slam = interpolate(frame, [0, 5, 8], [1.8, 0.94, 1], clampFrames);
  const opacity = interpolate(frame, [0, 3], [0, 0.92], clampFrames);
  const settle = spring({frame: frame - 5, fps, durationInFrames: 10, config: {damping: 12, stiffness: 300}});
  return (
    <div
      style={{
        position: 'absolute',
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          rotate: `${rotate ?? st.rotate}deg`,
          scale: String(slam * (frame >= 5 ? 1 + (1 - settle) * 0.02 : 1)),
          opacity,
          border: `${border}px solid ${color}`,
          outline: `${Math.max(2, Math.round(border * 0.5))}px solid ${color}`,
          outlineOffset: Math.round(border * 0.9),
          borderRadius: Math.round(fontSize * 0.18),
          padding: `${Math.round(fontSize * 0.12)}px ${Math.round(fontSize * 0.36)}px`,
          color,
          fontFamily: fontOf(style, 'title'),
          fontSize,
          fontWeight: st.fontWeight,
          lineHeight: 1.15,
          letterSpacing: Math.round(fontSize * 0.08),
          textAlign: 'center',
          whiteSpace: 'nowrap',
        }}
      >
        {lines.map((line, i) => (
          <div key={i} style={i > 0 ? {fontSize: `${SMALL}em`, letterSpacing: '0.1em'} : undefined}>
            {line}
          </div>
        ))}
      </div>
    </div>
  );
};

// 一个标注：kind 和区域；text 是印章的字或虚线框里的字（缺省问号）
export const Mark: React.FC<{
  kind: MarkKind;
  box: Box;
  text?: string | undefined;
  tone?: Tone | undefined;
  style: StyleSpec;
  palette: Palette;
  frame: number;
  // 不按 marks 取色时给（字卡要点的勾和锁用字卡的符号色，免得和卡片底色撞）
  color?: string;
}> = ({kind, box, text, tone, style, palette, frame, color: given}) => {
  const {fps} = useVideoConfig();
  if (frame < 0) return null;
  const color = given ?? markColor(style, palette, kind, tone);
  const width = style.marks.width;
  if (kind === 'stamp') return <Stamp text={text ?? ''} box={box} color={color} style={style} frame={frame} />;
  const progress = drawProgress(style, frame, fps);
  const pad = width / 2 + 2;
  const svg = (children: React.ReactNode, b: Box = box) => (
    <svg
      width={b.width + pad * 2}
      height={b.height + pad * 2}
      viewBox={`${-pad} ${-pad} ${b.width + pad * 2} ${b.height + pad * 2}`}
      style={{position: 'absolute', left: b.left - pad, top: b.top - pad, overflow: 'visible', pointerEvents: 'none'}}
    >
      {children}
    </svg>
  );
  if (kind === 'highlight') {
    // 荧光笔：半透明色块从左往右涂过去
    return (
      <div
        style={{
          position: 'absolute',
          left: box.left,
          top: box.top,
          width: box.width * progress,
          height: box.height,
          backgroundColor: color,
          opacity: 0.42,
          borderRadius: Math.min(8, box.height / 6),
          mixBlendMode: 'multiply',
          pointerEvents: 'none',
        }}
      />
    );
  }
  if (kind === 'underline' || kind === 'strike') {
    // 划线画在区域底边，删除线画在中线，都是从左往右一笔，略带手画的弯
    const y = kind === 'underline' ? box.height : box.height / 2;
    const d = `M 0 ${y} Q ${box.width * 0.5} ${y + (kind === 'underline' ? width * 0.6 : -width * 0.3)} ${box.width} ${y - width * 0.2}`;
    return svg(<Stroke d={d} color={color} width={width} progress={progress} />);
  }
  if (kind === 'box') {
    const r = Math.min(16, box.width / 6, box.height / 6);
    const {width: w, height: h} = box;
    // 从左上角顺时针画一圈
    const d = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
    return svg(<Stroke d={d} color={color} width={width} progress={progress} />);
  }
  if (kind === 'circle') {
    const rx = box.width / 2;
    const ry = box.height / 2;
    // 手画的圈：从左上起笔，顺时针转一圈多一点收尾
    const at = (deg: number, k = 1) => {
      const t = (deg * Math.PI) / 180;
      return `${(rx + rx * k * Math.cos(t)).toFixed(1)} ${(ry + ry * k * Math.sin(t)).toFixed(1)}`;
    };
    const d = `M ${at(-115)} A ${rx} ${ry} 0 1 1 ${at(80)} A ${rx} ${ry} 0 1 1 ${at(-95, 0.97)}`;
    return svg(<Stroke d={d} color={color} width={width} progress={progress} />);
  }
  if (kind === 'dashed') {
    const s = popIn(frame, fps, 0.3);
    const label = text ?? '?';
    const size = Math.min(box.height * 0.62, (box.width * 0.8) / Math.max(textUnits(label), 1));
    return (
      <div style={{position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height, scale: String(0.7 + 0.3 * s), opacity: Math.min(1, s * 1.4)}}>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            boxSizing: 'border-box',
            border: `${width}px dashed ${color}`,
            borderRadius: Math.min(16, box.height / 5),
            backgroundColor: paint(style.marks.alertColor, palette, {opacity: 0.1}),
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color,
            fontFamily: fontOf(style, 'title'),
            fontWeight: 900,
            fontSize: size,
            lineHeight: 1,
          }}
        >
          {label}
        </div>
      </div>
    );
  }
  // 勾、叉、锁画在区域中间，大小按短边
  const side = Math.min(box.width, box.height);
  const square: Box = {left: box.left + (box.width - side) / 2, top: box.top + (box.height - side) / 2, width: side, height: side};
  if (kind === 'lock') {
    const s = popIn(frame, fps, 0.55);
    return (
      <div style={{position: 'absolute', ...square, scale: String(s), opacity: Math.min(1, s * 2), display: 'flex'}}>
        <LockIcon size={side} color={color} />
      </div>
    );
  }
  const k = side / 24;
  const strokeW = Math.max(width, side * 0.12);
  if (kind === 'check') {
    return svg(<Stroke d={`M ${4.5 * k} ${12.5 * k} L ${9.5 * k} ${17.5 * k} L ${19.5 * k} ${6.5 * k}`} color={color} width={strokeW} progress={progress} />, square);
  }
  return svg(
    <>
      <Stroke d={`M ${5.5 * k} ${5.5 * k} L ${18.5 * k} ${18.5 * k}`} color={color} width={strokeW} progress={progress} end={0.5} />
      <Stroke d={`M ${18.5 * k} ${5.5 * k} L ${5.5 * k} ${18.5 * k}`} color={color} width={strokeW} progress={progress} start={0.5} />
    </>,
    square,
  );
};
