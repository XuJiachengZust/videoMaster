import type { SessionEvent } from '../api/types.ts';

function valid(e: unknown): e is SessionEvent {
  return !!e && typeof e === 'object' && typeof (e as SessionEvent).seq === 'number' && typeof (e as SessionEvent).kind === 'string';
}

/**
 * 把新到的事件并进已有列表：按 seq 去重、按 seq 排序。
 * 没有新事件时原样返回旧数组，方便 React 判断不用重渲。
 */
export function mergeEvents(current: SessionEvent[], incoming: unknown[]): SessionEvent[] {
  const fresh = incoming.filter(valid);
  if (!fresh.length) return current;
  const seen = new Set(current.map((e) => e.seq));
  const added: SessionEvent[] = [];
  for (const e of fresh) {
    if (seen.has(e.seq)) continue;
    seen.add(e.seq);
    added.push(e);
  }
  if (!added.length) return current;
  const last = current.length ? current[current.length - 1].seq : -Infinity;
  added.sort((a, b) => a.seq - b.seq);
  if (added[0].seq > last) return current.concat(added);
  return current.concat(added).sort((a, b) => a.seq - b.seq);
}

export function lastSeq(events: SessionEvent[]): number {
  return events.length ? events[events.length - 1].seq : 0;
}

/** 最后一条用户消息之后还没有 turn_end：这一轮按事件看还没结束。 */
export function turnOpen(events: SessionEvent[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const k = events[i].kind;
    if (k === 'turn_end') return false;
    if (k === 'user') return true;
  }
  return false;
}
