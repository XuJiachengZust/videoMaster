// 标注、要点标记、印章、关系图节点和连线什么时候出现（毫秒，按粗剪片时间线）。props 里写了 atMs 就用它，
// 没写的按这里的缺省排。组件画动画和自动配音效都用这里，两边对得上。纯函数，Node 也能用。
import type {StyleSpec} from '../style.ts';

type CardLike = {
  startMs: number;
  items: {atMs?: number | undefined}[];
  stamp?: {atMs?: number | undefined} | undefined;
};

// 要点一条条出来：卡片入场走到一半开始，间隔 cards.itemStaggerMs；标记在要点出来后约 130ms 画上
export const cardItemMs = (style: StyleSpec, card: {startMs: number}, index: number) =>
  card.startMs + style.cards.enter.durationMs * 0.5 + index * style.cards.itemStaggerMs;

export const cardMarkMs = (style: StyleSpec, card: CardLike, index: number) =>
  card.items[index]?.atMs ?? cardItemMs(style, card, index) + 130;

// 印章：没写 atMs 的，等要点都出来后再盖
export const cardStampMs = (style: StyleSpec, card: CardLike) =>
  card.stamp?.atMs ?? cardItemMs(style, card, card.items.length) + 330;

// 图上的标注：素材出现半秒后一个接一个，间隔 400ms
export const annotationMs = (insert: {startMs: number; annotations: {atMs?: number | undefined}[]}, index: number) =>
  insert.annotations[index]?.atMs ?? insert.startMs + 500 + index * 400;

type DiagramLike = {
  startMs: number;
  nodes: {id: string; atMs?: number | undefined}[];
  links: {from: string; to: string; atMs?: number | undefined}[];
};

// 关系图：节点从图出现 200ms 后一个接一个（间隔 diagram.staggerMs）；连线等两头的节点都出来后再画
export const diagramTimes = (style: StyleSpec, diagram: DiagramLike) => {
  const step = style.diagram.staggerMs;
  const nodes = diagram.nodes.map((node, i) => node.atMs ?? diagram.startMs + 200 + i * step);
  const nodeAt = new Map(diagram.nodes.map((node, i) => [node.id, nodes[i]!]));
  let last = Math.max(...nodes);
  const links = diagram.links.map((link) => {
    if (link.atMs !== undefined) return link.atMs;
    const ready = Math.max(nodeAt.get(link.from) ?? diagram.startMs, nodeAt.get(link.to) ?? diagram.startMs) + 150;
    // 没写时间的连线也一条接一条，不挤在同一刻
    last = Math.max(ready, Math.min(last + step * 0.6, ready + step * 4));
    return last;
  });
  return {nodes, links};
};
