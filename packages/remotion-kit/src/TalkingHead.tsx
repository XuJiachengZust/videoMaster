// 口播包装成片：口播画面（版式段里缩成头像或放进下半屏框）→ 插入素材 → 原文摘录卡 → 关系图 → 标题 → 顶部大字 → 进度标签 → 字卡
// → 强调大字 → 字幕，配乐和音效另起音轨；口播结束后接片尾卡。样子全按风格对象来。
import type React from 'react';
import {useMemo} from 'react';
import {AbsoluteFill, Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {useKitFonts} from './fonts.ts';
import {buildPages, markHighlights} from './lib/captions.ts';
import {soundEvents} from './lib/sounds.ts';
import {clampFrames} from './layout.ts';
import {ARollLayer} from './layers/ARoll.tsx';
import {CaptionsLayer} from './layers/Captions.tsx';
import {CardsLayer} from './layers/Cards.tsx';
import {DiagramsLayer} from './layers/Diagram.tsx';
import {HeadlinesLayer} from './layers/Headline.tsx';
import {InsertsLayer} from './layers/Inserts.tsx';
import {Outro} from './layers/Outro.tsx';
import {PopsLayer, popLifts, popRanges} from './layers/Pops.tsx';
import {QuotesLayer} from './layers/Quote.tsx';
import {ProgressLayer} from './layers/Progress.tsx';
import {MusicTrack, SoundsLayer} from './layers/Sound.tsx';
import {TitleLayer} from './layers/Title.tsx';
import {makePalette, styleFontIds} from './look.ts';
import type {TalkingHeadProps} from './metadata.ts';
import {resolveStyleSpec} from './resolve-style.ts';
import {frameAt, makeScene} from './scene.ts';

// 强调大字出现时口播画面推近（风格 motion.punchZoom），进 4 帧、出 6 帧
const punchScale = (frame: number, ranges: {from: number; frames: number}[], amount: number) => {
  if (amount <= 0) return 1;
  let level = 0;
  for (const {from, frames} of ranges) {
    const end = from + frames;
    level = Math.max(level, interpolate(frame, [from, from + 4, end - 6, end], [0, 1, 1, 0], clampFrames));
  }
  return 1 + amount * level;
};

export const TalkingHead: React.FC<TalkingHeadProps> = (props) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const resolved = props.resolved;
  const style = resolveStyleSpec(props);
  const palette = makePalette(style, props.brand?.color);
  useKitFonts(styleFontIds(style, {quote: Boolean(resolved?.quotes.length)}));
  const pages = useMemo(
    () =>
      resolved
        ? markHighlights(
            buildPages(resolved.captions, {
              maxUnits: style.captions.maxChars,
              shortPhraseUnits: Math.min(4, Math.floor(style.captions.maxChars / 2)),
            }),
            resolved.highlights,
          )
        : [],
    [resolved, style.captions.maxChars],
  );
  const scene = useMemo(
    () => makeScene(style, {layouts: resolved?.layouts, progress: resolved?.progress, headlines: resolved?.headlines}),
    [style, resolved],
  );
  const sounds = useMemo(
    () => (resolved ? soundEvents(style, resolved, resolved.aRoll.durationMs) : []),
    [style, resolved],
  );
  if (!resolved) {
    throw new Error('缺少 resolved：TalkingHead 要经 calculateMetadata 读素材');
  }
  const {aRoll, aRollFrames, outroFrames} = resolved;
  const stage = frameAt(style, resolved.layouts, aRoll, (frame / fps) * 1000);
  // 推近只在真人全屏时有
  const punch = 1 + (punchScale(frame, popRanges(resolved.highlights, style, fps, aRollFrames), style.motion.punchZoom) - 1) * (1 - stage.stage);
  const music = resolved.music;
  return (
    <AbsoluteFill style={{backgroundColor: '#000'}}>
      <Sequence name="口播段" durationInFrames={aRollFrames} premountFor={fps}>
        <AbsoluteFill style={{scale: String(punch), transformOrigin: '50% 42%'}}>
          <ARollLayer source={{kind: 'video', ...aRoll}} style={style} palette={palette} frame={stage} />
        </AbsoluteFill>
        <InsertsLayer inserts={resolved.inserts} scene={scene} style={style} palette={palette} />
        <QuotesLayer quotes={resolved.quotes} scene={scene} style={style} palette={palette} />
        <DiagramsLayer diagrams={resolved.diagrams} scene={scene} style={style} palette={palette} aRollFrames={aRollFrames} />
        <TitleLayer
          title={props.title}
          subtitle={props.subtitle}
          style={style}
          palette={palette}
          aRollFrames={aRollFrames}
          headlines={resolved.headlines}
        />
        <HeadlinesLayer headlines={resolved.headlines} style={style} palette={palette} aRollFrames={aRollFrames} />
        <ProgressLayer progress={resolved.progress} style={style} palette={palette} aRollFrames={aRollFrames} />
        <CardsLayer cards={resolved.cards} scene={scene} style={style} palette={palette} aRollFrames={aRollFrames} />
        <PopsLayer
          highlights={resolved.highlights}
          inserts={resolved.inserts}
          cards={resolved.cards}
          scene={scene}
          style={style}
          palette={palette}
          aRollFrames={aRollFrames}
        />
        <CaptionsLayer pages={pages} style={style} palette={palette} aRollFrames={aRollFrames} lifts={popLifts(resolved.highlights, style, fps, aRollFrames)} />
      </Sequence>
      {props.outro && outroFrames > 0 ? (
        <Sequence name="片尾" from={aRollFrames} durationInFrames={outroFrames} premountFor={fps}>
          <Outro text={props.outro.text} name={props.brand?.name} style={style} palette={palette} />
        </Sequence>
      ) : null}
      {music ? <MusicTrack url={music.url} volume={music.volume ?? style.audio.musicVolume} totalFrames={durationInFrames} /> : null}
      <SoundsLayer events={sounds} totalFrames={durationInFrames} />
    </AbsoluteFill>
  );
};
