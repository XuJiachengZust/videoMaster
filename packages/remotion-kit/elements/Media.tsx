// 声音和首尾：<Music> 配乐、<Sfx> 音效、<Outro> 片尾卡、<Cover> 封面。
// 画法分别是 src/layers/Sound.tsx 的 MusicTrack、SoundsLayer，src/layers/Outro.tsx 的 Outro，src/Cover.tsx 的 Cover。
import type React from 'react';
import {forwardRef} from 'react';
import {Cover as CoverView} from '../src/Cover.tsx';
import {Outro as OutroView} from '../src/layers/Outro.tsx';
import {MusicTrack, SoundsLayer} from '../src/layers/Sound.tsx';
import type {Resolved} from '../src/metadata.ts';
import {SOUND_NAMES} from '../src/style.ts';
import type {SoundName} from '../src/schema.ts';
import {useLook} from './look.ts';
import {FILL, assetUrl, defineElement, enumField, numberField, overrideSchema, textField, useMediaInfo, useOwnDuration} from './runtime.tsx';

// ---------- 配乐 ----------

export type MusicProps = {
  src: string;
  // 0–1；不写按主题 audio.musicVolume
  volume?: number | undefined;
  style?: React.CSSProperties;
};

// 声音元件没有画面，ref 不用挂
const MusicInner = forwardRef<HTMLDivElement, MusicProps>(({src, volume}, _ref) => {
  const frames = useOwnDuration();
  const {spec} = useLook({}, undefined);
  return <MusicTrack url={assetUrl(src)} volume={volume ?? spec.audio.musicVolume} totalFrames={frames} />;
});

export const Music = defineElement({
  name: 'Music',
  schema: {
    src: textField('音乐文件路径（相对工程目录）'),
    volume: numberField('音量 0–1（空着按主题）', undefined, {min: 0, max: 1, step: 0.01}),
  },
  Component: MusicInner,
});

// ---------- 音效 ----------

export type SfxProps = {
  // 内置音效（pop、whoosh、swish、ding、click、stamp），或 src 自己的音频文件，写一个
  sound?: SoundName | undefined;
  src?: string | undefined;
  // 0–1；不写按主题 audio.sfxVolume
  volume?: number | undefined;
  style?: React.CSSProperties;
};

const SfxInner = forwardRef<HTMLDivElement, SfxProps>(({sound, src, volume}, _ref) => {
  const frames = useOwnDuration();
  const {spec} = useLook({}, undefined);
  const url = src ? assetUrl(src) : undefined;
  return <SoundsLayer events={[{atMs: 0, sound: src ? undefined : (sound ?? 'pop'), url, volume: volume ?? spec.audio.sfxVolume}]} totalFrames={frames} />;
});

export const Sfx = defineElement({
  name: 'Sfx',
  schema: {
    sound: enumField('内置音效（写了 src 时不用）', SOUND_NAMES, 'pop'),
    src: textField('自己的音频文件路径（空着用内置音效）'),
    volume: numberField('音量 0–1（空着按主题）', undefined, {min: 0, max: 1, step: 0.01}),
  },
  Component: SfxInner,
});

// ---------- 片尾 ----------

export type OutroProps = {text: string; account?: string | undefined; style?: React.CSSProperties};

const OutroInner = forwardRef<HTMLDivElement, OutroProps>(({text, account, style}, ref) => {
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.body', color: 'outro.textColor', backgroundColor: 'outro.background'}, style);
  return (
    <div ref={ref} style={{...FILL, ...rest}}>
      <OutroView text={text} name={account || undefined} style={spec} palette={palette} />
    </div>
  );
});

export const Outro = defineElement({
  name: 'Outro',
  schema: {
    text: textField('片尾的一句话', '关注我'),
    account: textField('账号名（空着只显示那句话）'),
    ...overrideSchema({font: '那句话的字体', color: '那句话的字色', background: '底色'}),
  },
  Component: OutroInner,
});

// ---------- 封面 ----------

export type CoverProps = {
  // 底图：口播粗剪片（工程相对路径）的 atMs 那一帧
  src: string;
  atMs?: number | undefined;
  title: string;
  style?: React.CSSProperties;
};

const CoverInner = forwardRef<HTMLDivElement, CoverProps>(({src, atMs = 1000, title, style}, ref) => {
  const {spec, rest} = useLook({fontFamily: 'fonts.title', fontSize: 'cover.fontSize', color: 'cover.color'}, style);
  const url = assetUrl(src);
  const info = useMediaInfo(url, 'video');
  if (!info) return null;
  const resolved: Resolved = {
    aRoll: {url, ...info},
    captions: [],
    highlights: [],
    inserts: [],
    quotes: [],
    cards: [],
    layouts: [],
    progress: null,
    diagrams: [],
    headlines: [],
    music: null,
    sounds: [],
    aRollFrames: 1,
    outroFrames: 0,
    coverAtMs: Math.max(0, Math.min(atMs, info.durationMs - 100)),
  };
  return (
    <div ref={ref} style={{...FILL, ...rest}}>
      <CoverView aRoll={src} captions="" title={title} styleSpec={spec} resolved={resolved} />
    </div>
  );
});

export const Cover = defineElement({
  name: 'Cover',
  schema: {
    src: textField('底图用的口播粗剪片路径（相对工程目录）'),
    atMs: numberField('取第几毫秒的画面', 1000, {min: 0, step: 100}),
    title: textField('封面大字', '封面标题'),
    ...overrideSchema({font: '大字字体', size: '大字最大字号', color: '大字字色'}),
  },
  Component: CoverInner,
});
