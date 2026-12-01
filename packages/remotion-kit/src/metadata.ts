// calculateMetadata：在浏览器里读粗剪片的时长和尺寸、字幕 JSON、插入素材的尺寸，
// 算出总时长（粗剪片 + 片尾），把结果放进 props.resolved 交给组件。
import {ALL_FORMATS, Input, UrlSource} from 'mediabunny';
import {staticFile, type CalculateMetadataFunction} from 'remotion';
import {assetKind, joinAssetUrl, normalizeRelPath} from './lib/assets.ts';
import type {Caption, Highlight} from './lib/captions.ts';
import type {ResolvedQuote} from './lib/quote.ts';
import {normalizeCard, type Card} from './layers/Cards.tsx';
import type {PreviewFrame, PreviewProps} from './Preview.tsx';
import type {HeadlineSpan, LayoutSpan} from './scene.ts';
import {
  DEFAULTS,
  captionsFileSchema,
  formatIssues,
  type Annotation,
  type CompositionInput,
  type DataCardInput,
  type DataCardsInput,
  type DiagramInput,
  type QuoteCardsInput,
  type QuoteInput,
  type QuoteMark,
  type SoundName,
} from './schema.ts';

export type ResolvedInsert = {
  url: string;
  kind: 'image' | 'video';
  width: number;
  height: number;
  startMs: number;
  endMs: number;
  mode: 'full' | 'pip';
  caption: string | undefined;
  source: string | undefined;
  annotations: Annotation[];
};

export type ResolvedProgress = {startMs: number; endMs: number; items: {text: string; atMs: number}[]};
export type ResolvedSound = {atMs: number; sound?: SoundName | undefined; url?: string | undefined; volume?: number | undefined};

export type Resolved = {
  aRoll: {url: string; width: number; height: number; durationMs: number};
  captions: Caption[];
  highlights: Highlight[];
  inserts: ResolvedInsert[];
  quotes: ResolvedQuote[];
  cards: Card[];
  layouts: LayoutSpan[];
  progress: ResolvedProgress | null;
  diagrams: DiagramInput[];
  headlines: HeadlineSpan[];
  music: {url: string; volume?: number | undefined} | null;
  sounds: ResolvedSound[];
  aRollFrames: number;
  outroFrames: number;
  coverAtMs: number;
};

// 没有版式、资料等的空结果（封面、预览用）
const EMPTY = {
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
} satisfies Partial<Resolved>;

export type TalkingHeadProps = CompositionInput & {resolved?: Resolved};

const assetUrl = (props: {assetsBaseUrl?: string | undefined}, relPath: string) =>
  props.assetsBaseUrl ? joinAssetUrl(props.assetsBaseUrl, relPath) : staticFile(normalizeRelPath(relPath) ?? relPath);

const probeVideo = async (url: string, withDuration: boolean) => {
  const input = new Input({formats: ALL_FORMATS, source: new UrlSource(url)});
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('没有画面轨');
    const durationMs = withDuration ? (await input.computeDuration()) * 1000 : 0;
    return {width: track.displayWidth, height: track.displayHeight, durationMs};
  } catch (error) {
    throw new Error(`读不了视频 ${decodeURI(url)}：${(error as Error).message}`);
  } finally {
    input.dispose();
  }
};

const probeImage = (url: string) =>
  new Promise<{width: number; height: number}>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve({width: img.naturalWidth, height: img.naturalHeight});
    img.onerror = () => reject(new Error(`读不了图片 ${decodeURI(url)}`));
    img.src = url;
  });

const loadCaptions = async (url: string, signal: AbortSignal): Promise<Caption[]> => {
  const response = await fetch(url, {signal});
  if (!response.ok) throw new Error(`读不了字幕 ${decodeURI(url)}：HTTP ${response.status}`);
  const parsed = captionsFileSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error(`字幕格式不对：${formatIssues(parsed.error).join('；')}`);
  return parsed.data;
};

const msToFrames = (ms: number) => Math.round((ms / 1000) * DEFAULTS.fps);

// 摘录卡：截图读好尺寸
const resolveQuote = async (base: {assetsBaseUrl?: string | undefined}, quote: QuoteInput): Promise<ResolvedQuote> => {
  const {image, marks, ...rest} = quote;
  const resolved: ResolvedQuote = {...rest, marks: (marks ?? []) as (QuoteMark | Annotation)[]};
  if (image) {
    const url = assetUrl(base, image);
    resolved.image = {url, ...(await probeImage(url))};
  }
  return resolved;
};

// 落在粗剪片外的部分裁掉，完全在外面的丢掉
const clampRange = <T extends {startMs: number; endMs: number}>(items: readonly T[], durationMs: number): T[] =>
  items
    .filter((item) => item.startMs < durationMs)
    .map((item) => ({...item, endMs: Math.min(item.endMs, durationMs)}))
    .filter((item) => item.endMs - item.startMs >= 100);

export const calculateTalkingHead: CalculateMetadataFunction<TalkingHeadProps> = async ({props, abortSignal}) => {
  const aRollUrl = assetUrl(props, props.aRoll);
  const [aRoll, captions] = await Promise.all([
    probeVideo(aRollUrl, true),
    loadCaptions(assetUrl(props, props.captions), abortSignal),
  ]);
  const inserts = await Promise.all(
    clampRange(props.inserts ?? [], aRoll.durationMs).map(async (insert): Promise<ResolvedInsert> => {
      const url = assetUrl(props, insert.src);
      const kind = assetKind(insert.src) === 'video' ? 'video' : 'image';
      const size = kind === 'image' ? await probeImage(url) : await probeVideo(url, false);
      return {
        url,
        kind,
        width: size.width,
        height: size.height,
        startMs: insert.startMs,
        endMs: insert.endMs,
        mode: insert.mode ?? DEFAULTS.insertMode,
        caption: insert.caption,
        source: insert.source,
        annotations: insert.annotations ?? [],
      };
    }),
  );
  const aRollFrames = Math.max(1, msToFrames(aRoll.durationMs));
  const outroFrames = props.outro ? msToFrames(props.outro.durationMs ?? DEFAULTS.outroMs) : 0;
  const end = aRoll.durationMs;
  // endMs 不写的（顶部大字、进度标签）停到口播结束
  const untilEnd = <T extends {startMs: number; endMs?: number | undefined}>(item: T) => ({...item, endMs: item.endMs ?? end});
  const progress = props.progress ? clampRange([untilEnd(props.progress)], end)[0] : undefined;
  const resolved: Resolved = {
    aRoll: {url: aRollUrl, ...aRoll},
    captions,
    highlights: clampRange(props.highlights ?? [], end),
    inserts,
    quotes: await Promise.all(clampRange(props.quotes ?? [], end).map((quote) => resolveQuote(props, quote))),
    cards: clampRange(props.cards ?? [], end).map(normalizeCard),
    layouts: clampRange(props.layouts ?? [], end),
    progress: progress ? {...progress, items: progress.items.filter((item) => item.atMs < progress.endMs)} : null,
    diagrams: clampRange(props.diagrams ?? [], end),
    headlines: clampRange((props.headlines ?? []).map(untilEnd), end),
    music: props.music ? {url: assetUrl(props, props.music.src), volume: props.music.volume} : null,
    sounds: (props.sounds ?? [])
      .filter((s) => s.atMs < end)
      .map((s) => ({atMs: s.atMs, sound: s.sound, url: s.src ? assetUrl(props, s.src) : undefined, volume: s.volume})),
    aRollFrames,
    outroFrames,
    coverAtMs: coverTime(props, aRoll.durationMs),
  };
  return {
    durationInFrames: aRollFrames + outroFrames,
    fps: DEFAULTS.fps,
    width: DEFAULTS.width,
    height: DEFAULTS.height,
    props: {...props, resolved},
  };
};

const coverTime = (props: CompositionInput, durationMs: number) =>
  Math.max(0, Math.min(props.cover?.atMs ?? DEFAULTS.coverAtMs, durationMs - 100));

export const calculateCover: CalculateMetadataFunction<TalkingHeadProps> = async ({props}) => {
  const aRollUrl = assetUrl(props, props.aRoll);
  const aRoll = await probeVideo(aRollUrl, true);
  const resolved: Resolved = {
    aRoll: {url: aRollUrl, ...aRoll},
    ...EMPTY,
    aRollFrames: 1,
    outroFrames: 0,
    coverAtMs: coverTime(props, aRoll.durationMs),
  };
  return {
    durationInFrames: 1,
    fps: DEFAULTS.fps,
    width: DEFAULTS.width,
    height: DEFAULTS.height,
    props: {...props, resolved},
  };
};

export const PREVIEW_FRAMES = 120;

// 风格预览：读底图尺寸（视频顺便读时长，把 atMs 收进片长）
export const calculatePreview: CalculateMetadataFunction<PreviewProps> = async ({props}) => {
  let resolvedFrame: PreviewFrame | undefined;
  if (props.frameUrl) {
    const kind = props.frameKind ?? 'image';
    if (kind === 'video') {
      const video = await probeVideo(props.frameUrl, true);
      const atMs = Math.max(0, Math.min(props.atMs ?? DEFAULTS.coverAtMs, video.durationMs - 100));
      resolvedFrame = {url: props.frameUrl, kind, width: video.width, height: video.height, atMs};
    } else {
      const image = await probeImage(props.frameUrl);
      resolvedFrame = {url: props.frameUrl, kind, width: image.width, height: image.height, atMs: 0};
    }
  }
  // 出的是第 0 帧，但各元素用 <Freeze> 冻结在入场走完的帧上，组合要够长，不然帧号会被夹回 0
  return {
    durationInFrames: PREVIEW_FRAMES,
    fps: DEFAULTS.fps,
    width: DEFAULTS.width,
    height: DEFAULTS.height,
    props: {...props, resolvedFrame},
  };
};

// ---------- 新片型（quote-cards、data-cards）：没有口播画面，时长按 durationMs、配音或最后一张卡 ----------

export type ResolvedTemplate = {
  captions: Caption[];
  voice: {url: string; volume: number} | null;
  music: {url: string; volume?: number | undefined} | null;
  sounds: ResolvedSound[];
  quotes: ResolvedQuote[];
  dataCards: DataCardInput[];
  contentMs: number;
  contentFrames: number;
  outroFrames: number;
  coverAtMs: number;
};

export type QuoteCardsCompositionProps = QuoteCardsInput & {resolved?: ResolvedTemplate};
export type DataCardsCompositionProps = DataCardsInput & {resolved?: ResolvedTemplate};
type TemplateInput = QuoteCardsInput | DataCardsInput;

const probeAudio = async (url: string) => {
  const input = new Input({formats: ALL_FORMATS, source: new UrlSource(url)});
  try {
    return (await input.computeDuration()) * 1000;
  } catch (error) {
    throw new Error(`读不了音频 ${decodeURI(url)}：${(error as Error).message}`);
  } finally {
    input.dispose();
  }
};

const resolveTemplate = async (props: TemplateInput, abortSignal: AbortSignal): Promise<ResolvedTemplate> => {
  const voiceUrl = props.voice ? assetUrl(props, props.voice.src) : null;
  const [voiceMs, captions] = await Promise.all([
    voiceUrl ? probeAudio(voiceUrl) : Promise.resolve(0),
    props.captions ? loadCaptions(assetUrl(props, props.captions), abortSignal) : Promise.resolve([] as Caption[]),
  ]);
  const lastCard = Math.max(...props.cards.map((card) => card.endMs));
  const contentMs = Math.round(props.durationMs ?? (voiceUrl ? voiceMs : lastCard + 500));
  const quotes =
    props.template === 'quote-cards' ? await Promise.all(clampRange(props.cards, contentMs).map((quote) => resolveQuote(props, quote))) : [];
  const dataCards = props.template === 'data-cards' ? clampRange(props.cards, contentMs) : [];
  return {
    captions,
    voice: voiceUrl ? {url: voiceUrl, volume: props.voice?.volume ?? 1} : null,
    music: props.music ? {url: assetUrl(props, props.music.src), volume: props.music.volume} : null,
    sounds: (props.sounds ?? [])
      .filter((s) => s.atMs < contentMs)
      .map((s) => ({atMs: s.atMs, sound: s.sound, url: s.src ? assetUrl(props, s.src) : undefined, volume: s.volume})),
    quotes,
    dataCards,
    contentMs,
    contentFrames: Math.max(1, msToFrames(contentMs)),
    outroFrames: props.outro ? msToFrames(props.outro.durationMs ?? DEFAULTS.outroMs) : 0,
    coverAtMs: Math.max(0, Math.min(props.cover?.atMs ?? DEFAULTS.coverAtMs, contentMs - 100)),
  };
};

export const calculateTemplate = async <P extends TemplateInput & {resolved?: ResolvedTemplate}>({props, abortSignal}: {props: P; abortSignal: AbortSignal}) => {
  const resolved = await resolveTemplate(props, abortSignal);
  return {
    durationInFrames: resolved.contentFrames + resolved.outroFrames,
    fps: DEFAULTS.fps,
    width: DEFAULTS.width,
    height: DEFAULTS.height,
    props: {...props, resolved},
  };
};

// 新片型的封面只有一帧：风格背景加封面大字
export const calculateTemplateCover = async <P extends TemplateInput & {resolved?: ResolvedTemplate}>({props, abortSignal}: {props: P; abortSignal: AbortSignal}) => {
  const result = await calculateTemplate({props, abortSignal});
  return {...result, durationInFrames: 1};
};
