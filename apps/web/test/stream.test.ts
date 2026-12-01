import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSessionStream } from '../src/api/stream.ts';
import type { SessionEvent } from '../src/api/types.ts';
import { lastSeq, mergeEvents } from '../src/lib/events.ts';
import { build } from './fixtures.ts';

class FakeSource {
  static all: FakeSource[] = [];
  url: string;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
  push(e: SessionEvent) {
    this.onmessage?.({ data: JSON.stringify(e) });
  }
}

const all = build([
  { kind: 'user', text: 'hi', attachments: [] },
  { kind: 'status', text: '在想' },
  { kind: 'assistant', text: '好' },
  { kind: 'turn_end', ok: true, lastAssistantSeq: 3 },
  { kind: 'user', text: '再来', attachments: [] },
]);

/** 假的 /api/sessions/:id/events：返回 seq > after 的事件，server 端“已有”的事件由 known 控制。 */
function fakeFetch(known: () => number, calls: string[]) {
  return vi.fn(async (url: string) => {
    calls.push(url);
    const after = Number(new URL(url, 'http://x').searchParams.get('after'));
    return new Response(JSON.stringify(all.filter((e) => e.seq > after && e.seq <= known())), { status: 200 });
  });
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  FakeSource.all = [];
  vi.unstubAllGlobals();
});

describe('会话事件流', () => {
  it('先拉历史再连 SSE；断线后按最后的 seq 补拉并重连，重复事件被去重', async () => {
    let serverHas = 2;
    const calls: string[] = [];
    vi.stubGlobal('fetch', fakeFetch(() => serverHas, calls));
    let events: SessionEvent[] = [];
    const states: string[] = [];
    let loaded = 0;
    const stop = openSessionStream(
      's1',
      {
        onEvents: (ev) => {
          events = mergeEvents(events, ev);
        },
        onLoaded: () => loaded++,
        onState: (s) => states.push(s),
      },
      { lastSeq: () => lastSeq(events), createEventSource: (u) => new FakeSource(u) as unknown as EventSource, minDelay: 5 },
    );
    await tick(10);
    expect(loaded).toBe(1);
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(calls[0]).toBe('/api/sessions/s1/events?after=0');
    expect(FakeSource.all[0].url).toBe('/api/sessions/s1/stream?after=2');

    // 连上；SSE 推来新事件，也推来一条重复的
    serverHas = 3;
    FakeSource.all[0].onopen?.();
    FakeSource.all[0].push(all[2]);
    FakeSource.all[0].push(all[1]);
    await tick(10);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);

    // 断线期间 server 又多了两条：重连前按 after=3 补拉
    serverHas = 5;
    FakeSource.all[0].onerror?.();
    expect(FakeSource.all[0].closed).toBe(true);
    expect(states).toContain('retrying');
    await tick(30);
    expect(calls).toContain('/api/sessions/s1/events?after=3');
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(FakeSource.all.length).toBe(2);
    expect(FakeSource.all[1].url).toBe('/api/sessions/s1/stream?after=5');
    expect(loaded).toBe(1);

    stop();
    expect(FakeSource.all[1].closed).toBe(true);
  });

  it('401 不再重试，交给 onFatal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 })),
    );
    const fatal = vi.fn();
    const stop = openSessionStream('s1', { onEvents: () => {}, onFatal: fatal }, { lastSeq: () => 0, createEventSource: (u) => new FakeSource(u) as unknown as EventSource, minDelay: 1 });
    await tick(20);
    expect(fatal).toHaveBeenCalledTimes(1);
    expect(fatal.mock.calls[0][0].message).toBe('链接失效了，请用工作台启动时打印的链接重新打开');
    expect(FakeSource.all.length).toBe(0);
    stop();
  });

  it('网络错误会退避重试', async () => {
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        n++;
        if (n < 3) throw new TypeError('network');
        return new Response('[]', { status: 200 });
      }),
    );
    const stop = openSessionStream('s1', { onEvents: () => {} }, { lastSeq: () => 0, createEventSource: (u) => new FakeSource(u) as unknown as EventSource, minDelay: 2, maxDelay: 4 });
    await tick(40);
    expect(n).toBe(3);
    expect(FakeSource.all.length).toBe(1);
    stop();
  });
});
