// 知识库的交互：粘贴链接的提示（加入知识库直接请求、拆成模板预填）、条目详情上的动作都是预填对话框。
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Material } from '../src/api/types.ts';
import { Composer } from '../src/components/Composer.tsx';
import { KnowledgeItemPanel } from '../src/components/panels/Knowledge.tsx';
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
});

const button = (box: HTMLElement, text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

function paste(el: HTMLTextAreaElement, text: string) {
  const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData(): string } };
  ev.clipboardData = { getData: () => text };
  el.dispatchEvent(ev);
}

function ComposerHarness(props: {
  initial: string;
  onAdd: (url: string) => Promise<{ id: string; status: string; existing: boolean }>;
  onOpen: (id: string) => void;
  onChange: (v: string) => void;
  onAction?: (a: unknown) => void;
}) {
  return (
    <Composer
      value={props.initial}
      onChange={props.onChange}
      running={false}
      sending={false}
      uploads={[]}
      onPick={() => {}}
      onRemoveUpload={() => {}}
      onSend={() => {}}
      onStop={() => {}}
      notice={null}
      onDismissNotice={() => {}}
      sources={{ contents: [], materials: [] }}
      refs={[]}
      onAddRef={() => {}}
      onRemoveRef={() => {}}
      onAction={props.onAction}
      inVideo={false}
      onCommand={() => {}}
      onAddKnowledge={props.onAdd}
      onOpenKnowledge={props.onOpen}
    />
  );
}

describe('粘贴链接的提示', () => {
  it('平台视频：“加入知识库”直接发请求，只贴了链接的输入框清空，提示可以点开那一条', async () => {
    const share = '复制打开抖音，看看 https://v.douyin.com/iRNBho6u/';
    const onAdd = vi.fn(async () => ({ id: 'KB-0009', status: 'queued', existing: false }));
    const onOpen = vi.fn();
    const onChange = vi.fn();
    const box = await mount(<ComposerHarness initial={share} onAdd={onAdd} onOpen={onOpen} onChange={onChange} />, {} as Data, {} as Ui);
    await act(async () => paste(box.querySelector('textarea')!, share));
    expect(box.querySelector('.link-hint')!.textContent).toContain('这是抖音的视频链接');
    expect(button(box, '拆成模板？')).toBeTruthy();
    await act(async () => button(box, '加入知识库')!.click());
    expect(onAdd).toHaveBeenCalledWith('https://v.douyin.com/iRNBho6u/');
    expect(onChange).toHaveBeenCalledWith('');
    expect(box.querySelector('.link-hint')!.textContent).toContain('已加入知识库，后台正在导入');
    await act(async () => button(box, '查看')!.click());
    expect(onOpen).toHaveBeenCalledWith('KB-0009');
  });

  it('“拆成模板？”只加动作标签（贴的链接留在输入框），不写提示词、不发请求', async () => {
    const url = 'https://www.bilibili.com/video/BV1xx';
    const onAdd = vi.fn();
    const onChange = vi.fn();
    const onAction = vi.fn();
    const box = await mount(<ComposerHarness initial={url} onAdd={onAdd} onOpen={vi.fn()} onChange={onChange} onAction={onAction} />, {} as Data, {} as Ui);
    await act(async () => paste(box.querySelector('textarea')!, url));
    await act(async () => button(box, '拆成模板？')!.click());
    expect(onAdd).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(onAction).toHaveBeenCalledWith({ intent: { type: 'make_template', label: '拆成模板' }, refs: [] });
  });

  it('网页文章只有“加入知识库”；失败时说原因并能重试', async () => {
    const url = 'https://mp.weixin.qq.com/s/abc';
    const onAdd = vi.fn(async () => {
      throw new Error('今天的导入次数用完了');
    });
    const box = await mount(<ComposerHarness initial={`看看这篇 ${url}`} onAdd={onAdd} onOpen={vi.fn()} onChange={vi.fn()} />, {} as Data, {} as Ui);
    await act(async () => paste(box.querySelector('textarea')!, url));
    expect(box.querySelector('.link-hint')!.textContent).toContain('这是一篇公众号文章');
    expect(button(box, '拆成模板？')).toBeUndefined();
    await act(async () => button(box, '加入知识库')!.click());
    expect(box.querySelector('.link-hint')!.textContent).toContain('没加进去：今天的导入次数用完了');
    expect(button(box, '重试')).toBeTruthy();
  });
});

describe('条目详情的动作', () => {
  const item: Material = {
    id: 'KB-0003',
    name: 'video',
    scope: '_inbox',
    kind: 'video',
    path: 'data/media/_knowledge/KB-0003/',
    size: 0,
    status: 'done',
    steps: [],
    origin: 'link',
    platform: 'douyin',
    sourceUrl: 'https://www.douyin.com/video/1',
    title: '售后做好了，客户自己会回来',
    uploader: '王老板讲生意',
    videoDeleted: true,
    texts: [{ path: 'data/media/_knowledge/KB-0003/captions.srt', kind: 'captions', text: '1\n00:00:01,000 --> 00:00:03,000\n你知道客户为什么愿意多花两成的钱\n' }],
    usedBy: [],
  };
  const contents = [{ id: 'CNT-0002', title: '采购设备最常踩的三个坑', stage: '脚本', status: '进行中' }];
  const data = {
    version: 0,
    materials: [item],
    materialMap: new Map([[item.id, item]]),
    contents,
    contentMap: new Map(contents.map((c) => [c.id, c])),
    styles: [],
  } as unknown as Data;

  it('加入对话、找选题、拆成模板、写稿参考、归到某条视频：只加动作标签和这条资料的引用，不写提示词', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(item), { status: 200 })),
    );
    const ui = { contentId: 'CNT-0002', refs: [], act: vi.fn(), addRef: vi.fn(), openPanel: vi.fn() } as unknown as Ui & { act: ReturnType<typeof vi.fn>; addRef: ReturnType<typeof vi.fn> };
    const box = await mount(<KnowledgeItemPanel id="KB-0003" />, data, ui);
    await act(async () => new Promise((r) => setTimeout(r, 10)));
    expect(box.textContent).toContain('原视频已删除，只保留文字和画面截图');
    expect(box.querySelector('.cues')!.textContent).toContain('00:01你知道客户为什么愿意多花两成的钱');

    const kb = { type: 'knowledge', id: 'KB-0003', label: '售后做好了，客户自己会回来' };
    await act(async () => button(box, '加入对话')!.click());
    expect(ui.addRef).toHaveBeenLastCalledWith(kb);
    await act(async () => button(box, '找选题')!.click());
    expect(ui.act).toHaveBeenLastCalledWith({ intent: { type: 'find_topics', label: '找选题' }, refs: [kb] });
    await act(async () => button(box, '拆成模板')!.click());
    expect(ui.act).toHaveBeenLastCalledWith({ intent: { type: 'make_template', label: '拆成模板' }, refs: [kb] });
    await act(async () => button(box, '写稿参考')!.click());
    expect(ui.act).toHaveBeenLastCalledWith({ intent: { type: 'use_as_reference', label: '写稿参考' }, refs: [kb] });
    await act(async () => button(box, '归到某条视频')!.click());
    await act(async () => box.querySelector<HTMLButtonElement>('.kbd-assign button')!.click());
    expect(ui.act).toHaveBeenLastCalledWith({ intent: { type: 'assign_to_video', label: '归到视频' }, refs: [kb, { type: 'content', id: 'CNT-0002', label: '采购设备最常踩的三个坑' }] });
    expect(box.querySelector('.kbd-assign')).toBeNull();
  });
});

describe('需要上传的条目', () => {
  it('补传带 replaces=<编号>，只传一个文件；不新增条目', async () => {
    const item: Material = {
      id: '20261029-152354-003',
      name: 'https://www.youtube.com/watch?v=x',
      scope: '_inbox',
      kind: 'video',
      path: 'data/media/_knowledge/20261029-152354-003/',
      size: 0,
      status: 'needs_upload',
      steps: [],
      origin: 'link',
      platform: 'youtube',
      sourceUrl: 'https://www.youtube.com/watch?v=x',
      message: 'YouTube 要求登录，请下载后上传',
    };
    const add = vi.fn();
    const data = {
      version: 0,
      materials: [item],
      materialMap: new Map([[item.id, item]]),
      contents: [],
      contentMap: new Map(),
      styles: [],
      uploads: { items: [], add },
    } as unknown as Data;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(item), { status: 200 })));
    const box = await mount(<KnowledgeItemPanel id={item.id} />, data, { refs: [], act: vi.fn(), addRef: vi.fn(), openPanel: vi.fn() } as unknown as Ui);
    expect(box.textContent).toContain('YouTube 要求登录，请下载后上传');
    // 导不进来的条目还没有内容可用：不给动作
    expect(button(box, '找选题')).toBeUndefined();
    const input = box.querySelector<HTMLInputElement>('.kbd-need input[type="file"]')!;
    expect(input.multiple).toBe(false);
    expect(input.accept).toBe('video/*');
    expect(box.querySelector('.kbd-need')!.textContent).toContain('上传视频');
    const file = new File(['x'], '下载的视频.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(add).toHaveBeenCalledWith([file], '_inbox', 'library', { replaces: '20261029-152354-003' });
  });
});
