// <Insert> 插图／画中画：客户的图片或视频。mode full 全屏切换（模糊铺底，图片缓慢推近），pip 画中画卡片。
// 可带说明文字、出处小字和图上的标注（框、圈、虚线框、勾、叉、锁、印章）。插入的视频一律静音。
// 画法就是快速模式的 InsertsLayer（src/layers/Inserts.tsx）；画中画的 area、stage 是展开参数时按版式等算好的让位结果。
import type React from 'react';
import {forwardRef} from 'react';
import {useVideoConfig} from 'remotion';
import {assetKind} from '../src/lib/assets.ts';
import {LAYOUT} from '../src/layout.ts';
import {InsertsLayer, pipCardRect, sourceRoom} from '../src/layers/Inserts.tsx';
import type {ResolvedInsert} from '../src/metadata.ts';
import type {Annotation, LayoutMode} from '../src/schema.ts';
import type {Scene} from '../src/scene.ts';
import type {StyleSpec} from '../src/style.ts';
import {useLook} from './look.ts';
import {ElementRoot, FULL, assetUrl, defineElement, enumField, textField, useMediaInfo, useOwnDuration} from './runtime.tsx';

export type InsertProps = {
  // 图片或视频，工程相对路径
  src: string;
  mode?: 'full' | 'pip';
  caption?: string | undefined;
  source?: string | undefined;
  // 标注：x、y、w、h 按占图宽高的比例；atMs 从这张图出现算起
  annotations?: Annotation[];
  // 画中画能占的上下范围（像素），不写放在字幕区上方
  area?: {top: number; bottom: number} | undefined;
  // 画中画出现时真人画面的版式（头像、分屏时画中画放大到资料区中间）
  stage?: LayoutMode | undefined;
  style?: React.CSSProperties;
};

// InsertsLayer 要一个 scene：这里只回答这一张图的让位结果
export const fixedScene = (spec: StyleSpec, area: {top: number; bottom: number} | undefined, stage: LayoutMode): Scene => ({
  style: spec,
  layouts: [],
  modeAt: () => stage,
  areaFor: () => (area ? {...area, reserved: true} : {top: 0, bottom: LAYOUT.height, reserved: false}),
});

const InsertInner = forwardRef<HTMLDivElement, InsertProps>(
  ({src, mode = 'full', caption, source, annotations = [], area, stage = 'full', style}, ref) => {
    const {fps} = useVideoConfig();
    const frames = useOwnDuration();
    const {spec, palette, rest} = useLook({}, style);
    const url = assetUrl(src);
    const kind = assetKind(src) === 'video' ? 'video' : 'image';
    const info = useMediaInfo(url, kind);
    if (!info) return null;
    const insert: ResolvedInsert = {
      url,
      kind,
      width: info.width,
      height: info.height,
      startMs: 0,
      // 换回帧正好是这个元件的时长
      endMs: (frames / fps) * 1000,
      mode,
      caption: caption || undefined,
      source: source || undefined,
      annotations,
    };
    const scene = fixedScene(spec, area, stage);
    let box = FULL;
    if (mode === 'pip') {
      const rect = pipCardRect(spec, insert, {area: scene.areaFor(insert), mode: stage});
      box = {left: rect.left, top: rect.top, width: rect.width, height: rect.height + sourceRoom(spec, insert)};
    }
    return (
      <ElementRoot ref={ref} box={box} style={rest}>
        <InsertsLayer inserts={[insert]} scene={scene} style={spec} palette={palette} />
      </ElementRoot>
    );
  },
);

export const Insert = defineElement({
  name: 'Insert',
  schema: {
    src: textField('图片或视频路径（相对工程目录，如 assets/截图.png）'),
    mode: enumField('插入方式：full 全屏切换，pip 画中画', ['full', 'pip'] as const, 'full'),
    caption: textField('说明文字（空着不显示）'),
    source: textField('出处小字（空着不显示）'),
  },
  Component: InsertInner,
});
