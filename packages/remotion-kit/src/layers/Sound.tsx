// 声音：配乐（props.music，循环，开头淡入、结尾淡出，音量按 props 或风格 audio.musicVolume）和音效
// （风格 audio.sfx 按事件自动配的、props.sounds 点名的；内置音效在 src/sfx/）。口播原声在 ARoll 里，不动。
import {Audio} from '@remotion/media';
import type React from 'react';
import {Sequence, interpolate, useVideoConfig} from 'remotion';
import type {SoundEvent} from '../lib/sounds.ts';
import {clampFrames, msToFrame} from '../layout.ts';
import {SFX} from '../sfx/index.ts';

export const MusicTrack: React.FC<{url: string; volume: number; totalFrames: number}> = ({url, volume, totalFrames}) => {
  const {fps} = useVideoConfig();
  const fadeIn = Math.round(fps * 0.6);
  const fadeOut = Math.min(Math.round(fps * 1.5), Math.floor(totalFrames / 3));
  return (
    <Sequence name="配乐" durationInFrames={totalFrames}>
      <Audio
        src={url}
        loop
        volume={(f: number) => volume * interpolate(f, [0, fadeIn, totalFrames - fadeOut, totalFrames], [0, 1, 1, 0], clampFrames)}
      />
    </Sequence>
  );
};

export const SoundsLayer: React.FC<{events: SoundEvent[]; totalFrames: number}> = ({events, totalFrames}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {events.map((event, index) => {
        const from = msToFrame(event.atMs, fps);
        const builtin = event.sound ? SFX[event.sound] : null;
        const url = builtin?.url ?? event.url;
        if (!url || from >= totalFrames) return null;
        // 自己的音频文件不知道多长，最多响 5 秒
        const frames = Math.min(totalFrames - from, builtin ? msToFrame(builtin.ms, fps) + 2 : fps * 5);
        return (
          <Sequence key={index} name={`音效：${event.sound ?? '文件'}`} from={from} durationInFrames={frames}>
            <Audio src={url} volume={event.volume} />
          </Sequence>
        );
      })}
    </>
  );
};
