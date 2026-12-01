// 专家模式的界面：视频面板的模式标签和切换（切到专家先确认、正在准备时等工程、切回快速和 409）、主题一栏、视频工作台（选中变引用标签）、对话里的改前改后。
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompareCard } from '../src/components/CompareCard.tsx';
import { ThemeBlock } from '../src/components/panels/ThemeBlock.tsx';
import { VideoPanel } from '../src/components/panels/VideoPanel.tsx';
import { EXPERT_CONFIRM } from '../src/lib/viewmode.ts';
import { VideoWorkbench } from '../src/components/Workbench.tsx';
import type { CompareEvent, ContentItem } from '../src/api/types.ts';
import { resetPreparing } from '../src/hooks/useStudioReady.ts';
import { DataCtx, type Data } from '../src/state/data.tsx';
import { UiCtx, type Ui } from '../src/state/ui.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
async function mount(el: React.ReactElement, data: Data, ui: Ui) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <DataCtx.Provider value={data}>
        <UiCtx.Provider value={ui}>{el}</UiCtx.Provider>
      </DataCtx.Provider>,
    ),
  );
  return host;
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const button = (box: HTMLElement, text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** 按地址回假数据；没写的接口 404。calls 记下每个请求（方法、地址、请求体）。 */
function stubApi(routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const hit = routes[`${method} ${url}`];
    return hit ? hit(init) : json({ error: '没有这个接口' }, 404);
  });
  vi.stubGlobal('fetch', fetch);
  return calls;
}

function dataOf(contents: ContentItem[], over: Partial<Data> = {}): Data {
  return {
    version: 0,
    contents,
    contentMap: new Map(contents.map((c) => [c.id, c])),
    ips: [],
    styles: [],
    accounts: [],
    decisions: [],
    materials: [],
    sessions: [],
    refresh: { styles: vi.fn(), contents: vi.fn() },
    bump: vi.fn(),
    setContentMode: vi.fn(),
    ...over,
  } as unknown as Data;
}

function uiOf(over: Partial<Ui> = {}) {
  return {
    contentId: 'CNT-0005',
    draftKey: 'k',
    refs: [],
    layout: 'desktop',
    bench: null,
    act: vi.fn(),
    addRef: vi.fn(),
    openBench: vi.fn(),
    closeBench: vi.fn(),
    openPanel: vi.fn(),
    openPrompter: vi.fn(),
    go: vi.fn(),
    ...over,
  } as unknown as Ui & Record<'act' | 'addRef' | 'openBench' | 'closeBench' | 'clearExpertAsk', ReturnType<typeof vi.fn>>;
}

const fast: ContentItem = { id: 'CNT-0005', title: '客户凌晨两点打来电话', stage: '剪辑', status: '进行中', mode: 'fast' };
const expert: ContentItem = { id: 'CNT-0007', title: '一台设备的十年', stage: '剪辑', status: '进行中', mode: 'expert' };
const detailOf = (c: ContentItem, withMode = true) => {
  const { mode, ...rest } = c;
  return { ...rest, ...(withMode ? { mode } : {}), style: { id: 'variety', name: '综艺花字', from: 'content' }, files: [], uploads: [], finals: [], decisions: [], sessions: [] };
};
const theme = (target: string, over: Record<string, unknown> = {}) => ({
  target,
  mode: 'fast',
  base: 'variety',
  overrides: {},
  resolved: { fonts: { title: 'sans', body: 'sans' }, colors: { accent: '#FF2E88', accent2: '#FFE14D' } },
  ...over,
});
const FONTS = [
  { id: 'sans', name: '思源黑体', use: '字幕、正文都稳', available: true, preview: 'data/media/_styles/fonts/sans.jpg' },
  { id: 'wenkai', name: '霞鹜文楷', use: '温和的标题', available: true, preview: 'data/media/_styles/fonts/wenkai.jpg' },
  { id: 'mono', name: '等宽', use: '编号', available: true, preview: 'data/media/_styles/fonts/mono.jpg' },
];

/** 视频面板放在一个能改模式的外壳里：setContentMode 真的改列表（和 DataProvider 一样），别的照 dataOf。 */
function ModeHarness({ initial, over, ui, cid }: { initial: ContentItem[]; over?: Partial<Data>; ui: Ui; cid: string }) {
  const [contents, setContents] = useState(initial);
  const data = dataOf(contents, { setContentMode: (id: string, mode: 'fast' | 'expert') => setContents((l) => l.map((c) => (c.id === id ? { ...c, mode } : c))), ...over });
  return (
    <DataCtx.Provider value={data}>
      <UiCtx.Provider value={ui}>
        <VideoPanel contentId={cid} tab={null} onTab={() => {}} />
      </UiCtx.Provider>
    </DataCtx.Provider>
  );
}
async function mountPanel(initial: ContentItem[], cid: string, ui: Ui, over?: Partial<Data>) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<ModeHarness initial={initial} over={over} ui={ui} cid={cid} />));
  return host;
}
const panelApi = (c: ContentItem, extra: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {}) => ({
  [`GET /api/contents/${c.id}`]: () => json(detailOf(c)),
  [`GET /api/themes/${c.id}`]: () => json(theme(c.id, { mode: c.mode })),
  'GET /api/fonts': () => json(FONTS),
  ...extra,
});
const VERSION = { version: '001', at: '2026-11-04T09:00:00+08:00', files: ['src/Root.tsx'] };

describe('视频面板：快速还是专家', () => {
  afterEach(() => resetPreparing());

  it('快速模式的视频：“切到专家模式”先问一句，“先不切”什么都不发', async () => {
    const calls = stubApi(panelApi(fast));
    const box = await mountPanel([fast], 'CNT-0005', uiOf());
    await flush();
    expect(box.querySelector('.vp-mode')!.textContent).toContain('快速模式');
    expect(button(box, '打开视频工作台')).toBeUndefined();
    await act(async () => button(box, '切到专家模式')!.click());
    const ask = box.querySelector('.vp-confirm')!;
    expect(ask.textContent).toContain('切到专家模式？');
    expect(ask.textContent).toContain(EXPERT_CONFIRM);
    expect(EXPERT_CONFIRM).toContain('视频工作台里逐帧精修');
    expect(EXPERT_CONFIRM).toContain('视频工作台里逐帧精修');
    await act(async () => button(box, '先不切')!.click());
    expect(box.querySelector('.vp-confirm')).toBeNull();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('确认后调接口；runner 说 preparing：写“正在准备视频工作台…”，一直查到有工程，换成“打开视频工作台”', async () => {
    vi.useFakeTimers();
    let versions: unknown[] = [];
    const calls = stubApi(
      panelApi(fast, {
        'POST /api/contents/CNT-0005/mode': () => json({ id: 'CNT-0005', mode: 'expert', studio: 'preparing' }),
        'GET /api/studio/CNT-0005/versions': () => json(versions),
      }),
    );
    const ui = uiOf();
    const box = await mountPanel([fast], 'CNT-0005', ui);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    await act(async () => button(box, '切到专家模式')!.click());
    await act(async () => box.querySelector<HTMLButtonElement>('.vp-confirm .btn.primary')!.click());
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', url: '/api/contents/CNT-0005/mode', body: { mode: 'expert' } });
    expect(box.querySelector('.vp-mode')!.textContent).toContain('专家模式');
    expect(box.querySelector('.vp-mode-prep')!.textContent).toBe('正在准备视频工作台…');
    expect(button(box, '打开视频工作台')).toBeUndefined();
    // 还在准备：接着查
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(box.querySelector('.vp-mode-prep')).not.toBeNull();
    const polls = calls.filter((c) => c.url === '/api/studio/CNT-0005/versions').length;
    expect(polls).toBeGreaterThanOrEqual(2);
    versions = [VERSION];
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(box.querySelector('.vp-mode-prep')).toBeNull();
    await act(async () => button(box, '打开视频工作台')!.click());
    expect(ui.openBench).toHaveBeenCalledWith('CNT-0005');
    // 好了就不再查
    const after = calls.filter((c) => c.url === '/api/studio/CNT-0005/versions').length;
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(calls.filter((c) => c.url === '/api/studio/CNT-0005/versions').length).toBe(after);
  });

  it('专家模式的视频有工程（列表说是专家，详情还没带 mode 也算）：能打开视频工作台，开着时写“工作台开着”，不给切回快速', async () => {
    stubApi({ ...panelApi(expert), 'GET /api/contents/CNT-0007': () => json(detailOf(expert, false)), 'GET /api/studio/CNT-0007/versions': () => json([VERSION]) });
    const ui = uiOf({ contentId: 'CNT-0007' });
    const box = await mountPanel([expert], 'CNT-0007', ui);
    await flush();
    expect(box.querySelector('.vp-mode')!.textContent).toContain('专家模式');
    expect(button(box, '切到专家模式')).toBeUndefined();
    expect(button(box, '切回快速模式')).toBeUndefined();
    await act(async () => button(box, '打开视频工作台')!.click());
    expect(ui.openBench).toHaveBeenCalledWith('CNT-0007');
    act(() => root?.unmount());
    host?.remove();
    const open = await mountPanel([expert], 'CNT-0007', uiOf({ contentId: 'CNT-0007', bench: 'CNT-0007' }));
    await flush();
    expect(open.querySelector('.vp-mode')!.textContent).toContain('工作台开着');
  });

  it('列表接口给了 studio 就用它，不再查版本', async () => {
    const withStudio = { ...expert, studio: 'ready' as const };
    const calls = stubApi(panelApi(withStudio));
    const box = await mountPanel([withStudio], 'CNT-0007', uiOf({ contentId: 'CNT-0007' }));
    await flush();
    expect(button(box, '打开视频工作台')).toBeDefined();
    expect(calls.some((c) => c.url.endsWith('/versions'))).toBe(false);
  });

  it('专家模式还没有工程：说到剪辑以后能精修，不给打开工作台；不显眼地“切回快速模式”，切好变回快速', async () => {
    const calls = stubApi(
      panelApi(expert, {
        'GET /api/studio/CNT-0007/versions': () => json([]),
        'POST /api/contents/CNT-0007/mode': () => json({ id: 'CNT-0007', mode: 'fast', studio: 'none' }),
      }),
    );
    const box = await mountPanel([expert], 'CNT-0007', uiOf({ contentId: 'CNT-0007' }));
    await flush();
    expect(box.querySelector('.vp-mode-note')!.textContent).toBe('到剪辑阶段、数字员工出第一版以后就能在这里精修');
    expect(button(box, '打开视频工作台')).toBeUndefined();
    const back = button(box, '切回快速模式')!;
    expect(back.className).toContain('vp-back');
    await act(async () => back.click());
    await flush();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ mode: 'fast' });
    expect(box.querySelector('.vp-mode')!.textContent).toContain('快速模式');
    expect(button(box, '切到专家模式')).toBeDefined();
  });

  it('切回快速被拒（409，已经有工程了）：安静地写 runner 给的原因，不弹出、不用红色', async () => {
    stubApi(
      panelApi(expert, {
        'GET /api/studio/CNT-0007/versions': () => json([]),
        'POST /api/contents/CNT-0007/mode': () => json({ error: '这条视频已经在视频工作台里精修过，不能退回快速模式' }, 409),
      }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const box = await mountPanel([expert], 'CNT-0007', uiOf({ contentId: 'CNT-0007' }));
    await flush();
    await act(async () => button(box, '切回快速模式')!.click());
    await flush();
    expect(box.querySelector('.vp-mode-why')!.textContent).toBe('这条视频已经在视频工作台里精修过，不能退回快速模式');
    expect(box.querySelector('[role="alert"]')).toBeNull();
    expect(button(box, '切回快速模式')).toBeUndefined();
    expect(box.querySelector('.vp-mode')!.textContent).toContain('专家模式');
    warn.mockRestore();
  });

  it('切到专家没成（不是 409）：只说没切成，不露原因', async () => {
    stubApi(panelApi(fast, { 'POST /api/contents/CNT-0005/mode': () => json({ error: 'spawn vc-studio ENOENT' }, 500) }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const box = await mountPanel([fast], 'CNT-0005', uiOf());
    await flush();
    await act(async () => button(box, '切到专家模式')!.click());
    await act(async () => box.querySelector<HTMLButtonElement>('.vp-confirm .btn.primary')!.click());
    await flush();
    expect(box.querySelector('.vp-mode-why')!.textContent).toBe('没切成，可以再试一次');
    expect(box.textContent).not.toContain('ENOENT');
    warn.mockRestore();
  });

  it('⌘K 里点了“切到专家模式”：面板打开就直接问', async () => {
    stubApi(panelApi(fast));
    const ui = uiOf({ expertAsk: 'CNT-0005', clearExpertAsk: vi.fn() });
    const box = await mountPanel([fast], 'CNT-0005', ui);
    await flush();
    expect(box.querySelector('.vp-confirm')).not.toBeNull();
    expect(ui.clearExpertAsk).toHaveBeenCalled();
  });
});

describe('主题一栏', () => {
  it('收起时一行摘要；点开改颜色没通过：原因安静地写在这一栏里，值退回原来的', async () => {
    const calls = stubApi({
      'GET /api/themes/CNT-0005': () => json(theme('CNT-0005')),
      'GET /api/fonts': () => json(FONTS),
      'PATCH /api/themes/CNT-0005': () => json({ error: 'colors.accent2：和强调色一样，画面上分不出来' }, 400),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const box = await mount(<ThemeBlock contentId="CNT-0005" expert={false} />, dataOf([fast]), uiOf());
    await flush();
    expect(box.querySelector('.theme-sum')!.textContent).toContain('标题 思源黑体　正文 思源黑体');
    await act(async () => box.querySelector<HTMLButtonElement>('.theme-sum')!.click());
    expect(box.textContent).toContain('只改这条视频');
    const hex = box.querySelectorAll<HTMLInputElement>('.color-field .hex')[1];
    expect(hex.value).toBe('#FFE14D');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(hex, '#ff2e88');
      hex.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await flush();
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ set: { 'colors.accent2': '#FF2E88' } });
    expect(box.querySelector('.theme-why')!.textContent).toBe('没生效：第二强调色：和强调色一样，画面上分不出来');
    expect(box.querySelector('[role="alert"]')).toBeNull();
    expect(box.querySelectorAll<HTMLInputElement>('.color-field .hex')[1].value).toBe('#FFE14D');
    // 原始错误只进控制台
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('字体从字体库里挑（不列等宽，有预览图就显示图）；改好了写“改好了”，“随风格”去掉覆盖', async () => {
    let current = theme('CNT-0007', { mode: 'expert' });
    const calls = stubApi({
      'GET /api/themes/CNT-0007': () => json(current),
      'GET /api/fonts': () => json(FONTS),
      'PATCH /api/themes/CNT-0007': (init) => {
        const body = JSON.parse(String(init!.body));
        current = theme('CNT-0007', { mode: 'expert', overrides: body.set ? { fonts: { title: body.set['fonts.title'] } } : {} });
        return json(current);
      },
    });
    const box = await mount(<ThemeBlock contentId="CNT-0007" expert />, dataOf([expert]), uiOf({ contentId: 'CNT-0007' }));
    await flush();
    await act(async () => box.querySelector<HTMLButtonElement>('.theme-sum')!.click());
    expect(box.textContent).toContain('工作台里跟着变');
    await act(async () => box.querySelector<HTMLButtonElement>('.font-btn')!.click());
    const opts = [...box.querySelectorAll<HTMLButtonElement>('.font-list .font-opt')];
    expect(opts.map((o) => o.textContent)).toEqual(['随风格用这条视频的风格自带的字体', '字幕、正文都稳', '温和的标题']);
    expect(opts[2].querySelector('img')!.getAttribute('src')).toBe('/api/files/data/media/_styles/fonts/wenkai.jpg');
    await act(async () => opts[2].click());
    await flush();
    expect(calls.filter((c) => c.method === 'PATCH').at(-1)!.body).toEqual({ set: { 'fonts.title': 'wenkai' } });
    expect(box.querySelector('.theme-note')!.textContent).toBe('改好了');
    expect(box.querySelector('.theme-sum')!.textContent).toContain('标题 霞鹜文楷');
    await act(async () => box.querySelector<HTMLButtonElement>('.font-btn')!.click());
    await act(async () => box.querySelector<HTMLButtonElement>('.font-list .follow-opt')!.click());
    await flush();
    expect(calls.filter((c) => c.method === 'PATCH').at(-1)!.body).toEqual({ reset: ['fonts.title'] });
  });

  it('主题接口还没有（404）：整栏不显示', async () => {
    stubApi({ 'GET /api/fonts': () => json(FONTS) });
    const box = await mount(<ThemeBlock contentId="CNT-0005" expert={false} />, dataOf([fast]), uiOf());
    await flush();
    expect(box.querySelector('.theme-block')).toBeNull();
  });
});

describe('视频工作台', () => {
  it('打开时起 Studio、嵌进 iframe；每秒查一次，新选的元件加成画面引用（只亮一下输入框，不抢焦点）', async () => {
    vi.useFakeTimers();
    let seq = 3;
    const calls = stubApi({
      'POST /api/studio/CNT-0007/open': () => json({ url: 'http://127.0.0.1:3101/', port: 3101 }),
      'GET /api/studio/CNT-0007': () =>
        json({ running: true, url: 'http://127.0.0.1:3101/', selection: { seq, frame: 361, composition: 'Main', element: 'CardTitle', label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42' } }),
      'GET /api/studio/CNT-0007/versions': () => json([{ version: '003', at: new Date().toISOString(), files: ['src/scenes/Hook.tsx'] }]),
      'POST /api/studio/CNT-0007/seek': () => json({ ok: true }),
    });
    const ui = uiOf({ contentId: 'CNT-0007', bench: 'CNT-0007' });
    const box = await mount(<VideoWorkbench contentId="CNT-0007" seek={null} onResize={() => {}} />, dataOf([expert]), ui);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(box.querySelector('.bench-hint')!.textContent).toBe('在画面上点一个元件，它会出现在输入框里');
    expect(box.querySelector('iframe')!.getAttribute('src')).toBe('http://127.0.0.1:3101/');
    expect(box.textContent).toContain('正在打开视频工作台');
    // 第一次查到的是以前选的：不加
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(ui.addRef).not.toHaveBeenCalled();
    seq = 4;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(ui.addRef).toHaveBeenCalledTimes(1);
    expect(ui.addRef).toHaveBeenCalledWith({ type: 'frame', id: 'CNT-0007', frame: 361, label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', composition: 'Main' }, { nudge: true });
    // 同一个选中不重复加
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(ui.addRef).toHaveBeenCalledTimes(1);
    expect(box.querySelector('.bench-btn')!.textContent).toContain('v003');
    expect(calls.filter((c) => c.url === '/api/studio/CNT-0007' && c.method === 'GET').length).toBeGreaterThanOrEqual(3);
    await act(async () => box.querySelector<HTMLButtonElement>('[aria-label="收起工作台"]')!.click());
    expect(ui.closeBench).toHaveBeenCalled();
  });

  it('对话里点了画面引用：Studio 跳到那一帧；Studio 被关了写“已经关上了”，可以重新打开', async () => {
    vi.useFakeTimers();
    let running = true;
    const calls = stubApi({
      'POST /api/studio/CNT-0007/open': () => json({ url: 'http://127.0.0.1:3101/', port: 3101 }),
      'GET /api/studio/CNT-0007': () => json({ running }),
      'POST /api/studio/CNT-0007/seek': () => json({ ok: true }),
    });
    const ui = uiOf({ contentId: 'CNT-0007', bench: 'CNT-0007' });
    const box = await mount(<VideoWorkbench contentId="CNT-0007" seek={{ frame: 120, n: 1 }} onResize={() => {}} />, dataOf([expert]), ui);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(calls.find((c) => c.url === '/api/studio/CNT-0007/seek')!.body).toEqual({ frame: 120 });
    running = false;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.textContent).toContain('工作台已经关上了');
    expect(box.querySelector('iframe')).toBeNull();
    running = true;
    await act(async () => button(box, '重新打开')!.click());
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(calls.filter((c) => c.url === '/api/studio/CNT-0007/open')).toHaveLength(2);
    expect(box.querySelector('iframe')).not.toBeNull();
  });

  it('起不来：只说没打开、可以再试，不露原因', async () => {
    stubApi({ 'POST /api/studio/CNT-0007/open': () => json({ error: 'spawn vc-studio ENOENT' }, 500) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const box = await mount(<VideoWorkbench contentId="CNT-0007" seek={null} onResize={() => {}} />, dataOf([expert]), uiOf({ contentId: 'CNT-0007' }));
    await flush();
    expect(box.querySelector('.bench-note')!.textContent).toBe('工作台没打开，可以再试一次再试一次');
    expect(box.textContent).not.toContain('ENOENT');
    warn.mockRestore();
  });
});

describe('改前／改后', () => {
  const ev: CompareEvent = { kind: 'compare', seq: 9, ts: '', content: 'CNT-0007', frame: 361, before: 'data/media/CNT-0007/studio/.compare/361-before.png', after: 'data/media/CNT-0007/studio/.compare/361-after.png' };

  it('两张并排，点开看大图（Esc 收起）；当前对话的专家视频能在工作台里跳到这一帧', async () => {
    const ui = uiOf({ contentId: 'CNT-0007' });
    const box = await mount(<CompareCard event={ev} />, dataOf([expert]), ui);
    const imgs = [...box.querySelectorAll('.cmp-shot img')].map((i) => i.getAttribute('src'));
    expect(imgs).toEqual(['/api/files/data/media/CNT-0007/studio/.compare/361-before.png', '/api/files/data/media/CNT-0007/studio/.compare/361-after.png']);
    expect(box.querySelector('.art-title')!.textContent).toBe('第 361 帧');
    await act(async () => box.querySelector<HTMLButtonElement>('.cmp-shot')!.click());
    const lb = document.body.querySelector('.lightbox')!;
    expect([...lb.querySelectorAll('figcaption')].map((f) => f.textContent)).toEqual(['改前', '改后']);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(document.body.querySelector('.lightbox')).toBeNull();
    await act(async () => button(box, '在工作台里看')!.click());
    expect(ui.openBench).toHaveBeenCalledWith('CNT-0007', { frame: 361 });
  });

  it('不是当前对话的视频、或快速模式：不给“在工作台里看”', async () => {
    const box = await mount(<CompareCard event={ev} />, dataOf([expert]), uiOf({ contentId: 'CNT-0001' }));
    expect(button(box, '在工作台里看')).toBeUndefined();
  });
});
