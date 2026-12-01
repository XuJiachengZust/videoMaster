// 对话顶栏的“快速｜专家”开关（docs/mvp.md“视频的模式：快速和专家”）：绑了视频才有；切到专家先问一句；
// 有工程的专家视频锁在专家；没有工程的能直接切回快速；切不成的原因安静地写出来。
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContentItem } from '../src/api/types.ts';
import { ChatHeader } from '../src/components/ChatHeader.tsx';
import { EXPERT_CONFIRM, EXPERT_LOCKED } from '../src/lib/viewmode.ts';
import { DataCtx, type Data } from '../src/state/data.tsx';
import { UiCtx, type Ui } from '../src/state/ui.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function stubApi(routes: Record<string, () => Response>) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method || 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
      const hit = routes[`${method} ${url}`];
      return hit ? hit() : json({ error: '没有这个接口' }, 404);
    }),
  );
  return calls;
}

async function mountHeader(content: ContentItem | null) {
  const contents = content ? [content] : [];
  const data = {
    version: 0,
    contents,
    contentMap: new Map(contents.map((c) => [c.id, c])),
    sessions: [],
    refresh: { contents: vi.fn() },
    bump: vi.fn(),
    setContentMode: vi.fn(),
    isRunning: () => false,
  } as unknown as Data;
  const ui = {
    contentId: content?.id ?? null,
    sessionId: null,
    panel: null,
    railDocked: true,
    layout: 'desktop',
    bench: null,
    togglePanel: vi.fn(),
    openPanel: vi.fn(),
    openBench: vi.fn(),
    closeBench: vi.fn(),
    setRailOpen: vi.fn(),
    go: vi.fn(),
  } as unknown as Ui;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <DataCtx.Provider value={data}>
        <UiCtx.Provider value={ui}>
          <ChatHeader running={false} />
        </UiCtx.Provider>
      </DataCtx.Provider>,
    ),
  );
  await flush();
  return { box: host, data };
}

const radio = (box: HTMLElement, label: '快速' | '专家') =>
  [...box.querySelectorAll<HTMLButtonElement>('.mode-seg button')].find((b) => b.textContent?.trim() === label)!;
const btn = (box: HTMLElement, text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

const fast: ContentItem = { id: 'CNT-0002', title: '开店三年才明白的事', stage: '选题', status: '进行中', mode: 'fast', studio: 'none' } as ContentItem;
const expertNone: ContentItem = { ...fast, mode: 'expert', studio: 'none' } as ContentItem;
const expertReady: ContentItem = { ...fast, id: 'CNT-0001', mode: 'expert', studio: 'ready' } as ContentItem;

describe('对话顶栏的“快速｜专家”开关', () => {
  it('没绑视频的对话（新视频首页）没有开关', async () => {
    const { box } = await mountHeader(null);
    expect(box.querySelector('.mode-seg')).toBeNull();
  });

  it('快速模式的视频：常驻显示，快速亮着；点“专家”先问一句，“先不切”什么都不发', async () => {
    const calls = stubApi({});
    const { box } = await mountHeader(fast);
    expect(radio(box, '快速').getAttribute('aria-checked')).toBe('true');
    expect(radio(box, '专家').getAttribute('aria-checked')).toBe('false');
    await act(async () => radio(box, '专家').click());
    const pop = box.querySelector('.mode-pop')!;
    expect(pop.textContent).toContain('切到专家模式？');
    expect(pop.textContent).toContain(EXPERT_CONFIRM);
    await act(async () => btn(box, '先不切')!.click());
    expect(box.querySelector('.mode-pop')).toBeNull();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('确认后调接口、更新本地的视频模式', async () => {
    const calls = stubApi({ 'POST /api/contents/CNT-0002/mode': () => json({ id: 'CNT-0002', mode: 'expert', studio: 'none' }) });
    const { box, data } = await mountHeader(fast);
    await act(async () => radio(box, '专家').click());
    await act(async () => btn(box, '切到专家模式')!.click());
    await flush();
    expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', url: '/api/contents/CNT-0002/mode', body: { mode: 'expert' } });
    expect(data.setContentMode).toHaveBeenCalledWith('CNT-0002', 'expert');
    expect(box.querySelector('.mode-pop')).toBeNull();
  });

  it('专家模式、已经有工程：锁在专家，“快速”点不了，悬停说明为什么', async () => {
    stubApi({});
    const { box } = await mountHeader(expertReady);
    expect(radio(box, '专家').getAttribute('aria-checked')).toBe('true');
    expect(radio(box, '快速').disabled).toBe(true);
    expect(radio(box, '快速').title).toBe(EXPERT_LOCKED);
  });

  it('专家模式、还没有工程：点“快速”直接切回，不用确认', async () => {
    const calls = stubApi({ 'POST /api/contents/CNT-0002/mode': () => json({ id: 'CNT-0002', mode: 'fast', studio: 'none' }) });
    const { box, data } = await mountHeader(expertNone);
    expect(radio(box, '快速').disabled).toBe(false);
    await act(async () => radio(box, '快速').click());
    await flush();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ mode: 'fast' });
    expect(data.setContentMode).toHaveBeenCalledWith('CNT-0002', 'fast');
  });

  it('切回被拒（409）：runner 给的原因安静地写在开关下面', async () => {
    stubApi({ 'POST /api/contents/CNT-0002/mode': () => json({ error: EXPERT_LOCKED }, 409) });
    const { box } = await mountHeader(expertNone);
    await act(async () => radio(box, '快速').click());
    await flush();
    expect(box.querySelector('.mode-why')!.textContent).toBe(EXPERT_LOCKED);
  });
});
