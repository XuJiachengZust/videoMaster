import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPrompt, parsePrompt } from '../src/prompt.ts';

test('不带标记的输入（终端里对工作区说的）照原话，按快速模式；来源值沿用 feishu', () => {
  assert.deepEqual(parsePrompt('  你好 '), { text: '你好', mode: 'fast', source: 'feishu', attachments: [], refs: [], content: null });
});

test('网页输入往返不变', () => {
  const p = parsePrompt(buildPrompt('看看成片', 'expert', [{ path: 'data/media/_inbox/uploads/a.mp4' }], ['[决策已记录 DEC-0001]']));
  assert.equal(p.text, '看看成片');
  assert.equal(p.mode, 'expert');
  assert.equal(p.source, 'web');
  assert.equal(p.attachments[0].path, 'data/media/_inbox/uploads/a.mp4');
});
