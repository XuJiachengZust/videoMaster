// 新片型（没有口播画面）：quote-cards 原文摘录卡、data-cards 数据卡片。
// 画面是风格背景（stage.background）上一张张卡片：开头大标题停到第一张卡出现（最长 title.durationMs）后收成顶部标题条，
// 卡片放在标题条和字幕之间；配音从第 0 毫秒放，字幕、配乐、音效、片尾都和口播包装一样按风格来。
import {Audio} from '@remotion/media';
import type React from 'react';
import {useMemo} from 'react';
import {AbsoluteFill, Sequence, useVideoConfig} from 'remotion';
import {CoverText} from './Cover.tsx';
import {useKitFonts} from './fonts.ts';
import {buildPages, markHighlights} from './lib/captions.ts';
import {soundEvents} from './lib/sounds.ts';
import {msToFrame} from './layout.ts';
import {StageBackground} from './layers/ARoll.tsx';
import {CaptionsLayer} from './layers/Captions.tsx';
import {DataCardView} from './layers/DataCard.tsx';
import {Outro} from './layers/Outro.tsx';
import {QuoteCardView} from './layers/Quote.tsx';
import {MusicTrack, SoundsLayer} from './layers/Sound.tsx';
import {TitleBar, TitleLayer} from './layers/Title.tsx';
import {makePalette, styleFontIds, type Palette} from './look.ts';
import type {DataCardsCompositionProps, QuoteCardsCompositionProps, ResolvedTemplate} from './metadata.ts';
import {resolveStyleSpec} from './resolve-style.ts';
import {templateArea} from './scene.ts';
import type {StyleSpec} from './style.ts';

type Common = {title: string; subtitle?: string | undefined; outro?: {text: string} | undefined; brand?: {name?: string | undefined} | undefined};

// 开头大标题停多久：到第一张卡出现为止，最长 title.durationMs；不到 0.8 秒就不出大标题，直接是标题条
export const introMsOf = (style: StyleSpec, firstCardMs: number) => {
  const ms = Math.min(style.title.durationMs, firstCardMs);
  return ms < 800 ? 0 : ms;
};

const TemplateTitle: React.FC<{props: Common; style: StyleSpec; palette: Palette; introMs: number; frames: number}> = ({props, style, palette, introMs, frames}) => {
  if (introMs > 0) {
    const shortened = {...style, title: {...style.title, durationMs: introMs}};
    return <TitleLayer title={props.title} subtitle={props.subtitle} style={shortened} palette={palette} aRollFrames={frames} />;
  }
  if (!style.title.bar.show) return null;
  return (
    <Sequence name="顶部标题条" durationInFrames={frames}>
      <TitleBar title={props.title} style={style} palette={palette} frames={frames} />
    </Sequence>
  );
};

const TemplateFrame: React.FC<{
  props: Common;
  resolved: ResolvedTemplate;
  style: StyleSpec;
  palette: Palette;
  introMs: number;
  children: React.ReactNode;
}> = ({props, resolved, style, palette, introMs, children}) => {
  const {fps, durationInFrames} = useVideoConfig();
  const pages = useMemo(
    () =>
      markHighlights(
        buildPages(resolved.captions, {maxUnits: style.captions.maxChars, shortPhraseUnits: Math.min(4, Math.floor(style.captions.maxChars / 2))}),
        [],
      ),
    [resolved.captions, style.captions.maxChars],
  );
  const sounds = useMemo(
    () =>
      soundEvents(
        style,
        {
          highlights: [],
          cards: [],
          inserts: [],
          quotes: resolved.quotes,
          dataCards: resolved.dataCards,
          progress: null,
          diagrams: [],
          headlines: [],
          layouts: [],
          sounds: resolved.sounds,
        },
        resolved.contentMs,
      ),
    [style, resolved],
  );
  const {contentFrames, outroFrames} = resolved;
  return (
    <AbsoluteFill style={{backgroundColor: '#000'}}>
      <StageBackground style={style} palette={palette} />
      <Sequence name="正片" durationInFrames={contentFrames}>
        {children}
        <TemplateTitle props={props} style={style} palette={palette} introMs={introMs} frames={contentFrames} />
        <CaptionsLayer pages={pages} style={style} palette={palette} aRollFrames={contentFrames} />
      </Sequence>
      {props.outro && outroFrames > 0 ? (
        <Sequence name="片尾" from={contentFrames} durationInFrames={outroFrames} premountFor={fps}>
          <Outro text={props.outro.text} name={props.brand?.name} style={style} palette={palette} />
        </Sequence>
      ) : null}
      {resolved.voice ? (
        <Sequence name="配音" durationInFrames={contentFrames}>
          <Audio src={resolved.voice.url} volume={resolved.voice.volume} />
        </Sequence>
      ) : null}
      {resolved.music ? <MusicTrack url={resolved.music.url} volume={resolved.music.volume ?? style.audio.musicVolume} totalFrames={durationInFrames} /> : null}
      <SoundsLayer events={sounds} totalFrames={durationInFrames} />
    </AbsoluteFill>
  );
};

const needResolved = (resolved: ResolvedTemplate | undefined, what: string): ResolvedTemplate => {
  if (!resolved) throw new Error(`缺少 resolved：${what} 要经 calculateMetadata 读素材`);
  return resolved;
};

export const QuoteCards: React.FC<QuoteCardsCompositionProps> = (props) => {
  const {fps} = useVideoConfig();
  const style = resolveStyleSpec(props);
  const palette = makePalette(style, props.brand?.color);
  useKitFonts(styleFontIds(style, {quote: true}));
  const resolved = needResolved(props.resolved, 'QuoteCards');
  const introMs = introMsOf(style, Math.min(...resolved.quotes.map((q) => q.startMs), resolved.contentMs));
  const areaOpts = {title: props.title, subtitle: props.subtitle, introMs, captions: resolved.captions.length > 0};
  return (
    <TemplateFrame props={props} resolved={resolved} style={style} palette={palette} introMs={introMs}>
      {resolved.quotes.map((quote, index) => {
        const from = msToFrame(quote.startMs, fps);
        const frames = msToFrame(quote.endMs, fps) - from;
        if (frames <= 0) return null;
        return (
          <Sequence key={index} name={`原文摘录 ${index + 1}`} from={from} durationInFrames={frames} premountFor={fps}>
            <QuoteCardView quote={quote} style={style} palette={palette} area={templateArea(style, areaOpts, quote)} frames={frames} />
          </Sequence>
        );
      })}
    </TemplateFrame>
  );
};

export const DataCards: React.FC<DataCardsCompositionProps> = (props) => {
  const {fps} = useVideoConfig();
  const style = resolveStyleSpec(props);
  const palette = makePalette(style, props.brand?.color);
  useKitFonts(styleFontIds(style));
  const resolved = needResolved(props.resolved, 'DataCards');
  const introMs = introMsOf(style, Math.min(...resolved.dataCards.map((c) => c.startMs), resolved.contentMs));
  const areaOpts = {title: props.title, subtitle: props.subtitle, introMs, captions: resolved.captions.length > 0};
  return (
    <TemplateFrame props={props} resolved={resolved} style={style} palette={palette} introMs={introMs}>
      {resolved.dataCards.map((card, index) => {
        const from = msToFrame(card.startMs, fps);
        const frames = msToFrame(card.endMs, fps) - from;
        if (frames <= 0) return null;
        return (
          <Sequence key={index} name={`数据卡片 ${index + 1}`} from={from} durationInFrames={frames} premountFor={fps}>
            <DataCardView card={card} style={style} palette={palette} area={templateArea(style, areaOpts, card)} frames={frames} />
          </Sequence>
        );
      })}
    </TemplateFrame>
  );
};

// 新片型的封面：风格背景加封面大字（缺省用 title）
export const TemplateCover: React.FC<(QuoteCardsCompositionProps | DataCardsCompositionProps)> = (props) => {
  const style = resolveStyleSpec(props);
  const palette = makePalette(style, props.brand?.color);
  useKitFonts([style.fonts.title]);
  return (
    <AbsoluteFill style={{backgroundColor: '#000'}}>
      <StageBackground style={style} palette={palette} />
      <CoverText text={props.cover?.title ?? props.title} style={style} palette={palette} />
    </AbsoluteFill>
  );
};
