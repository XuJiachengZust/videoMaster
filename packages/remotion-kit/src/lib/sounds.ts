// 什么时候响什么音效（纯函数）：风格 audio.sfx 按事件自动配（强调大字、字卡、插入、标注、印章、进度标签、切版式），
// 再加上 props.sounds 里点名的。同一个音效 120ms 内只响一次。时间都按粗剪片时间线。
import {layoutChanges, type LayoutSpan} from '../scene.ts';
import type {SoundName} from '../schema.ts';
import type {StyleSpec} from '../style.ts';
import {quoteMarkMs, quoteStampMs} from './quote.ts';
import {annotationMs, cardMarkMs, cardStampMs, diagramTimes} from './timing.ts';

export type SoundEvent = {atMs: number; sound?: SoundName | undefined; url?: string | undefined; volume: number};

type Input = {
  highlights: readonly {startMs: number; pop?: boolean | undefined}[];
  cards: readonly {startMs: number; items: {mark?: string | undefined; atMs?: number | undefined}[]; stamp?: {atMs?: number | undefined} | undefined}[];
  inserts: readonly {startMs: number; annotations: {type: string; atMs?: number | undefined}[]}[];
  // 原文摘录卡（出现按 insert，标注按 mark，印章按 stamp）、数据卡片（出现按 card）
  quotes?: readonly {startMs: number; marks: {type?: string | undefined; atMs?: number | undefined}[]; stamp?: {atMs?: number | undefined} | undefined}[];
  dataCards?: readonly {startMs: number}[];
  progress: {items: {atMs: number}[]} | null;
  diagrams: readonly {startMs: number; nodes: {id: string; atMs?: number | undefined}[]; links: {from: string; to: string; atMs?: number | undefined}[]}[];
  headlines: readonly {startMs: number}[];
  layouts: readonly LayoutSpan[];
  sounds: readonly {atMs: number; sound?: SoundName | undefined; url?: string | undefined; volume?: number | undefined}[];
};

export const soundEvents = (style: StyleSpec, input: Input, durationMs: number): SoundEvent[] => {
  const sfx = style.audio.sfx;
  const volume = style.audio.sfxVolume;
  const auto: {atMs: number; sound: SoundName | 'none'}[] = [];
  const add = (atMs: number, sound: SoundName | 'none') => {
    if (sound !== 'none') auto.push({atMs, sound});
  };
  for (const h of input.highlights) if (h.pop) add(h.startMs, sfx.pop);
  for (const card of input.cards) {
    add(card.startMs, sfx.card);
    card.items.forEach((item, i) => {
      if (item.mark) add(cardMarkMs(style, card, i), sfx.mark);
    });
    if (card.stamp) add(cardStampMs(style, card), sfx.stamp);
  }
  for (const insert of input.inserts) {
    add(insert.startMs, sfx.insert);
    insert.annotations.forEach((a, i) => add(annotationMs(insert, i), a.type === 'stamp' ? sfx.stamp : sfx.mark));
  }
  for (const quote of input.quotes ?? []) {
    add(quote.startMs, sfx.insert);
    quote.marks.forEach((m, i) => add(quoteMarkMs(quote, i), m.type === 'stamp' ? sfx.stamp : sfx.mark));
    if (quote.stamp) add(quoteStampMs(quote), sfx.stamp);
  }
  for (const card of input.dataCards ?? []) add(card.startMs, sfx.card);
  for (const item of input.progress?.items ?? []) add(item.atMs, sfx.step);
  for (const diagram of input.diagrams) {
    add(diagram.startMs, sfx.card);
    for (const at of diagramTimes(style, diagram).links) add(at, sfx.mark);
  }
  for (const h of input.headlines) add(h.startMs, sfx.card);
  for (const change of layoutChanges(input.layouts)) add(change.atMs, sfx.layout);

  auto.sort((a, b) => a.atMs - b.atMs);
  const events: SoundEvent[] = [];
  const last = new Map<string, number>();
  for (const e of auto) {
    if (e.sound === 'none' || e.atMs >= durationMs) continue;
    const prev = last.get(e.sound);
    if (prev !== undefined && e.atMs - prev < 120) continue;
    last.set(e.sound, e.atMs);
    events.push({atMs: e.atMs, sound: e.sound, volume});
  }
  for (const s of input.sounds) {
    if (s.atMs < durationMs) events.push({atMs: s.atMs, sound: s.sound, url: s.url, volume: s.volume ?? volume});
  }
  return events.sort((a, b) => a.atMs - b.atMs);
};
