import { useEffect, useRef, useState } from 'react';
import { openSessionStream, type StreamState } from '../api/stream.ts';
import type { SessionEvent } from '../api/types.ts';
import { lastSeq, mergeEvents } from '../lib/events.ts';

export interface SessionEventsState {
  id: string | null;
  events: SessionEvent[];
  loaded: boolean;
  conn: StreamState;
  /** 首次加载完时的最大 seq；之后到的事件做进场动效，历史不做。 */
  liveFrom: number;
  error: string | null;
}

const EMPTY: SessionEventsState = { id: null, events: [], loaded: false, conn: 'closed', liveFrom: 0, error: null };

/** 选中会话的事件：历史 + SSE，断线自动重连，按 seq 去重。onLive 收到实时新事件（已去重）。 */
export function useSessionEvents(id: string | null, onLive?: (id: string, fresh: SessionEvent[]) => void): SessionEventsState {
  const [state, setState] = useState<SessionEventsState>(EMPTY);
  const liveRef = useRef(onLive);
  liveRef.current = onLive;

  useEffect(() => {
    if (!id) {
      setState(EMPTY);
      return;
    }
    let events: SessionEvent[] = [];
    setState({ ...EMPTY, id, conn: 'loading' });
    const stop = openSessionStream(
      id,
      {
        onEvents(incoming, live) {
          const next = mergeEvents(events, incoming);
          if (next === events) return;
          const before = new Set(events.map((e) => e.seq));
          events = next;
          setState((s) => (s.id === id ? { ...s, events: next } : s));
          if (live) liveRef.current?.(id, next.filter((e) => !before.has(e.seq)));
        },
        onLoaded() {
          setState((s) => (s.id === id ? { ...s, loaded: true, liveFrom: lastSeq(events) } : s));
        },
        onState(conn) {
          setState((s) => (s.id === id ? { ...s, conn } : s));
        },
        onFatal(err) {
          setState((s) => (s.id === id ? { ...s, loaded: true, error: err.status === 404 ? '这个会话不存在了' : err.message } : s));
        },
      },
      { lastSeq: () => lastSeq(events) },
    );
    return stop;
  }, [id]);

  return state.id === id ? state : { ...EMPTY, id };
}
