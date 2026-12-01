// 读 props.json，按片型（template）校验结构，把路径落到 --assets 目录下并确认文件都在、字幕 JSON 能用。
// 渲染前在 Node 里先查一遍，出错时能直接说哪个字段、哪个文件不对。
import {readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {normalizeRelPath} from '../src/lib/assets.ts';
import {
  PROPS_SCHEMAS,
  TEMPLATES,
  captionsFileSchema,
  formatIssues,
  templateOf,
  type AnyProps,
  type DataCardsProps,
  type PackagingProps,
  type QuoteCardsProps,
  type TemplateId,
} from '../src/schema.ts';
import {StyleError, resolveStyle, type ResolvedStyle} from './styles.ts';

export class JobError extends Error {}

export type Job = {
  template: TemplateId;
  props: AnyProps;
  assetsDir: string;
  files: {aRoll?: string; captions?: string; voice?: string; inserts: string[]; images: string[]; music?: string; sounds: string[]};
  style: ResolvedStyle;
  // 这条片子用到的字体库编号（渲染前查文件在不在）
  fonts: string[];
  captionCount: number;
  warnings: string[];
};

const readJson = async (file: string, what: string): Promise<unknown> => {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new JobError(`读不了${what} ${file}：${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new JobError(`${what} ${file} 不是合法 JSON：${(error as Error).message}`);
  }
};

// 相对 --assets 目录解析路径；绝对路径、跑出目录的路径、不存在的文件都报错
export const resolveAsset = async (assetsDir: string, relPath: string, field: string): Promise<string> => {
  const normalized = normalizeRelPath(relPath);
  if (normalized === null) {
    throw new JobError(`${field}：路径要相对 --assets 目录，不能是绝对路径，也不能用 .. 跑出去（${relPath}）`);
  }
  const full = path.join(assetsDir, ...normalized.split('/'));
  let info;
  try {
    info = await stat(full);
  } catch {
    throw new JobError(`${field}：找不到文件 ${full}`);
  }
  if (!info.isFile()) throw new JobError(`${field}：不是文件 ${full}`);
  if (info.size === 0) throw new JobError(`${field}：文件是空的 ${full}`);
  return full;
};

const overlaps = (a: {startMs: number; endMs: number}, b: {startMs: number; endMs: number}) => a.startMs < b.endMs && b.startMs < a.endMs;

const loadStyle = async (ref: string | undefined) => {
  try {
    return await resolveStyle(ref);
  } catch (error) {
    if (error instanceof StyleError) throw new JobError(`style：${error.message}`);
    throw error;
  }
};

const loadCaptions = async (file: string, warnings: string[]) => {
  const captions = captionsFileSchema.safeParse(await readJson(file, '字幕'));
  if (!captions.success) {
    throw new JobError(`字幕 ${file} 不是 Caption[]：\n  ${formatIssues(captions.error).slice(0, 5).join('\n  ')}`);
  }
  if (!captions.data.some((c) => c.text.trim())) warnings.push('字幕是空的，成片里不会有字幕');
  return captions.data.length;
};

export const loadJob = async (propsFile: string, assetsArg: string): Promise<Job> => {
  const assetsDir = path.resolve(assetsArg);
  const dirInfo = await stat(assetsDir).catch(() => null);
  if (!dirInfo?.isDirectory()) throw new JobError(`--assets 不是目录：${assetsDir}`);

  const json = await readJson(path.resolve(propsFile), 'props');
  const template = templateOf(json);
  if (!template) throw new JobError(`props 不对：\n  template：片型要是 ${TEMPLATES.join('、')} 之一（不写是 talking-head）`);
  const parsed = PROPS_SCHEMAS[template].safeParse(json);
  if (!parsed.success) {
    throw new JobError(`props 不对：\n  ${formatIssues(parsed.error).join('\n  ')}`);
  }
  if (template === 'talking-head') return loadTalkingHead(parsed.data as PackagingProps, assetsDir);
  return loadTemplate(template, parsed.data as QuoteCardsProps | DataCardsProps, assetsDir);
};

const loadTemplate = async (template: TemplateId, props: QuoteCardsProps | DataCardsProps, assetsDir: string): Promise<Job> => {
  const warnings: string[] = [];
  const voice = props.voice ? await resolveAsset(assetsDir, props.voice.src, 'voice.src') : undefined;
  const captions = props.captions ? await resolveAsset(assetsDir, props.captions, 'captions') : undefined;
  const music = props.music ? await resolveAsset(assetsDir, props.music.src, 'music.src') : undefined;
  const sounds: string[] = [];
  for (const [index, sound] of (props.sounds ?? []).entries()) {
    if (sound.src) sounds.push(await resolveAsset(assetsDir, sound.src, `sounds[${index}].src`));
  }
  const images: string[] = [];
  if (props.template === 'quote-cards') {
    for (const [index, card] of props.cards.entries()) {
      if (card.image) images.push(await resolveAsset(assetsDir, card.image, `cards[${index}].image`));
    }
  }
  const captionCount = captions ? await loadCaptions(captions, warnings) : 0;
  if (!voice && !props.music && !props.durationMs) warnings.push('没有配音也没有配乐，成片是静音的');
  if (captions && !voice) warnings.push('有字幕没有配音：字幕时间按成片时间线走');
  const style = await loadStyle(props.style);
  if (props.durationMs) {
    props.cards.forEach((card, i) => {
      if (card.startMs >= props.durationMs!) warnings.push(`cards[${i}] 在 durationMs 之后，不会出现`);
    });
  }
  const fonts = [style.spec.fonts.title, style.spec.fonts.body, style.spec.fonts.label, ...(template === 'quote-cards' ? [style.spec.quote.font] : [])];
  return {
    template,
    props,
    assetsDir,
    files: {...(captions ? {captions} : {}), ...(voice ? {voice} : {}), inserts: [], images, ...(music ? {music} : {}), sounds},
    style,
    fonts,
    captionCount,
    warnings,
  };
};

const loadTalkingHead = async (props: PackagingProps, assetsDir: string): Promise<Job> => {
  const warnings: string[] = [];

  const aRoll = await resolveAsset(assetsDir, props.aRoll, 'aRoll');
  const captionsFile = await resolveAsset(assetsDir, props.captions, 'captions');
  const inserts: string[] = [];
  for (const [index, insert] of (props.inserts ?? []).entries()) {
    inserts.push(await resolveAsset(assetsDir, insert.src, `inserts[${index}].src`));
  }
  const images: string[] = [];
  for (const [index, quote] of (props.quotes ?? []).entries()) {
    if (quote.image) images.push(await resolveAsset(assetsDir, quote.image, `quotes[${index}].image`));
  }
  const music = props.music ? await resolveAsset(assetsDir, props.music.src, 'music.src') : undefined;
  const sounds: string[] = [];
  for (const [index, sound] of (props.sounds ?? []).entries()) {
    if (sound.src) sounds.push(await resolveAsset(assetsDir, sound.src, `sounds[${index}].src`));
  }

  const captionCount = await loadCaptions(captionsFile, warnings);
  const style = await loadStyle(props.style);

  const sorted = [...(props.inserts ?? [])].sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < sorted.length; i++) {
    if (overlaps(sorted[i]!, sorted[i - 1]!)) {
      warnings.push(`插入素材 ${sorted[i - 1]!.src} 和 ${sorted[i]!.src} 时间重叠，后一个会盖住前一个`);
    }
  }
  const cards = props.cards ?? [];
  cards.forEach((card, i) => {
    const label = `cards[${i}]`;
    if (cards.some((other, j) => j < i && overlaps(card, other))) warnings.push(`${label} 和前面的字卡时间重叠`);
    for (const insert of props.inserts ?? []) {
      if (overlaps(card, insert)) {
        warnings.push(`${label} 和插入素材 ${insert.src} 时间重叠，${(insert.mode ?? 'full') === 'full' ? '字卡会盖在全屏素材上' : '字卡和画中画会叠在一起'}`);
      }
    }
  });
  const quotes = props.quotes ?? [];
  quotes.forEach((quote, i) => {
    const label = `quotes[${i}]`;
    if (quotes.some((other, j) => j < i && overlaps(quote, other))) warnings.push(`${label} 和前面的原文摘录卡时间重叠`);
    for (const card of cards) if (overlaps(quote, card)) warnings.push(`${label} 和字卡时间重叠，会叠在一起`);
    for (const insert of props.inserts ?? []) if (overlaps(quote, insert)) warnings.push(`${label} 和插入素材 ${insert.src} 时间重叠，会叠在一起`);
    for (const h of props.highlights ?? []) {
      if (h.pop && overlaps(quote, {startMs: h.startMs, endMs: Math.max(h.endMs, h.startMs + style.spec.pop.minDurationMs)})) {
        warnings.push(`${label} 和强调大字“${h.text}”同时出现，会压在摘录卡上`);
      }
    }
  });

  const diagrams = props.diagrams ?? [];
  diagrams.forEach((diagram, i) => {
    if (diagrams.some((other, j) => j < i && overlaps(diagram, other))) warnings.push(`diagrams[${i}] 和前面的关系图时间重叠`);
    for (const card of cards) if (overlaps(diagram, card)) warnings.push(`diagrams[${i}] 和字卡时间重叠，会叠在一起`);
    for (const insert of props.inserts ?? []) {
      if ((insert.mode ?? 'full') === 'pip' && overlaps(diagram, insert)) warnings.push(`diagrams[${i}] 和画中画 ${insert.src} 时间重叠，会叠在一起`);
    }
  });
  // 钩子叠排：强调大字压在字幕下方时字幕整体往上挪，和资料同时出现会挤在一起
  if (style.spec.pop.placement === 'belowCaptions') {
    const busy = [
      ...cards.map((card, i) => ({...card, what: `cards[${i}]`})),
      ...(props.inserts ?? []).filter((insert) => (insert.mode ?? 'full') === 'pip').map((insert) => ({...insert, what: `画中画 ${insert.src}`})),
      ...diagrams.map((diagram, i) => ({...diagram, what: `diagrams[${i}]`})),
      ...(props.progress ? [{startMs: props.progress.startMs, endMs: props.progress.endMs ?? Infinity, what: 'progress'}] : []),
    ];
    (props.highlights ?? []).forEach((h, i) => {
      if (!h.pop) return;
      const span = {startMs: h.startMs, endMs: Math.max(h.endMs, h.startMs + style.spec.pop.minDurationMs)};
      for (const item of busy) {
        if (overlaps(span, item)) warnings.push(`highlights[${i}] 的强调大字压在字幕下方（风格 pop.placement 是 belowCaptions），和 ${item.what} 同时出现会挤在一起`);
      }
    });
  }
  const headlines = props.headlines ?? [];
  const open = (h: {startMs: number; endMs?: number | undefined}) => ({startMs: h.startMs, endMs: h.endMs ?? Infinity});
  headlines.forEach((h, i) => {
    if (headlines.some((other, j) => j < i && overlaps(open(h), open(other)))) warnings.push(`headlines[${i}] 和前面的顶部大字时间重叠`);
  });

  const fonts = [style.spec.fonts.title, style.spec.fonts.body, style.spec.fonts.label, ...(quotes.length ? [style.spec.quote.font] : [])];
  return {
    template: 'talking-head',
    props,
    assetsDir,
    files: {aRoll, captions: captionsFile, inserts, images, ...(music ? {music} : {}), sounds},
    style,
    fonts,
    captionCount,
    warnings,
  };
};
