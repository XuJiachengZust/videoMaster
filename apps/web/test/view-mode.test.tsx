// 模式按对话算（docs/mvp.md“视频的模式：快速和专家”）：没有全局开关；对话绑的视频是专家模式才看过程、“这条视频”面板缺省打开，
// 其余（快速模式的视频、没绑视频的对话、飞书会话）只看结果、面板收起。整个外壳（App）跑一遍，接口用假数据。
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { LiveLine } from '../src/components/LiveLine.tsx';
import { deriveView } from '../src/lib/derive.ts';
import type { AgentState } from '../src/lib/derive.ts';
import { build } from './fixtures.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** 一轮完整的对话：开头的 user 事件 mode 由参数给（老会话是 boss／process，新的是 fast／expert）。 */
const turn = (mode: string) =>
  build([
    { kind: 'user', text: '把口播稿写出来', mode, source: 'web', attachments: [] } as never,
    { kind: 'status', text: '正在写口播稿' },
    { kind: 'tool', toolUseId: 't1', name: 'Skill', summary: '使用 skill video-script' },
    { kind: 'tool_result', toolUseId: 't1', isError: false, summary: '完成' },
    { kind: 'assistant', text: '先看了一遍资料，开头用一个问题。' },
    { kind: 'agent', id: 'a1', status: 'running', name: '审稿员工' },
    { kind: 'agent_activity', agentId: 'a1', text: '核对三处数字' },
    { kind: 'agent', id: 'a1', status: 'done', name: '审稿员工', summary: '数字都对得上' },
    { kind: 'assistant', text: '口播稿写好了，念下来大约 50 秒。' },
    { kind: 'turn_end', ok: true, costUsd: 0.1, durationMs: 42000, lastAssistantSeq: 9, denials: [] },
  ]);

const CONTENTS = [
  { id: 'CNT-0005', title: '客户凌晨两点打来电话', stage: '脚本', status: '进行中', mode: 'fast' },
  { id: 'CNT-0007', title: '一台设备的十年', stage: '剪辑', status: '进行中', mode: 'expert' },
];
const session = (id: string, content: string | null, source = 'web') => ({ id, title: id, source, createdAt: '2026-11-04T09:00:00+08:00', updatedAt: '2026-11-04T09:10:00+08:00', running: false, content, videos: content ? [content] : [] });
const SESSIONS = [session('s-fast', 'CNT-0005'), session('s-expert', 'CNT-0007'), session('s-old', 'CNT-0007'), session('s-feishu', 'CNT-0007', 'feishu'), session('s-loose', null)];
const EVENTS: Record<string, unknown[]> = {
  's-fast': turn('fast'),
  's-expert': turn('expert'),
  // 老会话：全局模式时代记下的 boss／process
  's-old': turn('process'),
  's-feishu': turn('boss'),
  's-loose': turn('boss'),
};

let calls: { method: string; url: string; body: unknown }[] = [];
function stubApi() {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method || 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
      const path = url.split('?')[0];
      if (path === '/api/sessions') return json(SESSIONS);
      if (path === '/api/contents') return json(CONTENTS);
      if (path === '/api/decisions' || path === '/api/ips' || path === '/api/accounts' || path === '/api/styles' || path === '/api/materials') return json([]);
      if (path === '/api/usage') return json({ totalCostUsd: 0, renderSeconds: 0, turns: 0 });
      const ev = /^\/api\/sessions\/([^/]+)\/events$/.exec(path);
      if (ev) return json(EVENTS[decodeURIComponent(ev[1])] || []);
      const cd = /^\/api\/contents\/([^/]+)$/.exec(path);
      if (cd) {
        const c = CONTENTS.find((x) => x.id === decodeURIComponent(cd[1]));
        return c ? json({ ...c, files: [], uploads: [], finals: [], decisions: [], sessions: [] }) : json({ error: '没有' }, 404);
      }
      if (/^\/api\/studio\/[^/]+\/versions$/.test(path)) return json([{ version: '001', at: '2026-11-04T09:00:00+08:00', files: ['src/Root.tsx'] }]);
      return json({ error: '没有这个接口' }, 404);
    }),
  );
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
async function open(path: string) {
  history.replaceState(null, '', path);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<App />));
  // 列表、会话事件都拉到
  for (let i = 0; i < 4; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
  return host;
}

beforeEach(() => {
  stubApi();
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('innerWidth', 1440);
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const texts = (box: HTMLElement, sel: string) => [...box.querySelectorAll(sel)].map((e) => e.textContent?.trim());

describe('对话按它绑的视频的模式显示', () => {
  it('专家模式的视频：每段话、操作组、协作员工、用时都显示，“这条视频”面板缺省打开', async () => {
    const box = await open('/chat/s-expert');
    expect(box.querySelector('.app')!.className).toContain('view-expert');
    expect(texts(box, '.msg.assistant .md, .msg.assistant')).toEqual(expect.arrayContaining([expect.stringContaining('先看了一遍资料'), expect.stringContaining('口播稿写好了')]));
    expect(box.querySelector('.ops')).not.toBeNull();
    expect(box.querySelector('.crew-line')!.textContent).toContain('审稿员工');
    expect(box.textContent).toContain('这一轮做完了');
    expect(box.querySelector('aside.panel')).not.toBeNull();
    expect(box.querySelector('.vp-mode')!.textContent).toContain('专家模式');
  });

  it('快速模式的视频：只看每轮最后那条回复，没有操作组和协作员工，面板收起', async () => {
    const box = await open('/chat/s-fast');
    expect(box.querySelector('.app')!.className).toContain('view-fast');
    expect(box.textContent).toContain('口播稿写好了');
    expect(box.textContent).not.toContain('先看了一遍资料');
    expect(box.querySelector('.ops')).toBeNull();
    expect(box.querySelector('.crew-line')).toBeNull();
    expect(box.querySelector('aside.panel')).toBeNull();
  });

  it('没绑视频的对话和飞书会话按快速（飞书会话绑的是专家视频也一样）', async () => {
    let box = await open('/chat/s-loose');
    expect(box.querySelector('.app')!.className).toContain('view-fast');
    expect(box.textContent).not.toContain('先看了一遍资料');
    act(() => root?.unmount());
    host?.remove();
    box = await open('/chat/s-feishu');
    expect(box.querySelector('.app')!.className).toContain('view-fast');
    expect(box.querySelector('.ops')).toBeNull();
  });

  it('老会话里 mode=process 的事件照旧显示，按现在这条视频的模式看', async () => {
    const box = await open('/chat/s-old');
    expect(box.querySelector('.msg.user')!.textContent).toContain('把口播稿写出来');
    expect(box.textContent).toContain('先看了一遍资料');
    expect(box.querySelector('.ops')).not.toBeNull();
  });
});

describe('没有全局开关', () => {
  it('左栏底部只有知识库和账号菜单，页面上不出现 boss／流程模式', async () => {
    const box = await open('/chat/s-fast');
    const foot = box.querySelector('.rail-foot')!;
    expect(foot.querySelector('.mode, [aria-label="显示模式"]')).toBeNull();
    expect([...foot.children].map((c) => c.className)).toEqual(['pl kb-link', 'acct']);
    expect(box.textContent).not.toMatch(/boss|流程模式/);
  });

  it('旧地址里的 ?mode= 去掉，本机记的模式清掉；换对话时也不写进地址', async () => {
    localStorage.setItem('vc-mode', 'process');
    const box = await open('/chat/s-fast?mode=process');
    expect(location.pathname + location.search).toBe('/chat/s-fast');
    expect(localStorage.getItem('vc-mode')).toBeNull();
    // 进的是快速视频：?mode=process 不会让它按专家显示
    expect(box.querySelector('.ops')).toBeNull();
    const link = [...box.querySelectorAll<HTMLAnchorElement>('.rail a')].find((a) => a.textContent?.includes('一台设备的十年'))!;
    expect(link.getAttribute('href')).toBe('/videos/CNT-0007');
  });
});

describe('老事件和运行行', () => {
  it('mode=boss／process 的老事件和 fast／expert 的新事件看起来一样', () => {
    for (const view of ['fast', 'expert'] as const) {
      const strip = (items: ReturnType<typeof deriveView>) => items.map((i) => `${i.type}:${i.seq}`);
      expect(strip(deriveView(turn('boss'), { mode: view, running: false }))).toEqual(strip(deriveView(turn('fast'), { mode: view, running: false })));
      expect(strip(deriveView(turn('process'), { mode: view, running: false }))).toEqual(strip(deriveView(turn('expert'), { mode: view, running: false })));
    }
    expect(deriveView(turn('process'), { mode: 'fast', running: false }).map((i) => i.type)).toEqual(['user', 'assistant']);
  });

  it('快速模式一行进度加做完的几步和协作员工人数；专家模式展开协作员工时间线', async () => {
    const crew: AgentState[] = [{ id: 'a1', depth: 0, name: '审稿员工', status: 'running', startedAt: new Date().toISOString(), steps: 1, last: '核对三处数字' }];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<LiveLine text="正在审稿" since={null} mode="fast" crew={crew} done={['写好口播稿']} />));
    expect(host.querySelector('.live-done')!.textContent).toContain('写好口播稿');
    expect(host.querySelector('.live-crew')!.textContent).toBe('1 位协作员工在帮忙');
    expect(host.querySelector('.crew-timeline')).toBeNull();
    await act(async () => root!.render(<LiveLine text="正在审稿" since={null} mode="expert" crew={crew} done={['写好口播稿']} />));
    expect(host.querySelector('.live-done')).toBeNull();
    expect(host.querySelector('.crew-timeline')!.textContent).toContain('审稿员工');
  });
});
