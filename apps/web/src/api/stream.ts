// 一个会话的事件：先拉历史，再连 SSE；断线后补拉缺的事件再重连。去重交给 mergeEvents（按 seq）。
import { api, ApiError, streamUrl } from './client.ts';
import type { SessionEvent } from './types.ts';

export type StreamState = 'loading' | 'open' | 'retrying' | 'closed';

export interface StreamHandlers {
  /** 新到的一批事件（可能和已有的重复，调用方按 seq 去重）。 */
  onEvents(events: SessionEvent[], live: boolean): void;
  /** 第一次拉到历史之后调用一次。 */
  onLoaded?(): void;
  onState?(state: StreamState): void;
  /** 401 这类没法靠重试恢复的错误。 */
  onFatal?(error: ApiError): void;
}

export interface StreamOptions {
  /** 当前已有的最大 seq，用来补拉和重连。 */
  lastSeq(): number;
  createEventSource?: (url: string) => EventSource;
  minDelay?: number;
  maxDelay?: number;
}

export function openSessionStream(id: string, h: StreamHandlers, opts: StreamOptions): () => void {
  const make = opts.createEventSource || ((url: string) => new EventSource(url));
  const minDelay = opts.minDelay ?? 1000;
  const maxDelay = opts.maxDelay ?? 15000;
  let es: EventSource | null = null;
  let closed = false;
  let loaded = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const retry = () => {
    if (closed) return;
    es?.close();
    es = null;
    h.onState?.('retrying');
    const delay = Math.min(maxDelay, minDelay * 2 ** attempt++);
    timer = setTimeout(connect, delay);
  };

  const fail = (err: unknown) => {
    if (closed) return;
    if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
      closed = true;
      h.onState?.('closed');
      h.onFatal?.(err);
      return;
    }
    retry();
  };

  async function connect() {
    if (closed) return;
    try {
      // 先补拉：首次就是全部历史，重连时是断线期间漏掉的。
      const events = await api.events(id, opts.lastSeq());
      if (closed) return;
      h.onEvents(events, loaded);
      if (!loaded) {
        loaded = true;
        h.onLoaded?.();
      }
    } catch (err) {
      fail(err);
      return;
    }
    const source = make(streamUrl(id, opts.lastSeq()));
    es = source;
    source.onopen = () => {
      attempt = 0;
      h.onState?.('open');
      // 历史和连上之间可能漏了几条，再补一次。
      api.events(id, opts.lastSeq()).then((ev) => !closed && h.onEvents(ev, true), () => {});
    };
    source.onmessage = (m) => {
      try {
        const ev = JSON.parse(m.data);
        if (ev && typeof ev.seq === 'number') h.onEvents([ev], true);
      } catch {
        /* 心跳或格式不对的行 */
      }
    };
    source.onerror = () => {
      if (es === source) retry();
    };
  }

  h.onState?.('loading');
  void connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    es?.close();
    es = null;
  };
}
