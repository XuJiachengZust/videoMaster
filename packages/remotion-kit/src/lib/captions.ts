// 字幕分页和高亮标记。纯函数，Remotion 组件和 node --test 共用。
//
// 输入是 talking_cut.py captions 出的 Caption[]：中文一个词一项，text 带着词后的标点，没有前导空格。
// 分页规则（每页一行，大约 8–12 个字）：
// 1. 先按标点、停顿（两词间隔超过 maxGapMs）和 pageBreakAfter 切成短语；
// 2. 超过 maxUnits 的短语按词边界尽量均匀地切开；
// 3. 不到 shortPhraseUnits 的短语和相邻短语拼成一页（“所以，”往后拼，“对吧？”往前拼），停顿处不拼。
import type {Caption} from '@remotion/captions';
import {CLAUSE_END, SENTENCE_END, displayText, needsSpace, textUnits} from './text.ts';

export type {Caption};

export type Highlight = {
  text: string;
  startMs: number;
  endMs: number;
  pop?: boolean | undefined;
  // alert：要害词，用第二种高亮色
  tone?: 'key' | 'alert' | undefined;
  kicker?: string | undefined;
};

// alert 只在要害词上出现（值为 true），其余不带这个字段
export type CaptionPiece = {text: string; highlight: boolean; alert?: true};

export type PageToken = {
  // 显示的文字，含页内的分隔空格
  text: string;
  startMs: number;
  endMs: number;
  pieces: CaptionPiece[];
};

export type CaptionPage = {
  startMs: number;
  endMs: number;
  text: string;
  units: number;
  tokens: PageToken[];
};

export type PagingOptions = {
  maxUnits: number;
  shortPhraseUnits: number;
  maxGapMs: number;
  holdMs: number;
  bridgeMs: number;
};

export const DEFAULT_PAGING: PagingOptions = {
  maxUnits: 12,
  shortPhraseUnits: 4,
  maxGapMs: 800,
  // 一页最后一个词说完后再留多久
  holdMs: 400,
  // 两页之间空当小于这个值就让上一页一直留到下一页出现，免得闪
  bridgeMs: 600,
};

type BreakKind = 'none' | 'clause' | 'sentence' | 'hard';

type Word = {display: string; startMs: number; endMs: number; units: number; breakAfter: BreakKind};

type Chunk = {words: Word[]; units: number; breakAfter: BreakKind};

const RANK: Record<BreakKind, number> = {none: 0, clause: 1, sentence: 2, hard: 3};

const stronger = (a: BreakKind, b: BreakKind): BreakKind => (RANK[a] >= RANK[b] ? a : b);

const breakOf = (raw: string): BreakKind => {
  const text = raw.trim();
  if (SENTENCE_END.test(text)) return 'sentence';
  if (CLAUSE_END.test(text)) return 'clause';
  return 'none';
};

const toWords = (captions: readonly Caption[], options: PagingOptions): Word[] => {
  const sorted = [...captions].sort((a, b) => a.startMs - b.startMs);
  const words: Word[] = [];
  for (const caption of sorted) {
    const display = displayText(caption.text);
    const kind = stronger(breakOf(caption.text), caption.pageBreakAfter ? 'hard' : 'none');
    const last = words.at(-1);
    if (!display) {
      // 单独成项的标点：只把断句信息记到前一个词上
      if (last) last.breakAfter = stronger(last.breakAfter, kind);
      continue;
    }
    const startMs = Math.max(0, caption.startMs);
    const endMs = Math.max(startMs, caption.endMs);
    if (last && startMs - last.endMs > options.maxGapMs) {
      last.breakAfter = 'hard';
    }
    words.push({display, startMs, endMs, units: textUnits(display), breakAfter: kind});
  }
  return words;
};

const toPhrases = (words: Word[]): Chunk[] => {
  const phrases: Chunk[] = [];
  let current: Word[] = [];
  for (const word of words) {
    current.push(word);
    if (word.breakAfter !== 'none') {
      phrases.push(makeChunk(current));
      current = [];
    }
  }
  if (current.length) phrases.push(makeChunk(current));
  return phrases;
};

const makeChunk = (words: Word[]): Chunk => ({
  words,
  units: words.reduce((sum, w) => sum + w.units, 0),
  breakAfter: words.at(-1)?.breakAfter ?? 'none',
});

// 超长短语按词边界切：先保证页数最少，再让每页字数尽量接近平均
const splitLong = (phrase: Chunk, maxUnits: number): Chunk[] => {
  if (phrase.units <= maxUnits || phrase.words.length < 2) return [phrase];
  const words = phrase.words;
  const ideal = phrase.units / Math.ceil(phrase.units / maxUnits);
  const best: number[] = [0];
  const from: number[] = [0];
  for (let i = 1; i <= words.length; i++) {
    best[i] = Infinity;
    let units = 0;
    for (let j = i - 1; j >= 0; j--) {
      units += words[j]!.units;
      if (units > maxUnits && i - j > 1) break;
      const cost = best[j]! + 1000 + (units - ideal) ** 2;
      if (cost < best[i]!) {
        best[i] = cost;
        from[i] = j;
      }
    }
  }
  const chunks: Chunk[] = [];
  for (let i = words.length; i > 0; i = from[i]!) {
    chunks.unshift(makeChunk(words.slice(from[i]!, i)));
  }
  return chunks;
};

const mergeShort = (chunks: Chunk[], options: PagingOptions): Chunk[] => {
  const pages: Chunk[] = [];
  let i = 0;
  while (i < chunks.length) {
    let page = chunks[i]!;
    i++;
    if (page.units < options.shortPhraseUnits) {
      const prev = pages.at(-1);
      const next = chunks[i];
      const fitsPrev = prev && prev.breakAfter !== 'hard' && prev.units + page.units <= options.maxUnits;
      const fitsNext = next && page.breakAfter !== 'hard' && page.units + next.units <= options.maxUnits;
      // 句末的短句（“对吧？”）跟前一页走，其余（“所以，”）跟后一页走
      if (page.breakAfter === 'sentence' && fitsPrev) {
        pages[pages.length - 1] = makeChunk([...prev.words, ...page.words]);
        continue;
      }
      if (fitsNext) {
        page = makeChunk([...page.words, ...next.words]);
        i++;
      } else if (fitsPrev) {
        pages[pages.length - 1] = makeChunk([...prev.words, ...page.words]);
        continue;
      }
    }
    pages.push(page);
  }
  return pages;
};

export const buildPages = (
  captions: readonly Caption[],
  overrides: Partial<PagingOptions> = {},
): CaptionPage[] => {
  const options = {...DEFAULT_PAGING, ...overrides};
  const words = toWords(captions, options);
  const chunks = toPhrases(words).flatMap((phrase) => splitLong(phrase, options.maxUnits));
  const merged = mergeShort(chunks, options);

  const pages: CaptionPage[] = merged.map((chunk) => {
    const tokens: PageToken[] = chunk.words.map((word, index) => {
      const next = chunk.words[index + 1];
      const gap = next && (word.breakAfter !== 'none' || needsSpace(word.display, next.display)) ? ' ' : '';
      const text = word.display + gap;
      return {text, startMs: word.startMs, endMs: word.endMs, pieces: [{text, highlight: false}]};
    });
    const text = tokens.map((t) => t.text).join('');
    return {
      startMs: tokens[0]!.startMs,
      endMs: tokens.at(-1)!.endMs,
      text,
      units: textUnits(text),
      tokens,
    };
  });

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!;
    const next = pages[i + 1];
    let endMs = page.endMs + options.holdMs;
    if (next) {
      endMs = next.startMs - endMs < options.bridgeMs ? next.startMs : endMs;
      endMs = Math.min(endMs, next.startMs);
    }
    page.endMs = Math.max(endMs, page.startMs + 1);
  }
  return pages;
};

const sameChar = (a: string, b: string) => a === b || a.toLowerCase() === b.toLowerCase();

const overlapMs = (aStart: number, aEnd: number, bStart: number, bEnd: number) =>
  Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));

// 把 highlights 标到页里的字上：优先在页文字里找原词（时间最贴近的那一处），找不到再按时间落到词上
export const markHighlights = (pages: CaptionPage[], highlights: readonly Highlight[]): CaptionPage[] => {
  return pages.map((page) => {
    const chars: {ch: string; token: number; separator: boolean}[] = [];
    page.tokens.forEach((token, index) => {
      const glyphs = Array.from(token.text);
      const body = Array.from(token.text.trimEnd()).length;
      glyphs.forEach((ch, k) => chars.push({ch, token: index, separator: k >= body}));
    });
    // 0 不高亮，1 关键词，2 要害词（要害词优先）
    const marked = chars.map(() => 0);

    for (const h of highlights) {
      if (overlapMs(h.startMs, h.endMs, page.startMs, page.endMs) <= 0) continue;
      const level = h.tone === 'alert' ? 2 : 1;
      const needle = Array.from(h.text.trim());
      if (!needle.length) continue;
      let bestAt = -1;
      let bestOverlap = -1;
      for (let at = 0; at + needle.length <= chars.length; at++) {
        if (!needle.every((ch, k) => sameChar(chars[at + k]!.ch, ch))) continue;
        const first = page.tokens[chars[at]!.token]!;
        const last = page.tokens[chars[at + needle.length - 1]!.token]!;
        const overlap = overlapMs(first.startMs, last.endMs, h.startMs, h.endMs);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestAt = at;
        }
      }
      if (bestAt >= 0) {
        for (let k = 0; k < needle.length; k++) marked[bestAt + k] = Math.max(marked[bestAt + k]!, level);
        continue;
      }
      chars.forEach((c, k) => {
        const token = page.tokens[c.token]!;
        const span = Math.max(1, token.endMs - token.startMs);
        if (!c.separator && overlapMs(token.startMs, token.endMs, h.startMs, h.endMs) > span / 2) {
          marked[k] = Math.max(marked[k]!, level);
        }
      });
    }

    const tokens = page.tokens.map((token, index) => {
      const pieces: CaptionPiece[] = [];
      chars.forEach((c, k) => {
        if (c.token !== index) return;
        const level = marked[k]!;
        const last = pieces.at(-1);
        const lastLevel = last ? (last.alert ? 2 : last.highlight ? 1 : 0) : -1;
        if (last && lastLevel === level) last.text += c.ch;
        else pieces.push(level === 2 ? {text: c.ch, highlight: true, alert: true} : {text: c.ch, highlight: level === 1});
      });
      return {...token, pieces};
    });
    return {...page, tokens};
  });
};

// 当前正在说的词：最后一个已开始的词，说完后最多再亮 250ms
export const activeTokenIndex = (page: CaptionPage, timeMs: number): number => {
  let index = -1;
  page.tokens.forEach((token, k) => {
    if (token.startMs <= timeMs) index = k;
  });
  if (index < 0) return -1;
  const token = page.tokens[index]!;
  const next = page.tokens[index + 1];
  const until = Math.min(token.endMs + 250, next ? next.startMs : Infinity);
  return timeMs < Math.max(until, token.endMs) ? index : -1;
};
