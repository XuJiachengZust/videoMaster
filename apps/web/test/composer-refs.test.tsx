// 输入框里的标签：@ 选中后变引用（输入框里只留名字、不留路径），退格整个删掉；动作标签在第一行开头；客户消息里的标签能点开。
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent } from '../src/api/types.ts';
import { ChatView } from '../src/components/ChatView.tsx';
import { Composer } from '../src/components/Composer.tsx';
import type { ViewItem } from '../src/lib/derive.ts';
import { intent as mkIntent, type Intent } from '../src/lib/intents.ts';
import { addRef, refKey, removeRef, type Ref } from '../src/lib/refs.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
async function mount(el: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
  return host;
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const script = { name: 'script.md', path: 'operations/contents/CNT-0001/script.md', kind: 'script', updatedAt: null };

/** 真实地管着文字、引用、动作的输入框（和 App 里一样的增删规则）。 */
function Harness({ onSend, initialIntent = null }: { onSend: (s: { text: string; refs: Ref[]; intent: Intent | null }) => void; initialIntent?: Intent | null }) {
  const [text, setText] = useState('');
  const [refs, setRefs] = useState<Ref[]>([]);
  const [intent, setIntent] = useState<Intent | null>(initialIntent);
  return (
    <Composer
      value={text}
      onChange={setText}
      running={false}
      sending={false}
      uploads={[]}
      onPick={() => {}}
      onRemoveUpload={() => {}}
      onSend={() => onSend({ text, refs, intent })}
      onStop={() => {}}
      notice={null}
      onDismissNotice={() => {}}
      sources={{ contents: [], materials: [], files: [script], contentId: 'CNT-0001' }}
      refs={refs}
      onAddRef={(r) => setRefs((l) => addRef(l, r).list)}
      onRemoveRef={(k) => setRefs((l) => removeRef(l, k))}
      intent={intent}
      onClearIntent={() => setIntent(null)}
      inVideo
      onCommand={() => {}}
      onAddKnowledge={async () => ({ id: 'x', status: 'queued', existing: false })}
      onOpenKnowledge={() => {}}
    />
  );
}

/** 模拟打字：受控 textarea 要走原生 setter 再发 input 事件。 */
function type(el: HTMLTextAreaElement, value: string, caret = value.length) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  set.call(el, value);
  el.setSelectionRange(caret, caret);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('@ 引用', () => {
  it('选中后输入框里只有「名字」不含路径，引用进标签行；退格一次删掉整个名字和引用；发出的 refs 和文字', async () => {
    const onSend = vi.fn();
    const box = await mount(<Harness onSend={onSend} />);
    const ta = box.querySelector('textarea')!;
    await act(async () => type(ta, '把 @口播'));
    const option = box.querySelector<HTMLButtonElement>('.pop button[role="option"]')!;
    expect(option.textContent).toContain('口播稿');
    expect(option.textContent).not.toMatch(/operations|\.md/);
    await act(async () => option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
    expect(ta.value).toBe('把 「口播稿」');
    expect(ta.value).not.toMatch(/operations|\.md/);
    expect(box.querySelector('.chips .chip.ref')!.textContent).toContain('口播稿 · CNT-0001'.split(' · ')[0]);
    expect(box.querySelector('.ta-mirror mark')!.textContent).toBe('「口播稿」');

    await act(async () => type(ta, '把 「口播稿」 第二段改短'));
    await act(async () => onSendClick(box));
    expect(onSend).toHaveBeenLastCalledWith({ text: '把 「口播稿」 第二段改短', refs: [{ type: 'file', path: script.path, label: '口播稿' }], intent: null });

    // 光标放在名字后面退格：整个名字删掉，引用也去掉
    await act(async () => {
      ta.setSelectionRange(7, 7);
      key(ta, 'Backspace');
    });
    expect(ta.value).toBe('把  第二段改短');
    expect(box.querySelector('.chip.ref')).toBeNull();
  });

  it('点标签上的叉号：引用去掉，输入框里它的名字也一起去掉', async () => {
    const box = await mount(<Harness onSend={vi.fn()} />);
    const ta = box.querySelector('textarea')!;
    await act(async () => type(ta, '@口播'));
    await act(async () => box.querySelector('.pop button[role="option"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
    await act(async () => type(ta, '「口播稿」改短一点'));
    await act(async () => box.querySelector<HTMLButtonElement>('.chip.ref .x')!.click());
    expect(ta.value).toBe('改短一点');
    expect(box.querySelector('.chip.ref')).toBeNull();
  });
});

describe('动作标签', () => {
  it('显示在第一行开头，占位提示跟着动作变；只有标签没写字也能发；光标在最前面退格删掉标签', async () => {
    const onSend = vi.fn();
    const box = await mount(<Harness onSend={onSend} initialIntent={mkIntent('new_ip')} />);
    const ta = box.querySelector('textarea')!;
    expect(box.querySelector('.ta-wrap > .intent-chip')!.textContent).toContain('新建 IP');
    expect(ta.placeholder).toBe('说说这个 IP 的定位，也可以直接发送');
    expect(ta.value).toBe('');
    const send = box.querySelector<HTMLButtonElement>('.send')!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(onSend).toHaveBeenLastCalledWith({ text: '', refs: [], intent: { type: 'new_ip', label: '新建 IP' } });
    await act(async () => {
      ta.setSelectionRange(0, 0);
      key(ta, 'Backspace');
    });
    expect(box.querySelector('.intent-chip')).toBeNull();
    expect(send.disabled).toBe(true);
  });
});

function onSendClick(box: HTMLElement) {
  box.querySelector<HTMLButtonElement>('.send')!.click();
}

describe('对话里客户发出的标签', () => {
  it('user 事件的 intent 和 refs 显示成标签，点引用在右侧面板打开', async () => {
    const event = {
      kind: 'user',
      seq: 1,
      ts: '2026-10-29T08:00:00Z',
      text: '开头太慢',
      intent: { type: 'revise', label: '这里要改' },
      refs: [{ type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 12000 }],
    } as SessionEvent;
    const items: ViewItem[] = [{ type: 'user', key: 'e1', seq: 1, event: event as Extract<SessionEvent, { kind: 'user' }> }];
    const onOpenRef = vi.fn();
    const box = await mount(
      <ChatView
        sessionId="s1"
        items={items}
        mode="fast"
        liveFrom={9}
        loaded
        materials={new Map()}
        decisions={new Map()}
        styles={[]}
        crew={[]}
        onAnswer={async () => true}
        onOpenDecision={() => {}}
        onOpenRef={onOpenRef}
        empty={null}
      />,
    );
    expect(box.querySelector('.msg.user .intent-chip')!.textContent).toBe('这里要改');
    expect(box.querySelector('.msg.user .text')!.textContent).toBe('这里要改开头太慢');
    const chip = box.querySelector('.msg.user .refs .chip.ref')!;
    expect(chip.textContent).toBe('画面成片 v001 @00:12');
    await act(async () => chip.querySelector<HTMLButtonElement>('.name')!.click());
    expect(onOpenRef).toHaveBeenCalledWith({ type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 12000 });
    expect(refKey(onOpenRef.mock.calls[0][0])).toBe('media:data/media/CNT-0001/final/成片-v001.mp4');
  });

  it('整轮失败只显示一句平和的话，不显示原始报错', async () => {
    const items: ViewItem[] = [{ type: 'error', key: 'e2', seq: 2, text: '这一轮没做完，可以再说一次或换个说法', raw: 'SIGKILL' }];
    const box = await mount(
      <ChatView sessionId="s1" items={items} mode="expert" liveFrom={9} loaded materials={new Map()} decisions={new Map()} styles={[]} crew={[]} onAnswer={async () => true} onOpenDecision={() => {}} empty={null} />,
    );
    expect(box.textContent).toContain('这一轮没做完，可以再说一次或换个说法');
    expect(box.textContent).not.toContain('SIGKILL');
  });
});
