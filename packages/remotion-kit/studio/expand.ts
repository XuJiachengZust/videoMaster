// vc-studio new <CNT> --from props：把快速模式的包装参数（data/media/<CNT>/edit/props.json）展开成专家工程。
// 主题取这条视频现在的风格（props.style，客户模板读 $VC_WORKSPACE/operations/styles/STY-XXXX.json），写进 theme.json；
// 品牌色（brand.color）并进主题的强调色。时间、位置按快速模式的同一套规则（src/metadata.ts、src/scene.ts、src/layers/*）算好，
// 写成一个个元件调用的具体值，所以出来的画面和 vc-render 出的成片一致。
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {ALL_FORMATS, FilePathSource, Input} from 'mediabunny';
import {StyleError, resolveStyle} from '../cli/styles.ts';
import {assetKind, normalizeRelPath} from '../src/lib/assets.ts';
import {luminance, parseHex, toHex} from '../src/lib/color.ts';
import type {Highlight} from '../src/lib/captions.ts';
import type {Card, CardItem} from '../src/layers/Cards.tsx';
import type {ResolvedInsert} from '../src/metadata.ts';
import {DEFAULTS, formatIssues, propsSchema, type DiagramInput, type PackagingProps} from '../src/schema.ts';
import type {HeadlineSpan, LayoutSpan} from '../src/scene.ts';
import {parseStyleFile, type StyleSpec} from '../src/style.ts';
import type {ThemeFile} from '../elements/theme.tsx';
import {printCall, type ElementCall} from './codegen.ts';
import {kitPlacement} from './kit-modules.ts';
import {StudioError, exists} from './project.ts';

const run = promisify(execFile);

const FPS = DEFAULTS.fps;
const msToFrames = (ms: number) => Math.round((ms / 1000) * FPS);

// ---------- 主题 ----------

// 用 accentText 画的字色字段（src/layers 里 paint(..., {text: true}) 的那些）
export const TEXT_COLOR_FIELDS = [
  'captions.color',
  'captions.highlightColor',
  'captions.alertColor',
  'title.color',
  'title.subtitle.color',
  'title.bar.color',
  'pop.color',
  'pop.kicker.color',
  'cards.titleColor',
  'cards.itemColor',
  'cards.labelColor',
  'cards.numberColor',
  'inserts.caption.color',
  'inserts.source.color',
  'progress.color',
  'progress.activeColor',
  'diagram.textColor',
  'diagram.labelColor',
  'headline.color',
  'headline.lastLineColor',
  'outro.nameColor',
  'outro.textColor',
  'cover.color',
  'cover.lastLineColor',
] as const;

const getPath = (obj: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), obj);

const setPath = (obj: Record<string, unknown>, dotted: string, value: unknown) => {
  const keys = dotted.split('.');
  let node = obj;
  keys.slice(0, -1).forEach((key) => {
    if (!node[key] || typeof node[key] !== 'object') node[key] = {};
    node = node[key] as Record<string, unknown>;
  });
  node[keys.at(-1)!] = value;
};

// 品牌色并进主题：强调色换成品牌色。快速模式里品牌色太深或太浅时，字用风格自己的强调色（accentText），
// 这里把引用 accent 的字色字段改成风格原来的强调色，画出来一样
export const foldBrand = (file: ThemeFile, spec: StyleSpec, brandColor: string | undefined): ThemeFile => {
  if (!brandColor) return file;
  const overrides = structuredClone(file.overrides ?? {}) as Record<string, unknown>;
  const accent = toHex(parseHex(brandColor));
  setPath(overrides, 'colors.accent', accent);
  const level = luminance(accent);
  if (level < 0.12 || level > 0.85) {
    const own = toHex(parseHex(spec.colors.accent));
    for (const field of TEXT_COLOR_FIELDS) if (getPath(spec, field) === 'accent') setPath(overrides, field, own);
  }
  return {...file, overrides};
};

export const themeForStyle = async (styleRef: string | undefined, workspace: string): Promise<{file: ThemeFile; spec: StyleSpec}> => {
  let resolved;
  try {
    resolved = await resolveStyle(styleRef, workspace);
  } catch (error) {
    if (error instanceof StyleError) throw new StudioError(`风格：${error.message}`);
    throw error;
  }
  if (resolved.kind === 'builtin') return {file: {name: resolved.name, base: resolved.id, overrides: {}}, spec: resolved.spec};
  const raw = JSON.parse(await readFile(resolved.file!, 'utf8')) as ThemeFile;
  return {file: {name: raw.name, base: raw.base, overrides: raw.overrides ?? {}}, spec: resolved.spec};
};

const specOf = (file: ThemeFile): StyleSpec => {
  const result = parseStyleFile(file);
  if (!result.ok) throw new StudioError(`主题不对：\n  ${result.errors.join('\n  ')}`);
  return result.spec;
};

// ---------- 素材 ----------

export type MediaSize = {width: number; height: number; durationMs: number};

// 视频用 mediabunny（和浏览器里 calculateMetadata 同一个库、同一种算法），图片用 ffprobe
export const probeMedia = async (file: string): Promise<MediaSize> => {
  if (assetKind(file) === 'video') {
    const input = new Input({formats: ALL_FORMATS, source: new FilePathSource(file)});
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw new StudioError(`没有画面轨：${file}`);
      return {width: track.displayWidth, height: track.displayHeight, durationMs: (await input.computeDuration()) * 1000};
    } finally {
      input.dispose();
    }
  }
  try {
    const {stdout} = await run(process.env.VC_FFPROBE || 'ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation:stream_tags=rotate', '-of', 'json', file,
    ]);
    const stream = (JSON.parse(stdout) as {streams?: {width: number; height: number; tags?: {rotate?: string}; side_data_list?: {rotation?: number}[]}[]}).streams?.[0];
    if (!stream) throw new Error('没有画面');
    const rotation = Math.abs(Number(stream.side_data_list?.[0]?.rotation ?? stream.tags?.rotate ?? 0)) % 180;
    return rotation === 90 ? {width: stream.height, height: stream.width, durationMs: 0} : {width: stream.width, height: stream.height, durationMs: 0};
  } catch (error) {
    throw new StudioError(`读不了图片尺寸 ${file}：${(error as Error).message}（要有 ffprobe，或用 VC_FFPROBE 指定）`);
  }
};

// ---------- 展开 ----------

export type Expansion = {
  theme: ThemeFile;
  durationInFrames: number;
  root: string;
  scenes: Record<string, string>;
  elements: number;
  warnings: string[];
};

const clampRange = <T extends {startMs: number; endMs: number}>(items: readonly T[], durationMs: number): T[] =>
  items
    .filter((item) => item.startMs < durationMs)
    .map((item) => ({...item, endMs: Math.min(item.endMs, durationMs)}))
    .filter((item) => item.endMs - item.startMs >= 100);

const relItem = <T extends {atMs?: number | undefined}>(item: T, startMs: number): T =>
  item.atMs === undefined ? item : {...item, atMs: item.atMs - startMs};

// 位置留两位小数（资料区的上下沿可能不是整数，四舍五入会差半个像素）
const px = (value: number) => Math.round(value * 100) / 100;

const short = (text: string, max = 12) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max).join('')}…` : text);

export const readProps = async (file: string): Promise<PackagingProps> => {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new StudioError(code === 'ENOENT' ? `找不到包装参数 ${file}（--from props 读 edit/props.json）` : `读不了包装参数 ${file}：${(error as Error).message}`);
  }
  const template = (json as {template?: string} | null)?.template;
  if (template && template !== 'talking-head') {
    throw new StudioError(`片型 ${template} 还不能展开成专家工程（只支持口播包装 talking-head）；先用 vc-render 出片，或不带 --from 建空白工程自己摆元件`);
  }
  const parsed = propsSchema.safeParse(json);
  if (!parsed.success) throw new StudioError(`包装参数不对：\n  ${formatIssues(parsed.error).join('\n  ')}`);
  return parsed.data;
};

export const expandProps = async (opts: {props: PackagingProps; editDir: string; projectDir: string; workspace: string}): Promise<Expansion> => {
  const {props, editDir, projectDir, workspace} = opts;
  const warnings: string[] = [];
  const k = await kitPlacement();
  const base = await themeForStyle(props.style, workspace);
  const theme = foldBrand(base.file, base.spec, props.brand?.color);
  const spec = specOf(theme);

  // 素材路径：props 里相对 edit/，场景里相对工程目录
  const fileOf = async (rel: string, field: string) => {
    const normalized = normalizeRelPath(rel);
    if (normalized === null) throw new StudioError(`${field}：路径要相对 edit/：${rel}`);
    const full = path.join(editDir, ...normalized.split('/'));
    if (!(await exists(full))) throw new StudioError(`${field}：找不到文件 ${full}`);
    return full;
  };
  const projectRel = (full: string) => path.relative(projectDir, full).split(path.sep).join('/');

  const aRollFile = await fileOf(props.aRoll, 'aRoll');
  const captionsFile = await fileOf(props.captions, 'captions');
  const aRoll = await probeMedia(aRollFile);
  const end = aRoll.durationMs;
  const aRollFrames = Math.max(1, msToFrames(end));
  const outroFrames = props.outro ? msToFrames(props.outro.durationMs ?? DEFAULTS.outroMs) : 0;
  const total = aRollFrames + outroFrames;

  // 和 src/metadata.ts 的 calculateTalkingHead 一样：落在粗剪片外的裁掉，endMs 不写的停到口播结束
  const untilEnd = <T extends {startMs: number; endMs?: number | undefined}>(item: T) => ({...item, endMs: item.endMs ?? end});
  const inserts: (ResolvedInsert & {file: string})[] = [];
  for (const insert of clampRange(props.inserts ?? [], end)) {
    const file = await fileOf(insert.src, `inserts ${insert.src}`);
    const size = await probeMedia(file);
    inserts.push({
      file,
      url: file,
      kind: assetKind(insert.src) === 'video' ? 'video' : 'image',
      width: size.width,
      height: size.height,
      startMs: insert.startMs,
      endMs: insert.endMs,
      mode: insert.mode ?? DEFAULTS.insertMode,
      caption: insert.caption,
      source: insert.source,
      annotations: insert.annotations ?? [],
    });
  }
  const quotes = clampRange(props.quotes ?? [], end);
  const highlights: Highlight[] = clampRange(props.highlights ?? [], end);
  const cards: Card[] = clampRange(props.cards ?? [], end).map(k.normalizeCard);
  const rawCards = clampRange(props.cards ?? [], end);
  const layouts: LayoutSpan[] = clampRange(props.layouts ?? [], end);
  const progressSpan = props.progress ? clampRange([untilEnd(props.progress)], end)[0] : undefined;
  const progress = progressSpan ? {...progressSpan, items: progressSpan.items.filter((item) => item.atMs < progressSpan.endMs)} : null;
  const diagrams: DiagramInput[] = clampRange(props.diagrams ?? [], end);
  const headlines: HeadlineSpan[] = clampRange((props.headlines ?? []).map(untilEnd), end);
  const scene = k.makeScene(spec, {layouts, progress, headlines});

  const calls: ElementCall[] = [];
  const span = (startMs: number, endMs: number, cap = aRollFrames) => {
    const from = msToFrames(startMs);
    return {from, frames: Math.min(msToFrames(endMs), cap) - from};
  };

  // 1. 口播画面（强调大字出现时推近）
  const pops = k.popRanges(highlights, spec, FPS, aRollFrames);
  calls.push({
    comment: '口播画面',
    tag: 'ARoll',
    props: [
      ['name', '口播'],
      ['from', 0],
      ['durationInFrames', aRollFrames],
      ['src', projectRel(aRollFile)],
      ['layouts', layouts.length ? layouts.map((l) => ({startMs: l.startMs, endMs: l.endMs, mode: l.mode})) : undefined],
      ['punches', pops.length ? pops.map((r) => ({from: r.from, durationInFrames: r.frames})) : undefined],
    ],
  });

  // 2. 插图、画中画
  inserts.forEach((insert, index) => {
    const from = msToFrames(insert.startMs);
    const frames = msToFrames(insert.endMs) - from;
    if (frames <= 0) return;
    const place = insert.mode === 'pip' ? k.pipPlace(scene, insert) : null;
    calls.push({
      comment: index === 0 ? '插图、画中画' : undefined,
      tag: 'Insert',
      props: [
        ['name', `${insert.mode === 'pip' ? '画中画' : '插图'}：${short(path.basename(insert.file))}`],
        ['from', from],
        ['durationInFrames', frames],
        ['premountFor', insert.kind === 'video' ? FPS : undefined],
        ['src', projectRel(insert.file)],
        ['mode', insert.mode],
        ['caption', insert.caption],
        ['source', insert.source],
        ['annotations', insert.annotations.length ? insert.annotations.map((a) => relItem(a, insert.startMs)) : undefined],
        ['area', place?.area.reserved ? {top: px(place.area.top), bottom: px(place.area.bottom)} : undefined],
        ['stage', place?.area.reserved && place.mode !== 'full' ? place.mode : undefined],
      ],
    });
  });

  // 3. 原文摘录卡（真人全屏时先压一层底色）
  for (const [index, quote] of quotes.entries()) {
    const from = msToFrames(quote.startMs);
    const frames = msToFrames(quote.endMs) - from;
    if (frames <= 0) continue;
    const area = scene.areaFor(quote);
    const mode = scene.modeAt(quote.startMs);
    const image = quote.image ? projectRel(await fileOf(quote.image, `quotes ${quote.image}`)) : undefined;
    calls.push({
      comment: index === 0 ? '原文摘录卡' : undefined,
      tag: 'QuoteCard',
      props: [
        ['name', `原文摘录：${short(quote.heading ?? quote.org ?? quote.source)}`],
        ['from', from],
        ['durationInFrames', frames],
        ['label', quote.label],
        ['org', quote.org],
        ['heading', quote.heading],
        ['lines', quote.lines],
        ['image', image],
        ['footnote', quote.footnote],
        ['source', quote.source],
        ['marks', quote.marks?.length ? (quote.marks as {atMs?: number}[]).map((m) => relItem(m, quote.startMs)) : undefined],
        ['stamp', quote.stamp ? relItem(quote.stamp, quote.startMs) : undefined],
        ['area', area.reserved ? {top: px(area.top), bottom: px(area.bottom)} : undefined],
        ['stage', mode === 'full' ? undefined : mode],
      ],
    });
  }

  // 4. 关系图
  diagrams.forEach((diagram, index) => {
    const {from, frames} = span(diagram.startMs, diagram.endMs);
    if (frames <= 0) return;
    const area = scene.areaFor(diagram);
    const mode = scene.modeAt(diagram.startMs);
    calls.push({
      comment: index === 0 ? '关系图' : undefined,
      tag: 'Diagram',
      props: [
        ['name', `关系图：${short(diagram.title ?? `第 ${index + 1} 张`)}`],
        ['from', from],
        ['durationInFrames', frames],
        ['title', diagram.title],
        ['nodes', diagram.nodes.map((n) => relItem(n, diagram.startMs))],
        ['links', diagram.links.map((l) => relItem(l, diagram.startMs))],
        ['area', {top: px(area.top), bottom: px(area.bottom)}],
        ['stage', mode === 'full' ? undefined : mode],
      ],
    });
  });

  // 5. 标题：开头大标题停 title.durationMs，再收成顶部标题条（顶部大字出现时让位）
  const introFrames = Math.min(msToFrames(spec.title.durationMs), aRollFrames);
  const barFrom = Math.max(0, introFrames - 6);
  calls.push({
    comment: '标题',
    tag: 'IntroTitle',
    props: [
      ['name', '开头大标题'],
      ['from', 0],
      ['durationInFrames', introFrames],
      ['text', props.title],
      ['subtitle', props.subtitle],
    ],
  });
  if (aRollFrames - barFrom > FPS) {
    calls.push({
      tag: 'TitleBar',
      props: [
        ['name', '顶部标题条'],
        ['from', barFrom],
        ['durationInFrames', aRollFrames - barFrom],
        ['text', props.title],
        ['hideDuring', headlines.length ? headlines.map((h) => ({from: msToFrames(h.startMs) - barFrom, to: msToFrames(h.endMs) - barFrom})) : undefined],
      ],
    });
  }

  // 6. 顶部大字
  headlines.forEach((h, index) => {
    const {from, frames} = span(h.startMs, h.endMs);
    if (frames <= 0) return;
    calls.push({
      comment: index === 0 ? '顶部大字' : undefined,
      tag: 'Headline',
      props: [
        ['name', `顶部大字：${short(h.lines.join(''))}`],
        ['from', from],
        ['durationInFrames', frames],
        ['line1', h.lines[0]],
        ['line2', h.lines[1]],
      ],
    });
  });

  // 7. 进度标签
  if (progress) {
    const {from, frames} = span(progress.startMs, progress.endMs);
    if (frames > 0) {
      calls.push({
        comment: '进度标签',
        tag: 'Progress',
        props: [
          ['name', '进度标签'],
          ['from', from],
          ['durationInFrames', frames],
          ['items', progress.items.map((item) => ({text: item.text, atMs: item.atMs - progress.startMs}))],
        ],
      });
    }
  }

  // 8. 字卡
  cards.forEach((card, index) => {
    const {from, frames} = span(card.startMs, card.endMs);
    if (frames <= 0) return;
    const raw = rawCards[index]!;
    const place = k.cardPlacement(scene, card);
    const items = raw.items.map((item): string | CardItem => (typeof item === 'string' ? item : relItem(item, card.startMs)));
    calls.push({
      comment: index === 0 ? '字卡' : undefined,
      tag: 'Card',
      props: [
        ['name', `字卡：${short(card.title ?? card.number ?? card.items[0]?.text ?? `第 ${index + 1} 张`)}`],
        ['from', from],
        ['durationInFrames', frames],
        ['label', card.label],
        ['number', card.number],
        ['title', card.title],
        ['items', items.length ? items : undefined],
        ['stamp', card.stamp ? relItem(card.stamp, card.startMs) : undefined],
        ['area', place.bounds ? {top: px(place.bounds.minTop), bottom: px(place.bounds.maxBottom)} : undefined],
        ['y', place.center === undefined ? undefined : px(place.center)],
      ],
    });
  });

  // 9. 强调大字（和画中画、字卡同时出现时让到卡片上方）
  pops.forEach(({highlight, from, frames}, index) => {
    const center = k.popCenter(spec, highlight.text, highlight.startMs, ((from + frames) / FPS) * 1000, inserts, cards, scene);
    const moved = spec.pop.placement !== 'belowCaptions' && Math.abs(center - spec.pop.y) > 0.01;
    calls.push({
      comment: index === 0 ? '强调大字' : undefined,
      tag: 'Pop',
      props: [
        ['name', `强调大字：${short(highlight.text)}`],
        ['from', from],
        ['durationInFrames', frames],
        ['text', highlight.text],
        ['kicker', highlight.kicker],
        ['y', moved ? px(center) : undefined],
      ],
    });
  });

  // 10. 字幕（关键词、要害词高亮；钩子叠排时让强调大字）
  calls.push({
    comment: '字幕',
    tag: 'Captions',
    props: [
      ['name', '字幕'],
      ['from', 0],
      ['durationInFrames', aRollFrames],
      ['src', projectRel(captionsFile)],
      [
        'highlights',
        highlights.length
          ? highlights.map((h) => ({text: h.text, startMs: h.startMs, endMs: h.endMs, pop: h.pop, tone: h.tone, kicker: h.kicker}))
          : undefined,
      ],
    ],
  });

  // 11. 片尾
  if (props.outro && outroFrames > 0) {
    calls.push({
      comment: '片尾',
      tag: 'Outro',
      props: [
        ['name', '片尾'],
        ['from', aRollFrames],
        ['durationInFrames', outroFrames],
        ['text', props.outro.text],
        ['account', props.brand?.name],
      ],
    });
  }

  // 12. 配乐、音效（主题 audio.sfx 自动配的和 props.sounds 点名的）
  if (props.music) {
    const file = await fileOf(props.music.src, 'music.src');
    calls.push({
      comment: '配乐',
      tag: 'Music',
      props: [
        ['name', '配乐'],
        ['from', 0],
        ['durationInFrames', total],
        ['src', projectRel(file)],
        ['volume', props.music.volume],
      ],
    });
  }
  const autoSounds = k.soundEvents(
    spec,
    {highlights, cards, inserts, quotes: quotes.map((q) => ({startMs: q.startMs, marks: (q.marks ?? []) as {type?: string; atMs?: number}[], stamp: q.stamp})), progress, diagrams, headlines, layouts, sounds: []},
    end,
  );
  const named: {atMs: number; sound?: string | undefined; file?: string | undefined; volume?: number | undefined}[] = [];
  for (const s of props.sounds ?? []) {
    if (s.atMs >= end) continue;
    named.push({atMs: s.atMs, sound: s.sound, file: s.src ? await fileOf(s.src, 'sounds.src') : undefined, volume: s.volume});
  }
  const sounds = [...autoSounds.map((e) => ({atMs: e.atMs, sound: e.sound as string | undefined, file: undefined as string | undefined, volume: undefined as number | undefined})), ...named].sort(
    (a, b) => a.atMs - b.atMs,
  );
  sounds.forEach((s, index) => {
    const from = msToFrames(s.atMs);
    if (from >= total) return;
    const builtin = s.sound && !s.file ? k.SFX_MS[s.sound as keyof typeof k.SFX_MS] : undefined;
    const frames = Math.min(total - from, builtin !== undefined ? msToFrames(builtin) + 2 : FPS * 5);
    calls.push({
      comment: index === 0 ? '音效' : undefined,
      tag: 'Sfx',
      props: [
        ['name', `音效：${s.file ? short(path.basename(s.file)) : s.sound}`],
        ['from', from],
        ['durationInFrames', frames],
        ['sound', s.file ? undefined : s.sound],
        ['src', s.file ? projectRel(s.file) : undefined],
        ['volume', s.volume],
      ],
    });
  });

  const used = [...new Set(calls.map((c) => c.tag))].sort();
  const main = [
    '// 场景：只摆元件。文字、时间（帧）、位置都写具体值，不抽常量、不写算式；样子从主题（theme.json）取，',
    '// 单个实例要改字体、字号、颜色，只写在那个调用的 style 里（算“覆盖了主题”）。由 vc-studio new --from props 从 edit/props.json 展开。',
    `import {${['Canvas', ...used].join(', ')}} from '@vc/kit/elements';`,
    '',
    'export const Main = () => (',
    '  <Canvas>',
    ...calls.map((call) => printCall(call, '    ')),
    '  </Canvas>',
    ');',
    '',
  ].join('\n');

  const coverAtMs = Math.max(0, Math.min(props.cover?.atMs ?? DEFAULTS.coverAtMs, end - 100));
  const cover = [
    '// 封面：口播某一帧当底图，叠封面大字。vc-studio render --cover 出的就是这个合成。',
    "import {Cover} from '@vc/kit/elements';",
    '',
    'export const CoverScene = () => (',
    printCall(
      {
        tag: 'Cover',
        props: [
          ['name', '封面'],
          ['src', projectRel(aRollFile)],
          ['atMs', Math.round(coverAtMs)],
          ['title', props.cover?.title ?? props.title],
        ],
      },
      '  ',
    ),
    ');',
    '',
  ].join('\n');

  return {
    theme,
    durationInFrames: total,
    root: rootSource(total, true),
    scenes: {'Main.tsx': main, 'Cover.tsx': cover},
    elements: calls.length,
    warnings,
  };
};

export const rootSource = (durationInFrames: number, withCover: boolean) =>
  [
    '// 只注册合成：时长、尺寸、帧率写具体值（展开时按素材算好的）。场景在 scenes/，本片自己的元件在 elements/。',
    withCover ? "import {Composition, Still} from 'remotion';" : "import {Composition} from 'remotion';",
    ...(withCover ? ["import {CoverScene} from './scenes/Cover.tsx';"] : []),
    "import {Main} from './scenes/Main.tsx';",
    '',
    'export const RemotionRoot = () => (',
    '  <>',
    `    <Composition id="Main" component={Main} durationInFrames={${durationInFrames}} fps={${FPS}} width={${DEFAULTS.width}} height={${DEFAULTS.height}} />`,
    ...(withCover ? [`    <Still id="Cover" component={CoverScene} width={${DEFAULTS.width}} height={${DEFAULTS.height}} />`] : []),
    '  </>',
    ');',
    '',
  ].join('\n');

// 空白工程：一个 10 秒的 Main，只有一个开头大标题示例
export const blankScenes = (title: string) => ({
  'Main.tsx': [
    '// 场景：只摆元件。文字、时间（帧）、位置都写具体值；样子从主题（theme.json）取。',
    "import {Canvas, IntroTitle} from '@vc/kit/elements';",
    '',
    'export const Main = () => (',
    '  <Canvas>',
    printCall({tag: 'IntroTitle', props: [['name', '开头大标题'], ['from', 0], ['durationInFrames', 90], ['text', title]]}, '    '),
    '  </Canvas>',
    ');',
    '',
  ].join('\n'),
});
