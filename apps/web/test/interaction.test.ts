// 交互状态：停下、正在做（做完的几步）、等你拍板、排队、标签页标题、新回复。
import { describe, expect, it } from 'vitest';
import { fastView, doneSteps, FAIL_TEXT, pendingDecision, expertView, STOP_TEXT, toolLine, type ViewItem } from '../src/lib/derive.ts';
import { mergeQueued, readyToFlush, type Queued } from '../src/lib/queue.ts';
import { refOf } from '../src/lib/refs.ts';
import { isUnseen } from '../src/lib/seen.ts';
import { titleStatus } from '../src/lib/title.ts';
import { build, sample } from './fixtures.ts';

describe('客户自己停下', () => {
  const stopped = () =>
    build([
      { kind: 'user', text: '写稿', attachments: [] },
      { kind: 'status', text: '正在写口播稿' },
      { kind: 'agent', id: 'a1', status: 'error', name: '写稿', summary: '已停止' },
      { kind: 'system', text: '已停止' },
      { kind: 'turn_end', ok: false, lastAssistantSeq: null },
    ]);

  it('说“已停下”，不说“没做完”；专家模式也不再重复一行“已停止”', () => {
    for (const items of [fastView(stopped(), false), expertView(stopped(), false)]) {
      expect(items.filter((i) => i.type === 'stopped').map((i) => i.type === 'stopped' && i.text)).toEqual([STOP_TEXT]);
      expect(items.some((i) => i.type === 'error')).toBe(false);
      expect(items.some((i) => i.type === 'system')).toBe(false);
    }
  });

  it('下一轮真的失败时照旧说“没做完”', () => {
    const ev = [...stopped(), ...build([{ kind: 'user', text: '再写', attachments: [] }, { kind: 'turn_end', ok: false, lastAssistantSeq: null }]).map((e) => ({ ...e, seq: e.seq + 5 }))];
    const errs = fastView(ev, false).filter((i) => i.type === 'error');
    expect(errs.map((i) => i.type === 'error' && i.text)).toEqual([FAIL_TEXT]);
  });
});

describe('专家模式的操作写中文动词', () => {
  it('去掉摘要里重复的开头；不认识的工具照旧显示原名', () => {
    expect(toolLine('WebSearch', '搜索：工业设备 爆款')).toEqual({ label: '搜索', text: '工业设备 爆款' });
    expect(toolLine('Read', '读取 operations/contents/CNT-0001/script.md')).toEqual({ label: '查看', text: 'operations/contents/CNT-0001/script.md' });
    expect(toolLine('Bash', '$ vc content show CNT-0001')).toEqual({ label: '运行', text: 'vc content show CNT-0001' });
    expect(toolLine('Task', '分派给协作员工：拆解对标')).toEqual({ label: '分派', text: '拆解对标' });
    expect(toolLine('mcp__x__y', 'mcp__x__y {}')).toEqual({ label: 'mcp__x__y', text: 'mcp__x__y {}' });
  });
});

describe('运行行上面列做完的几步', () => {
  it('当前这句不算；去掉“正在”，连续重复的只留一条，最多三条；只看这一轮', () => {
    const ev = build([
      { kind: 'user', text: '上一轮', attachments: [] },
      { kind: 'status', text: '正在查资料' },
      { kind: 'turn_end', ok: true, lastAssistantSeq: null },
      { kind: 'user', text: '做一条', attachments: [] },
      { kind: 'status', text: '正在了解你的行业' },
      { kind: 'status', text: '正在搜索：售后' },
      { kind: 'status', text: '正在搜索：售后' },
      { kind: 'status', text: '正在看同行最近的爆款' },
      { kind: 'status', text: '正在整理选题' },
      { kind: 'status', text: '正在写口播稿' },
    ]);
    expect(doneSteps(ev)).toEqual(['搜索：售后', '看同行最近的爆款', '整理选题']);
    expect(doneSteps(ev.slice(0, 5))).toEqual([]);
  });

  it('快速模式的进度行带上做完的几步', () => {
    const p = fastView(sample(), true).find((i) => i.type === 'progress');
    expect(p?.type === 'progress' && p.done).toEqual([]);
  });
});

describe('等你拍板', () => {
  const items = (answer: string | null, extra: ViewItem[] = []): ViewItem[] => {
    const v = fastView(sample().slice(0, 11), false);
    return [...v.map((i) => (i.type === 'decision' ? { ...i, answer } : i)), ...extra];
  };

  it('最后一条客户消息之后有没回复的拍板卡；正在跑、已回复、库里已决定的都不算', () => {
    expect(pendingDecision(items(null), new Map(), false)?.seq).toBe(10);
    expect(pendingDecision(items(null), new Map(), true)).toBeNull();
    expect(pendingDecision(items('选择：售后是护城河'), new Map(), false)).toBeNull();
    const rec = new Map([['DEC-0001', { status: '已决定' }]]);
    const withId = items(null).map((i) => (i.type === 'decision' ? { ...i, event: { ...i.event, decisionId: 'DEC-0001' } } : i));
    expect(pendingDecision(withId, rec, false)).toBeNull();
  });
});

describe('排队', () => {
  const q = (text: string, extra: Partial<Queued> = {}): Queued => ({ text, refs: [], intent: null, attachments: [], contentId: 'CNT-0001', ...extra });

  it('再说就并进去：文字换行接上，引用去重，动作取新的，附件接上', () => {
    const r = refOf.content({ id: 'CNT-0002', title: '另一条' });
    const merged = mergeQueued(q('先这样', { refs: [r], attachments: ['M1'] }), q('再补一句', { refs: [r], attachments: ['M1', 'M2'], intent: { type: 'revise', label: '这里要改' } }));
    expect(merged.text).toBe('先这样\n再补一句');
    expect(merged.refs).toHaveLength(1);
    expect(merged.attachments).toEqual(['M1', 'M2']);
    expect(merged.intent?.type).toBe('revise');
    expect(mergeQueued(undefined, q('只有一条'))).toEqual(q('只有一条'));
  });

  it('这一轮结束、没在发的才发', () => {
    const queue = { s1: q('a'), s2: q('b'), s3: q('c') };
    expect(readyToFlush(queue, (id) => id === 's1', new Set(['s3']))).toEqual(['s2']);
  });
});

describe('标签页标题', () => {
  it('等你拍板 > 没看到的做完了 > 正在做', () => {
    expect(titleStatus({ running: false, pending: true, doneUnseen: true })).toBe('● 等你拍板');
    expect(titleStatus({ running: false, pending: false, doneUnseen: true })).toBe('✓ 做完了');
    expect(titleStatus({ running: true, pending: false, doneUnseen: false })).toBe('正在做…');
    expect(titleStatus({ running: false, pending: false, doneUnseen: false })).toBe('');
  });
});

describe('左栏的新回复', () => {
  const s = { id: 's1', updatedAt: '2026-10-29T10:05:00Z' };
  it('上次看过之后又更新了才算；正在跑、正在看、没记过的都不算', () => {
    expect(isUnseen(s, { running: false, current: false }, { s1: '2026-10-29T10:00:00Z' })).toBe(true);
    expect(isUnseen(s, { running: false, current: false }, { s1: '2026-10-29T10:05:00Z' })).toBe(false);
    expect(isUnseen(s, { running: true, current: false }, { s1: '2026-10-29T10:00:00Z' })).toBe(false);
    expect(isUnseen(s, { running: false, current: true }, { s1: '2026-10-29T10:00:00Z' })).toBe(false);
    expect(isUnseen(s, { running: false, current: false }, {})).toBe(false);
  });
});
