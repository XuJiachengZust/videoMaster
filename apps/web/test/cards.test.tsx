import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecisionEvent } from '../src/api/types.ts';
import { FinalCard, ScriptCard } from '../src/components/ArtifactCards.tsx';
import { DataCtx, type Data } from '../src/state/data.tsx';
import { UiCtx, type Ui } from '../src/state/ui.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const data = { version: 0, contentMap: new Map([['CNT-0001', { id: 'CNT-0001', title: '做企业十年，我最想说的是售后', stage: '成片', status: '待确认' }]]) } as unknown as Data;
const makeUi = () => ({ act: vi.fn(), refs: [], addRef: vi.fn(), openPanel: vi.fn(), openPrompter: vi.fn() }) as unknown as Ui & { act: ReturnType<typeof vi.fn> };

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
async function mount(el: React.ReactElement, ui: Ui) {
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

const confirmFinal: DecisionEvent = { kind: 'decision', seq: 9, ts: 't', id: 'd9', decisionId: 'DEC-0006', title: '确认成片', question: '这版成片可以定稿吗？', options: [{ id: 'confirm', label: '确认成片' }], allowText: true };
const final = { kind: 'final' as const, path: 'data/media/CNT-0001/final/成片-v001.mp4', contentId: 'CNT-0001', cover: 'data/media/CNT-0001/final/封面-v001.jpg', version: '001' };

describe('成片卡', () => {
  it('“确认成片”带上 decision {id, optionId}；“这里要改”加动作标签和带秒数的成片引用', async () => {
    const ui = makeUi();
    const onAnswer = vi.fn(async () => true);
    const box = await mount(<FinalCard a={final} bound={{ type: 'decision', key: 'e9', seq: 9, event: confirmFinal, answer: null }} onAnswer={onAnswer} />, ui);
    const video = box.querySelector('video')!;
    Object.defineProperty(video, 'currentTime', { value: 12.4, configurable: true });
    video.pause = () => {};
    await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('这里要改'))!.click());
    // 不写提示词：动作标签“这里要改” + 这一版成片带秒数的引用
    expect(ui.act).toHaveBeenCalledWith({
      intent: { type: 'revise', label: '这里要改' },
      refs: [{ type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 12400 }],
    });
    await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('确认成片'))!.click());
    expect(onAnswer).toHaveBeenCalledWith('选择：确认成片', { id: 'DEC-0006', optionId: 'confirm' });
    expect(box.textContent).toContain('已确认');
  });
  it('已经回复过的确认卡只显示结果，没有确认按钮', async () => {
    const box = await mount(<FinalCard a={final} bound={{ type: 'decision', key: 'e9', seq: 9, event: confirmFinal, answer: '选择：确认成片' }} onAnswer={vi.fn()} />, makeUi());
    expect([...box.querySelectorAll('button')].some((b) => b.textContent === '确认成片')).toBe(false);
    expect(box.textContent).toContain('已确认');
  });
});

describe('口播稿卡', () => {
  it('点一句：加修改动作标签和这句的引用，不写提示词', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('# 脚本\n\n## 完整口播\n\n第 1 段：做企业十年，我最想说的不是产品，是售后。\n', { status: 200 })),
    );
    const ui = makeUi();
    const box = await mount(<ScriptCard a={{ kind: 'script', path: 'operations/contents/CNT-0001/script.md', contentId: 'CNT-0001' }} onAnswer={vi.fn()} />, ui);
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    const line = box.querySelector<HTMLButtonElement>('.ms-line')!;
    expect(line.textContent).toBe('做企业十年，我最想说的不是产品，是售后。');
    await act(async () => line.click());
    expect(ui.act).toHaveBeenCalledWith({
      intent: { type: 'revise', label: '这里要改' },
      refs: [{ type: 'quote', path: 'operations/contents/CNT-0001/script.md', label: '口播稿', text: '做企业十年，我最想说的不是产品，是售后。' }],
    });
  });
});
