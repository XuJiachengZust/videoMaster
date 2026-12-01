// 飞书会话：从 Claude Code 会话文件发现、转成事件。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { convertEntries, convertTranscript, encodeProjectPath, lastCostState, listTranscripts, projectDirs, readEntries } from '../src/transcripts.ts';
import { makeWorkspace, placeFeishuFixture, FEISHU_ID } from './helpers.ts';

describe('会话文件', () => {
  let env: ReturnType<typeof makeWorkspace>;
  before(() => (env = makeWorkspace()));
  after(() => env.cleanup());

  test('目录名编码同 Claude Code：非字母数字换成 -', () => {
    assert.equal(encodeProjectPath('/Users/li.xu/视频工作区'), '-Users-li-xu------');
    assert.equal(encodeProjectPath('/private/tmp/claude-501/x_y'), '-private-tmp-claude-501-x-y');
    assert.equal(projectDirs('/home/vc/.claude', '/workspace')[0], '/home/vc/.claude/projects/-workspace');
  });

  test('发现：标题、时间；没说过话的、cwd 对不上的不列', () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    const dir = projectDirs(env.claudeDir, env.ws)[0];
    writeFileSync(join(dir, 'empty-0000.jsonl'), '{"type":"queue-operation","operation":"enqueue"}\n');
    placeFeishuFixture(env.ws, env.claudeDir, '33333333-3333-4333-8333-333333333333', '/somewhere/else');
    const list = listTranscripts(env.claudeDir, env.ws);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, FEISHU_ID);
    assert.equal(list[0].file, file);
    assert.equal(list[0].title, '写口播稿');
    assert.equal(list[0].createdAt, '2026-10-27T10:00:00+08:00');
    assert.equal(list[0].open, false);
  });

  test('转换：用户输入、操作、后台子代理、decision、每轮的 turn_end 和花费', () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    const events = convertTranscript(file, env.ws) as any[];
    assert.deepEqual(
      events.map((e) => e.kind),
      [
        'user',
        'tool', // Skill
        'status',
        'tool_result',
        'agent', // 后台子代理开始
        'tool',
        'status',
        'tool_result', // Async agent launched
        'assistant',
        'decision',
        'turn_end',
        'agent', // 通知：子代理完成
        'assistant',
        'turn_end',
        'user',
        'assistant',
        'turn_end',
      ],
    );
    assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
    assert.deepEqual([events[0].text, events[0].source, events[0].mode], ['帮我写一版口播稿', 'feishu', 'fast'], '飞书来的按快速模式');
    assert.equal(events[0].ts, '2026-10-27T10:00:01+08:00');
    assert.equal(events[2].text, '正在写口播稿');
    assert.equal(events[4].status, 'running');
    assert.equal(events[8].text, '稿子写好了，先看开头。');
    assert.equal(events[9].question, '用哪个开头？');
    assert.deepEqual([events[10].costUsd, events[10].durationMs, events[10].lastAssistantSeq], [0.5, 60000, 9]);
    assert.deepEqual([events[11].status, events[11].summary], ['done', 'Agent "查同行开头" finished']);
    assert.deepEqual([events[13].costUsd, events[13].durationMs], [0.2, 20000]);
    const web = events[14];
    assert.deepEqual([web.text, web.source, web.mode], ['按稿子剪一下', 'web', 'expert'], '老的 [流程模式] 当专家模式');
    assert.deepEqual(web.attachments, [{ id: null, name: '20261027-100000-口播.mp4', path: 'data/media/_inbox/uploads/20261027-100000-口播.mp4' }]);
    assert.equal(events[16].costUsd, null);
    assert.equal(lastCostState(file), 0.7);
  });

  test('从字节偏移接着转：只出新条目的事件，编号接着来', () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    const { entries } = readEntries(file);
    const cut = entries.find((e) => e.obj.uuid === 'e12')!.offset;
    const tail = convertEntries(entries, { workspace: env.ws, from: cut, startSeq: 100 }) as any[];
    assert.deepEqual(
      tail.map((e) => [e.seq, e.kind]),
      [
        [101, 'user'],
        [102, 'assistant'],
        [103, 'turn_end'],
      ],
    );
    assert.equal(tail[2].lastAssistantSeq, 102);
  });

  test('写了一半的最后一行不算', () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    const before = readEntries(file);
    writeFileSync(file, readFileSync(file, 'utf8') + '{"type":"user","message":{"content":"半');
    const afterHalf = readEntries(file);
    assert.equal(afterHalf.entries.length, before.entries.length);
    assert.equal(afterHalf.end, before.end);
  });
});
