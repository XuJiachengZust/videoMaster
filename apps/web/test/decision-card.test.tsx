import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecisionEvent, DecisionRecord } from '../src/api/types.ts';
import { DecisionCard } from '../src/components/DecisionCard.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const event: DecisionEvent = {
  kind: 'decision',
  seq: 5,
  ts: '2026-10-27T10:00:00Z',
  id: 'd5',
  decisionId: 'DEC-0002',
  title: '确认口播稿',
  question: '可以开拍吗？',
  options: [
    { id: 'confirm', label: '确认脚本' },
    { id: 'revise', label: '要修改', detail: '写改哪里' },
  ],
  allowText: true,
};

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

function mount(el: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const setText = (ta: HTMLTextAreaElement, v: string) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, v);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('决策卡发出的请求', () => {
  it('点选项：文字照旧，带上 decision {id, optionId}；卡变成已选', async () => {
    const onAnswer = vi.fn(async () => true);
    const box = mount(<DecisionCard event={event} answer={null} animate={false} onAnswer={onAnswer} />);
    const opt = box.querySelectorAll<HTMLButtonElement>('.opt')[0];
    expect(opt.title).toBe('选择：确认脚本');
    await act(async () => opt.click());
    expect(onAnswer).toHaveBeenCalledWith('选择：确认脚本', { id: 'DEC-0002', optionId: 'confirm' });
    expect(box.querySelector('.decision')!.classList.contains('answered')).toBe(true);
    expect(opt.getAttribute('aria-pressed')).toBe('true');
  });

  it('卡片输入框发出：没有 optionId；有补充时点选项带“。补充：”', async () => {
    const onAnswer = vi.fn(async () => true);
    const box = mount(<DecisionCard event={event} answer={null} animate={false} onAnswer={onAnswer} />);
    const ta = box.querySelector('textarea')!;
    await act(async () => setText(ta, '开头短一点'));
    await act(async () => box.querySelector<HTMLButtonElement>('.extra .btn')!.click());
    expect(onAnswer).toHaveBeenCalledWith('开头短一点', { id: 'DEC-0002' });
  });

  it('补充 + 选项', async () => {
    const onAnswer = vi.fn(async () => true);
    const box = mount(<DecisionCard event={event} answer={null} animate={false} onAnswer={onAnswer} />);
    await act(async () => setText(box.querySelector('textarea')!, '第二段删掉'));
    await act(async () => box.querySelectorAll<HTMLButtonElement>('.opt')[1].click());
    expect(onAnswer).toHaveBeenCalledWith('选择：要修改。补充：第二段删掉', { id: 'DEC-0002', optionId: 'revise' });
  });

  it('没有 decisionId 的卡只发文字；发送失败时卡恢复可点', async () => {
    const onAnswer = vi.fn(async () => false);
    const box = mount(<DecisionCard event={{ ...event, decisionId: undefined }} answer={null} animate={false} onAnswer={onAnswer} />);
    await act(async () => box.querySelector<HTMLButtonElement>('.opt')!.click());
    expect(onAnswer).toHaveBeenCalledWith('选择：确认脚本', undefined);
    expect(box.querySelector('.decision')!.classList.contains('answered')).toBe(false);
  });

  it('有决策页时显示“查看决策页”；库里已作废的卡不能再点', async () => {
    const record: DecisionRecord = { id: 'DEC-0002', kind: '脚本', title: '确认口播稿', status: '作废', content: 'CNT-0001', createdAt: null, decidedAt: null, page: 'operations/contents/CNT-0001/decisions/DEC-0002.md' };
    const open = vi.fn();
    const box = mount(<DecisionCard event={event} answer={null} record={record} animate={false} onAnswer={vi.fn(async () => true)} onOpenPage={open} />);
    expect(box.querySelector('.dec-head')!.textContent).toContain('已作废');
    expect(box.querySelector<HTMLButtonElement>('.opt')!.disabled).toBe(true);
    await act(async () => box.querySelector<HTMLButtonElement>('.pagelink')!.click());
    expect(open).toHaveBeenCalledWith(record);
  });
});
