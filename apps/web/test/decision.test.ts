import { describe, expect, it } from 'vitest';
import { chosenOption, decisionAnswers, decisionReply } from '../src/lib/decision.ts';
import { build } from './fixtures.ts';

const card = {
  options: [
    { id: 'confirm', label: '确认脚本' },
    { id: 'revise', label: '要修改', detail: '写改哪里' },
  ],
};

describe('决策卡发出的文字', () => {
  it('点选项：选择：<选项>，有补充接“。补充：”', () => {
    expect(decisionReply(card.options[0], '')).toBe('选择：确认脚本');
    expect(decisionReply(card.options[1], '  开头短一点 ')).toBe('选择：要修改。补充：开头短一点');
  });
  it('只填补充就只发补充；什么都没有返回 null', () => {
    expect(decisionReply(null, '换个开头')).toBe('换个开头');
    expect(decisionReply(null, '   ')).toBeNull();
  });
});

describe('认出选了哪个', () => {
  it('从原话里认出选项', () => {
    expect(chosenOption(card, '选择：确认脚本')).toBe('confirm');
    expect(chosenOption(card, '选择：要修改。补充：开头短一点')).toBe('revise');
  });
  it('直接打字回复、没回复时认不出', () => {
    expect(chosenOption(card, '开头再短一点')).toBeNull();
    expect(chosenOption(card, null)).toBeNull();
    expect(chosenOption(card, '选择：别的')).toBeNull();
  });
});

describe('卡的回复', () => {
  it('取卡之后的第一条用户消息；还没回的卡没有', () => {
    const ev = build([
      { kind: 'user', text: '找选题', attachments: [] },
      { kind: 'decision', id: 'd1', title: '选个主题', question: '?', options: [], allowText: true },
      { kind: 'turn_end', ok: true, lastAssistantSeq: null },
      { kind: 'user', text: '选择：A', attachments: [] },
      { kind: 'decision', id: 'd2', title: '确认', question: '?', options: [], allowText: true },
      { kind: 'decision', id: 'd3', title: '确认 2', question: '?', options: [], allowText: true },
      { kind: 'turn_end', ok: true, lastAssistantSeq: null },
    ]);
    const answers = decisionAnswers(ev);
    expect(answers.get(2)).toBe('选择：A');
    expect(answers.has(5)).toBe(false);
    expect(answers.has(6)).toBe(false);
    const more = [...ev, ...build([{ kind: 'user', text: '都行', attachments: [] }]).map((e) => ({ ...e, seq: 8 }))];
    const after = decisionAnswers(more);
    expect(after.get(5)).toBe('都行');
    expect(after.get(6)).toBe('都行');
  });
});
