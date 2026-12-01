// 关系图的节点位置（纯函数）：props 里写了 x、y 就照写的放；都没写就按连线自动分层：
// 没有箭头指向的节点（如“老板”）在第一层，按连线一层层往下（direction 是 across 时往右）排，每层均匀排开。
// 坐标是图区里的比例（0–1，节点中心）。

type NodeLike = {id: string; x?: number | undefined; y?: number | undefined};
type LinkLike = {from: string; to: string};

// 自动分层的层数和最宽一层的节点数（选上下排还是左右排用）
export const diagramLayers = (nodes: readonly NodeLike[], links: readonly LinkLike[]) => {
  const rows = layerRows(nodes, links);
  return {layers: rows.length, breadth: Math.max(1, ...rows.map((row) => row.length))};
};

const layerRows = (nodes: readonly NodeLike[], links: readonly LinkLike[]): string[][] => {
  const ids = nodes.map((n) => n.id);
  const incoming = new Set(links.map((l) => l.to));
  const roots = ids.filter((id) => !incoming.has(id));
  const depth = new Map<string, number>();
  const queue = (roots.length ? roots : ids.slice(0, 1)).map((id) => {
    depth.set(id, 0);
    return id;
  });
  while (queue.length) {
    const id = queue.shift()!;
    for (const link of links) {
      if (link.from !== id || depth.has(link.to)) continue;
      depth.set(link.to, depth.get(id)! + 1);
      queue.push(link.to);
    }
  }
  // 起点够不到的（只在环里的）放最后一层
  const maxDepth = Math.max(0, ...depth.values());
  for (const id of ids) if (!depth.has(id)) depth.set(id, maxDepth + 1);
  const rows: string[][] = [];
  for (const id of ids) {
    const d = depth.get(id)!;
    (rows[d] ??= []).push(id);
  }
  return rows.filter((row) => row?.length);
};

export const layoutDiagram = (
  nodes: readonly NodeLike[],
  links: readonly LinkLike[],
  direction: 'down' | 'across' = 'down',
): Map<string, {x: number; y: number}> => {
  const placed = new Map<string, {x: number; y: number}>();
  if (nodes.every((n) => n.x !== undefined && n.y !== undefined)) {
    for (const n of nodes) placed.set(n.id, {x: n.x!, y: n.y!});
    return placed;
  }
  layerRows(nodes, links).forEach((row, r, rows) => {
    const along = rows.length === 1 ? 0.5 : 0.14 + (r * 0.72) / (rows.length - 1);
    row.forEach((id, i) => {
      const across = row.length === 1 ? 0.5 : 0.1 + (i * 0.8) / (row.length - 1);
      placed.set(id, direction === 'down' ? {x: across, y: along} : {x: along, y: across});
    });
  });
  return placed;
};

// 同一层（y 相近）最多几个节点，用来定节点大小
export const widestRow = (positions: Iterable<{x: number; y: number}>) => {
  const counts = new Map<number, number>();
  for (const p of positions) {
    const key = Math.round(p.y * 20);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return {widest: Math.max(1, ...counts.values()), rows: Math.max(1, counts.size)};
};
