import { describe, expect, it } from 'vitest';
import { agentStates, fastView, DEFAULT_PROGRESS, deriveView, FAIL_TEXT, finalAssistantSeqs, expertView, progressInfo, type ViewItem } from '../src/lib/derive.ts';
import { lastSeq, mergeEvents, turnOpen } from '../src/lib/events.ts';
import { build, sample } from './fixtures.ts';

const shape = (items: ViewItem[]) => items.map((i) => (i.type === 'progress' ? `progress:${i.text}` : `${i.type}:${i.seq}`));

describe('快速模式的视图', () => {
  it('只显示用户消息、决策卡、每轮 lastAssistantSeq 那条回复和错误；运行中一行进度', () => {
    const items = fastView(sample(), true);
    expect(shape(items)).toEqual(['user:1', 'assistant:9', 'decision:10', 'user:12', 'assistant:16', 'user:18', 'error:22', 'progress:正在记录确认']);
  });

  it('不在跑时没有进度行；没有 turn_end 的最后一轮取最后一条回复', () => {
    const items = fastView(sample(), false);
    expect(shape(items)).toEqual(['user:1', 'assistant:9', 'decision:10', 'user:12', 'assistant:16', 'user:18', 'assistant:21', 'error:22']);
  });

  it('运行中的轮次不提前露出中间回复', () => {
    const items = fastView(sample(), true);
    expect(items.some((i) => i.seq === 21 && i.type === 'assistant')).toBe(false);
    expect(items.some((i) => i.seq === 5 || i.seq === 14)).toBe(false);
  });

  it('turn_end.lastAssistantSeq 为 null 时这一轮不显示回复', () => {
    const ev = build([
      { kind: 'user', text: 'hi', attachments: [] },
      { kind: 'assistant', text: '中间话' },
      { kind: 'turn_end', ok: false, lastAssistantSeq: null },
    ]);
    // 回复不显示；这一轮没做完，说一句平和的话
    expect(shape(fastView(ev, false))).toEqual(['user:1', 'error:3']);
  });

  it('飞书会话没有 turn_end：后面有新消息的轮次取最后一条回复', () => {
    const ev = build([
      { kind: 'user', text: '下周发什么', source: 'feishu', attachments: [] },
      { kind: 'assistant', text: '我先查一下' },
      { kind: 'assistant', text: '两个方向' },
      { kind: 'user', text: '第一个', source: 'feishu', attachments: [] },
      { kind: 'assistant', text: '好的，在写' },
    ]);
    expect([...finalAssistantSeqs(ev, true)]).toEqual([3]);
    expect([...finalAssistantSeqs(ev, false)]).toEqual([3, 5]);
  });

  it('进度取本轮最新的 status，上一轮的不算', () => {
    const ev = sample().slice(0, 18); // 第三轮刚发出，还没有 status
    expect(progressInfo(ev).text).toBe(DEFAULT_PROGRESS);
    expect(progressInfo(ev).since).toBe(ev[17].ts);
    const ended = sample().slice(0, 17); // 第二轮已结束、新消息的 user 事件还没到
    expect(progressInfo(ended).text).toBe(DEFAULT_PROGRESS);
    expect(progressInfo(sample()).text).toBe('正在记录确认');
  });

  it('决策卡带上卡之后第一条用户消息作为回复', () => {
    const items = fastView(sample(), false);
    const card = items.find((i) => i.type === 'decision');
    expect(card && card.type === 'decision' && card.answer).toBe('选择：售后是护城河');
  });
});

describe('专家模式的视图', () => {
  it('显示全部事件：回复、操作组、子代理、系统提示、轮次结束', () => {
    const items = expertView(sample(), false);
    expect(shape(items)).toEqual([
      'user:1',
      'ops:2',
      'assistant:5',
      'agent:6',
      'ops:7',
      'agent:8',
      'assistant:9',
      'decision:10',
      'turn_end:11',
      'user:12',
      'ops:13',
      'assistant:14',
      'system:15',
      'assistant:16',
      'turn_end:17',
      'user:18',
      'ops:19',
      'assistant:21',
      'error:22',
    ]);
  });

  it('操作组把工具结果并到对应的工具上，子代理动态带上名字', () => {
    const items = expertView(sample(), false);
    const first = items[1];
    expect(first.type).toBe('ops');
    if (first.type !== 'ops') return;
    expect(first.entries).toEqual([
      { kind: 'status', seq: 2, text: '正在了解你的行业' },
      { kind: 'tool', seq: 3, name: 'WebSearch', summary: '搜索：售后', result: { isError: false, summary: '找到 18 条' } },
    ]);
    const act = items[4];
    expect(act.type === 'ops' && act.entries[0]).toEqual({ kind: 'activity', seq: 7, agentId: 'a1', agentName: '选题调研', text: '整理 3 个方向' });
  });

  it('运行中：最后一组操作标成进行中，末尾加进度行', () => {
    const ev = sample().slice(0, 20); // 停在 Bash 操作上
    const items = expertView(ev, true);
    const tail = items.slice(-2);
    expect(tail[0].type === 'ops' && tail[0].live).toBe(true);
    expect(tail[1]).toMatchObject({ type: 'progress', text: '正在记录确认' });
  });

  it('找不到对应工具的结果单独成一行', () => {
    const ev = build([{ kind: 'tool_result', toolUseId: 'x', isError: false, summary: '写好了' }]);
    const items = expertView(ev, false);
    expect(items[0].type === 'ops' && items[0].entries[0]).toEqual({ kind: 'result', seq: 1, isError: false, summary: '写好了' });
  });

  it('deriveView 按模式分派', () => {
    expect(deriveView(sample(), { mode: 'fast', running: false })).toEqual(fastView(sample(), false));
    expect(deriveView(sample(), { mode: 'expert', running: true })).toEqual(expertView(sample(), true));
  });
});

describe('子代理面板', () => {
  it('同一个子代理开始和结束合成一项，记下步数和总结', () => {
    expect(agentStates(sample())).toMatchObject([{ id: 'a1', name: '选题调研', status: 'done', summary: '给出 3 个方向', steps: 1, last: '整理 3 个方向', depth: 0 }]);
  });

  it('嵌套子代理（parentId）排在父代理下面并缩进；进行中的排前面', () => {
    const ev = build([
      { kind: 'agent', id: 'p', status: 'running', name: '转写' },
      { kind: 'agent', id: 'other', status: 'running', name: '选题' },
      { kind: 'agent', id: 'other', status: 'done', name: '选题' },
      { kind: 'agent', id: 'c', status: 'running', name: '查漏段', parentId: 'p' },
      { kind: 'agent', id: 'orphan', status: 'running', name: '孤儿', parentId: 'gone' },
    ]);
    expect(agentStates(ev).map((a) => [a.id, a.depth])).toEqual([
      ['orphan', 0],
      ['p', 0],
      ['c', 1],
      ['other', 0],
    ]);
  });
});

describe('事件合并', () => {
  it('按 seq 去重、排序；没有新事件时返回同一个数组', () => {
    const all = sample();
    const a = mergeEvents([], all.slice(0, 5));
    const b = mergeEvents(a, [all[3], all[4]]);
    expect(b).toBe(a);
    const c = mergeEvents(a, [all[7], all[5], all[6], all[4]]);
    expect(c.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const d = mergeEvents(c, [all[0], { bad: true }, all[8]]);
    expect(d.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(lastSeq(d)).toBe(9);
  });

  it('乱序到达也排好', () => {
    const all = sample();
    const m = mergeEvents(all.slice(5, 8), all.slice(0, 3));
    expect(m.map((e) => e.seq)).toEqual([1, 2, 3, 6, 7, 8]);
  });

  it('turnOpen：最后一条用户消息后还没有 turn_end', () => {
    expect(turnOpen(sample())).toBe(true);
    expect(turnOpen(sample().slice(0, 17))).toBe(false);
    expect(turnOpen([])).toBe(false);
  });
});

describe('出错不展示', () => {
  const ev = () =>
    build([
      { kind: 'user', text: '剪一下', attachments: [] },
      { kind: 'tool', toolUseId: 't1', name: 'Bash', summary: '跑剪辑' },
      { kind: 'tool_result', toolUseId: 't1', isError: true, summary: 'Error: ffmpeg exited with code 1' },
      { kind: 'tool', toolUseId: 't2', name: 'Bash', summary: '换个参数再跑' },
      { kind: 'tool_result', toolUseId: 't2', isError: false, summary: '剪好了' },
      { kind: 'tool_result', toolUseId: 'orphan', isError: true, summary: 'permission denied' },
      { kind: 'assistant', text: '剪好了' },
      { kind: 'turn_end', ok: true, lastAssistantSeq: 7, denials: ['Bash'] },
    ]);

  it('中间出错的操作：不带报错摘要、没有单独的出错行，操作组里看不到“出错”', () => {
    const items = expertView(ev(), false);
    const ops = items.find((i) => i.type === 'ops');
    expect(ops?.type === 'ops' && ops.entries).toEqual([
      { kind: 'tool', seq: 2, name: 'Bash', summary: '跑剪辑' },
      { kind: 'tool', seq: 4, name: 'Bash', summary: '换个参数再跑', result: { isError: false, summary: '剪好了' } },
    ]);
    expect(JSON.stringify(items)).not.toMatch(/ffmpeg|permission denied/);
  });

  it('调试开关打开时照旧显示原始报错', () => {
    const items = expertView(ev(), false, true);
    expect(JSON.stringify(items)).toMatch(/ffmpeg exited/);
  });

  it('整轮失败：error 事件和 turn_end.ok=false 只说一次平和的话，不贴原始报错；原始报错留在 raw', () => {
    const failed = build([
      { kind: 'user', text: '剪一下', attachments: [] },
      { kind: 'error', text: 'Claude Code process exited with code 1: SIGKILL' },
      { kind: 'turn_end', ok: false, lastAssistantSeq: null },
      { kind: 'user', text: '再试一次', attachments: [] },
      { kind: 'turn_end', ok: false, lastAssistantSeq: null },
    ]);
    for (const items of [fastView(failed, false), expertView(failed, false)]) {
      const errs = items.filter((i) => i.type === 'error');
      expect(errs.map((i) => i.seq)).toEqual([2, 5]);
      expect(errs.every((i) => i.type === 'error' && i.text === FAIL_TEXT)).toBe(true);
      expect(errs[0]).toMatchObject({ raw: 'Claude Code process exited with code 1: SIGKILL' });
      expect(items.some((i) => i.type === 'turn_end')).toBe(false);
    }
  });
});
