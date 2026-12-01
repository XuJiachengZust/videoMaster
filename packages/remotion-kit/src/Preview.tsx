// 风格预览静帧（vc-render --preview）：一张图看清这个风格长什么样。
// - 缺省（layout: full）：标题、一页字幕、一个强调大字、一张字卡（强调大字压在字幕下方的风格，按钩子叠排摆）；
// - avatar：头像版式，背景、头像、进度标签、带小标签和打钩／锁／缺项标记、盖了印章的字卡、两种高亮色的字幕；
// - split：上下分屏版式，下半屏框、顶部大字、关系图、字幕。
// 底图是给的图片或视频的一帧，没给就用包里的示意底图（assets/sample-frame.svg，不是真人）。
// 各元素用和成片一样的组件，冻结在动画走完的那一帧；位置自上而下排开，互不遮挡。
import type React from 'react';
import {AbsoluteFill, Freeze, useVideoConfig} from 'remotion';
import {z} from 'zod';
import {buildPages, markHighlights, type Caption, type Highlight} from './lib/captions.ts';
import {TEXT_WIDTH, captionsTop, msToFrame} from './layout.ts';
import {ARollLayer} from './layers/ARoll.tsx';
import {CaptionBar, CaptionLine, revealsWords, type Lift} from './layers/Captions.tsx';
import {CardView, type Card} from './layers/Cards.tsx';
import {DiagramView} from './layers/Diagram.tsx';
import {HeadlineBlock} from './layers/Headline.tsx';
import {Kicker, PopWord, hookStack, popHeight} from './layers/Pops.tsx';
import {ProgressRow} from './layers/Progress.tsx';
import {IntroTitle, TitleBar} from './layers/Title.tsx';
import {useKitFonts} from './fonts.ts';
import {makePalette, styleFontIds, type Palette} from './look.ts';
import {resolveStyleSpec} from './resolve-style.ts';
import {contentArea, modeFrame} from './scene.ts';
import type {DiagramInput} from './schema.ts';
import {styleSchema, type StyleSpec} from './style.ts';
import {textUnits} from './lib/text.ts';

export const PREVIEW_LAYOUTS = ['full', 'avatar', 'split'] as const;

export const previewSchema = z.object({
  style: z.string().optional(),
  styleSpec: styleSchema.optional(),
  brandColor: z.string().optional(),
  // 底图地址（vc-render 用本地素材服务给）；不给就是深色渐变
  frameUrl: z.string().optional(),
  frameKind: z.enum(['image', 'video']).optional(),
  atMs: z.number().optional(),
  layout: z.enum(PREVIEW_LAYOUTS).optional(),
});

export type PreviewFrame = {url: string; kind: 'image' | 'video'; width: number; height: number; atMs: number};
export type PreviewProps = z.infer<typeof previewSchema> & {resolvedFrame?: PreviewFrame};

export const SAMPLE = {
  title: '三个方法管好现金流',
  subtitle: '老板必看',
  pop: '先算现金流',
  kicker: '近期新闻',
  card: {startMs: 0, endMs: 10000, number: '3', title: '管好现金流', items: [{text: '每周看一次账'}, {text: '应收款按周催'}, {text: '留足三个月开支'}]} as Card,
  markedCard: {
    startMs: 0,
    endMs: 10000,
    label: '01 交付',
    title: '交付清单',
    items: [{text: '需求说明', mark: 'check'}, {text: '权限开通', mark: 'lock'}, {text: '验收标准', mark: 'missing'}],
    stamp: {text: '草稿 待审核'},
  } as Card,
  progress: {startMs: 0, endMs: 100000, items: [{text: '交付', atMs: 0}, {text: '权限', atMs: 500}, {text: '验收', atMs: 90000}]},
  headline: ['先把权限交出去', '再谈效率'],
  diagram: {
    startMs: 0,
    endMs: 100000,
    nodes: [
      {id: 'boss', label: '老板', kind: 'person'},
      {id: 'writer', label: '写稿员工', kind: 'ai'},
      {id: 'editor', label: '剪辑员工', kind: 'ai'},
    ],
    links: [
      {from: 'boss', to: 'writer', label: '派活'},
      {from: 'boss', to: 'editor', label: '验收', dashed: true},
    ],
  } satisfies DiagramInput,
};

// 一页字幕：“其实关键是先把现金流算清楚”，高亮“现金流”，正在说“算清楚”；版式预览里“关键”是要害词
const SAMPLE_WORDS = ['其实', '关键', '是', '先把', '现金流', '算清楚'];
const sampleCaptions = (): Caption[] =>
  SAMPLE_WORDS.map((text, i) => ({text, startMs: i * 300, endMs: i * 300 + 280, timestampMs: null, confidence: null}));

const samplePage = (withAlert: boolean) => {
  const highlights: Highlight[] = [{text: '现金流', startMs: 1200, endMs: 1480}];
  if (withAlert) highlights.push({text: '关键', startMs: 300, endMs: 580, tone: 'alert'});
  return markHighlights(buildPages(sampleCaptions(), {maxUnits: 16}), highlights)[0];
};

const FrameLayer: React.FC<{frame: PreviewFrame | undefined; style: StyleSpec; palette: Palette; layout: 'full' | 'avatar' | 'split'}> = ({
  frame,
  style,
  palette,
  layout,
}) => {
  const {fps} = useVideoConfig();
  if (!frame) {
    return <AbsoluteFill style={{background: 'linear-gradient(170deg, #3B4250 0%, #1C1F26 100%)'}} />;
  }
  return (
    <ARollLayer
      source={frame}
      style={style}
      palette={palette}
      muted
      trimBefore={frame.kind === 'video' ? msToFrame(frame.atMs, fps) : undefined}
      frame={modeFrame(style, layout, frame)}
    />
  );
};

// 开头大标题块大约占到多低
const titleBottom = (style: StyleSpec) => {
  const t = style.title;
  const units = textUnits(SAMPLE.title);
  const boxed = t.background.type === 'box' || t.background.type === 'band';
  const fontSize = Math.min(t.fontSize, Math.floor((TEXT_WIDTH - (boxed ? 80 : 0)) / units));
  const sub = t.subtitle.fontSize * 1.3 + (t.subtitle.background === 'transparent' ? 0 : t.subtitle.fontSize * 0.4) + 24;
  return t.y + fontSize * 1.22 + (boxed ? 48 : 0) + sub + Math.abs(t.rotate) * 8;
};

const Caption: React.FC<{style: StyleSpec; palette: Palette; alert: boolean; lifts?: Lift[]}> = ({style, palette, alert, lifts}) => {
  const page = samplePage(alert);
  return (
    <>
      {style.captions.background.type === 'bar' ? (
        <Freeze frame={30}>
          <CaptionBar style={style} palette={palette} frames={100000} lifts={lifts} />
        </Freeze>
      ) : null}
      {page ? (
        // 冻结在“算清楚”那个词上；逐词出字的风格等它弹完再停（这时整页都出来了，“算清楚”还亮着）
        <Freeze frame={revealsWords(style, page) ? 56 : 47}>
          <CaptionLine page={page} startFrame={0} frames={100000} style={style} palette={palette} lifts={lifts} />
        </Freeze>
      ) : null}
    </>
  );
};

const FullPreview: React.FC<{style: StyleSpec; palette: Palette}> = ({style, palette}) => {
  if (style.pop.placement === 'belowCaptions') return <HookPreview style={style} palette={palette} />;
  const popMax = Math.min(style.pop.fontSize, 124);
  const popTop = titleBottom(style) + 36;
  const popH = popHeight(style, SAMPLE.pop, popMax);
  const cardBounds = {minTop: popTop + popH + 28, maxBottom: captionsTop(style) - 36};
  return (
    <>
      <Freeze frame={90}>
        <IntroTitle title={SAMPLE.title} subtitle={SAMPLE.subtitle} style={style} palette={palette} frames={100000} />
      </Freeze>
      <Freeze frame={45}>
        <CardView card={SAMPLE.card} style={style} palette={palette} frames={100000} bounds={cardBounds} />
      </Freeze>
      <Freeze frame={40}>
        <PopWord text={SAMPLE.pop} style={style} palette={palette} frames={100000} center={popTop + popH / 2} maxFontSize={popMax} />
      </Freeze>
      <Caption style={style} palette={palette} alert={false} />
    </>
  );
};

// 钩子叠排的风格：小字、字幕、强调大字自上而下压在下面，字幕按成片里一样往上挪；字卡在标题和小字之间
const HookPreview: React.FC<{style: StyleSpec; palette: Palette}> = ({style, palette}) => {
  const stack = hookStack(style, SAMPLE.pop);
  const kickerBottom = stack.captionTop - 12;
  const cardBounds = {minTop: titleBottom(style) + 28, maxBottom: kickerBottom - style.pop.kicker.fontSize * 1.6 - 28};
  const lifts = [{from: -100, frames: 100000, lift: stack.lift}];
  return (
    <>
      <Freeze frame={90}>
        <IntroTitle title={SAMPLE.title} subtitle={SAMPLE.subtitle} style={style} palette={palette} frames={100000} />
      </Freeze>
      <Freeze frame={45}>
        <CardView card={SAMPLE.card} style={style} palette={palette} frames={100000} bounds={cardBounds} />
      </Freeze>
      <Freeze frame={40}>
        <Kicker text={SAMPLE.kicker} style={style} palette={palette} frames={100000} bottom={kickerBottom} />
      </Freeze>
      <Freeze frame={40}>
        <PopWord text={SAMPLE.pop} style={style} palette={palette} frames={100000} center={stack.center} />
      </Freeze>
      <Caption style={style} palette={palette} alert={false} lifts={lifts} />
    </>
  );
};

const AvatarPreview: React.FC<{style: StyleSpec; palette: Palette}> = ({style, palette}) => {
  const area = contentArea(style, {mode: 'avatar', progress: true});
  const bounds = {minTop: area.top, maxBottom: area.bottom};
  return (
    <>
      {style.title.bar.show ? (
        <Freeze frame={60}>
          <TitleBar title={SAMPLE.title} style={style} palette={palette} frames={100000} />
        </Freeze>
      ) : null}
      <Freeze frame={60}>
        <ProgressRow progress={SAMPLE.progress} style={style} palette={palette} frames={100000} />
      </Freeze>
      <Freeze frame={110}>
        <CardView card={SAMPLE.markedCard} style={style} palette={palette} frames={100000} bounds={bounds} />
      </Freeze>
      <Caption style={style} palette={palette} alert />
    </>
  );
};

const SplitPreview: React.FC<{style: StyleSpec; palette: Palette}> = ({style, palette}) => {
  const area = contentArea(style, {mode: 'split', headline: SAMPLE.headline});
  return (
    <>
      <Freeze frame={60}>
        <HeadlineBlock lines={SAMPLE.headline} style={style} palette={palette} frames={100000} />
      </Freeze>
      <Freeze frame={115}>
        <DiagramView diagram={SAMPLE.diagram} style={style} palette={palette} frames={100000} area={area} mode="split" />
      </Freeze>
      <Caption style={style} palette={palette} alert />
    </>
  );
};

export const StylePreview: React.FC<PreviewProps> = (props) => {
  const style = resolveStyleSpec(props);
  const palette = makePalette(style, props.brandColor);
  useKitFonts(styleFontIds(style));
  const layout = props.layout ?? 'full';
  return (
    <AbsoluteFill style={{backgroundColor: '#000'}}>
      <FrameLayer frame={props.resolvedFrame} style={style} palette={palette} layout={layout} />
      {layout === 'avatar' ? (
        <AvatarPreview style={style} palette={palette} />
      ) : layout === 'split' ? (
        <SplitPreview style={style} palette={palette} />
      ) : (
        <FullPreview style={style} palette={palette} />
      )}
    </AbsoluteFill>
  );
};
