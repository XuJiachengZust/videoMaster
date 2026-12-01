// 事件归一：录好的 SDK 消息序列 → docs/mvp.md 的事件。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { Normalizer, splitDecisions, statusFor, type EventBody, type RunnerEvent } from '../src/events.ts';
import { buildPrompt, parsePrompt } from '../src/prompt.ts';
import { fixture } from './helpers.ts';

function collect(workspace = '/ws') {
  const events: RunnerEvent[] = [];
  const norm = new Normalizer((body: EventBody, ts?: string) => {
    const e = { ...body, seq: events.length + 1, ts: ts ?? 't' } as RunnerEvent;
    events.push(e);
    return e;
  }, workspace);
  return { events, norm };
}

describe('Normalizer', () => {
  test('一轮完整的主 agent + 子代理 + decision + 费用', () => {
    const { events, norm } = collect();
    norm.begin('正在思考');
    for (const m of fixture<SDKMessage[]>('sdk-turn.json')) norm.push(m);
    norm.finish({ baseCostUsd: 0, wallMs: 9999 });

    const kinds = events.map((e) => e.kind);
    assert.deepEqual(kinds, [
      'status', // 正在思考
      'assistant',
      'tool',
      'status', // 正在转写素材
      'tool_result',
      'agent', // running（来自 Agent tool_use）
      'tool',
      'status', // 正在分头处理
      'agent_activity',
      'agent_activity',
      'agent', // done（task_notification）
      'tool_result',
      'assistant',
      'decision',
      'turn_end',
    ]);
    const byKind = (k: string) => events.filter((e) => e.kind === k) as any[];
    assert.deepEqual(
      byKind('status').map((e) => e.text),
      ['正在思考', '正在转写素材', '正在分头处理：查行业动态'],
    );
    assert.equal(byKind('tool')[0].name, 'Bash');
    assert.match(byKind('tool')[0].summary, /^\$ python3 .*teardown\.py/);
    assert.equal(byKind('tool')[0].toolUseId, 'toolu_bash_1');
    assert.deepEqual(byKind('tool_result')[0], { kind: 'tool_result', toolUseId: 'toolu_bash_1', isError: false, summary: '已写出 words.json', seq: 5, ts: 't' });

    const agents = byKind('agent');
    assert.deepEqual(
      agents.map((a) => [a.id, a.status, a.name, a.summary]),
      [
        ['toolu_agent_1', 'running', '查行业动态', undefined],
        ['toolu_agent_1', 'done', '查行业动态', '找到 3 条动态'],
      ],
    );
    assert.deepEqual(
      byKind('agent_activity').map((a) => [a.agentId, a.text]),
      [
        ['toolu_agent_1', '我去搜一下。'],
        ['toolu_agent_1', '搜索：短视频 获客 2026'],
      ],
    );

    const assistants = byKind('assistant');
    assert.equal(assistants[1].text, '根据录音和行业动态，给你三个选题。\n\n选好告诉我。');
    assert.ok(!assistants[1].text.includes('```'));
    const decision = byKind('decision')[0];
    assert.equal(decision.title, '选题方向');
    assert.equal(decision.question, '这条视频讲哪个？');
    assert.equal(decision.allowText, true);
    assert.deepEqual(decision.options, [
      { id: 'a', label: '讲获客', detail: '推荐' },
      { id: 'b', label: '讲交付', detail: '' },
      { id: '讲团队', label: '讲团队', detail: '' },
    ]);
    assert.match(decision.id, /^abcdef1200-0$/);

    const end = events.at(-1) as any;
    assert.equal(end.kind, 'turn_end');
    assert.equal(end.ok, true);
    assert.equal(end.costUsd, 0.1234);
    assert.equal(end.durationMs, 4200);
    assert.equal(end.lastAssistantSeq, assistants[1].seq);
    assert.deepEqual(end.denials, ['$ rm -rf data/tmp']);
  });

  test('回放冒烟时录下的真实消息序列（hook、init、rate_limit_event、thinking、text、result）', () => {
    const { events, norm } = collect();
    norm.begin('正在思考');
    for (const m of fixture<SDKMessage[]>('sdk-smoke.json')) norm.push(m);
    norm.finish({ wallMs: 11354 });
    assert.deepEqual(
      events.map((e) => e.kind),
      ['status', 'assistant', 'turn_end'],
    );
    assert.equal((events[1] as any).text, '好');
    assert.deepEqual(
      (({ ok, costUsd, durationMs, lastAssistantSeq, denials }) => ({ ok, costUsd, durationMs, lastAssistantSeq, denials }))(events[2] as any),
      { ok: true, costUsd: 0.229327, durationMs: 4239, lastAssistantSeq: 2, denials: [] },
    );
  });

  test('续接的会话：花费按 SDK 的累计值减去之前记下的', () => {
    const { events, norm } = collect();
    norm.begin();
    for (const m of fixture<SDKMessage[]>('sdk-turn.json')) norm.push(m);
    const end = norm.finish({ baseCostUsd: 0.1 }) as any;
    assert.equal(end.costUsd, 0.0234);
    assert.equal(events.filter((e) => e.kind === 'turn_end').length, 1);
  });

  test('出错的 result、停止、没有 result 的收尾', () => {
    let { events, norm } = collect();
    norm.begin();
    norm.push({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['到了轮数上限'], total_cost_usd: 0.5, duration_ms: 10, permission_denials: [] } as any);
    let end = norm.finish() as any;
    assert.deepEqual(
      events.map((e) => e.kind),
      ['error', 'turn_end'],
    );
    assert.equal((events[0] as any).text, '到了轮数上限');
    assert.equal(end.ok, false);
    assert.equal(end.costUsd, 0.5);

    ({ events, norm } = collect());
    norm.begin();
    norm.push({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'ag', name: 'Agent', input: { description: '跑腿' } }] } } as any);
    norm.stopping = true;
    norm.push({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['aborted'], total_cost_usd: 0.01, duration_ms: 5, permission_denials: [] } as any);
    end = norm.finish({ stopped: true }) as any;
    assert.deepEqual(
      events.map((e) => e.kind),
      ['agent', 'tool', 'status', 'agent', 'system', 'turn_end'],
    );
    assert.deepEqual([(events[3] as any).status, (events[3] as any).summary], ['error', '已停止']);
    assert.equal((events[4] as any).text, '已停止');
    assert.equal(end.ok, false);

    ({ events, norm } = collect());
    norm.begin();
    end = norm.finish({ fatal: 'Claude Code process exited with code 1', wallMs: 1234 }) as any;
    assert.deepEqual(
      events.map((e) => e.kind),
      ['error', 'turn_end'],
    );
    assert.equal(end.costUsd, null);
    assert.equal(end.durationMs, 1234);
    assert.equal(end.lastAssistantSeq, null);
  });

  test('assistant 消息带 error（登录失效等）转成 error 事件', () => {
    const { events, norm } = collect();
    norm.begin();
    norm.push({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Invalid API key' }] } } as any);
    assert.deepEqual(events.map((e) => [e.kind, (e as any).text]), [['error', '登录失效，需要重新登录：Invalid API key']]);
  });

  test('一轮里 Claude Code 自己压缩上下文：进度显示“正在整理前面的对话”，压缩边界不出事件', () => {
    const { events, norm } = collect();
    norm.begin();
    norm.push({ type: 'system', subtype: 'status', status: 'compacting', session_id: 's' } as any);
    norm.push({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 200000 }, session_id: 's' } as any);
    assert.deepEqual(events.map((e) => [e.kind, (e as any).text]), [['status', '正在整理前面的对话']]);
  });

  test('后台子代理：tool_result 只是“已启动”，结束靠通知', () => {
    const { events, norm } = collect();
    norm.begin();
    norm.push({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'bg', name: 'Agent', input: { description: '后台查', run_in_background: true } }] } } as any);
    norm.push({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'bg', content: 'Async agent launched successfully.\nagentId: x' }] } } as any);
    assert.equal(events.filter((e) => e.kind === 'agent').length, 1);
    norm.push({ type: 'user', message: { content: '<task-notification>\n<tool-use-id>bg</tool-use-id>\n<status>failed</status>\n<summary>出错了</summary>\n</task-notification>' } } as any);
    const ends = events.filter((e) => e.kind === 'agent') as any[];
    assert.deepEqual([ends[1].status, ends[1].summary], ['error', '出错了']);
  });
});

describe('decision 代码块', () => {
  test('格式不对的块原样留下，最多 8 个选项，allow_text=false', () => {
    const bad = '看这个\n```decision\n{不是 JSON}\n```';
    assert.deepEqual(splitDecisions(bad), { body: bad, decisions: [] });
    const noQuestion = '```decision\n{"options": []}\n```';
    assert.equal(splitDecisions(noQuestion).decisions.length, 0);
    const many = '```decision\n' + JSON.stringify({ question: '选', options: Array.from({ length: 10 }, (_, i) => `选项${i}`), allow_text: false }) + '\n```';
    const { body, decisions } = splitDecisions(many);
    assert.equal(body, '');
    assert.equal(decisions[0].options.length, 8);
    assert.equal(decisions[0].allowText, false);
  });

  test('decision_id（vc decide open 生成）解析成 decisionId；没有就不带', () => {
    const text = '```decision\n{"decision_id":"DEC-0007","title":"确认脚本","question":"可以吗？","options":[{"id":"ok","label":"确认"}],"allow_text":true}\n```';
    const { decisions } = splitDecisions(text);
    assert.deepEqual(decisions[0], { decisionId: 'DEC-0007', title: '确认脚本', question: '可以吗？', options: [{ id: 'ok', label: '确认', detail: '' }], allowText: true });
    assert.ok(!('decisionId' in splitDecisions('```decision\n{"question":"q"}\n```').decisions[0]));
    const { events, norm } = collect();
    norm.push({ type: 'assistant', uuid: 'u-1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `请定一下\n\n${text}` }] } } as any);
    const card = events.find((e) => e.kind === 'decision') as any;
    assert.deepEqual([card.id, card.decisionId, card.title], ['u1-0', 'DEC-0007', '确认脚本']);
  });
});

describe('大白话进度', () => {
  test('按操作推进度', () => {
    assert.equal(statusFor('Bash', { command: 'vc-render --props p.json --assets a --out o.mp4' }), '正在渲染成片');
    assert.equal(statusFor('Bash', { command: 'vc-render --still --props p.json --assets a --at-ms 1200 --out f.jpg' }), '正在出画面');
    assert.equal(statusFor('Bash', { command: 'vc-studio still CNT-0001 --frame 30 --out f.png' }), '正在出画面');
    assert.equal(statusFor('Bash', { command: 'vc-studio render CNT-0001 --out o.mp4' }), '正在渲染成片');
    assert.equal(statusFor('Bash', { command: 'vc-studio new CNT-0001 --from props && vc-studio check CNT-0001' }), '正在展开专家工程');
    assert.equal(statusFor('Bash', { command: 'vc theme set CNT-0001 fonts.title=wenkai' }), '正在调整主题');
    assert.equal(statusFor('Bash', { command: 'python3 .agents/skills/video-teardown/scripts/teardown.py a.mp4 --out x' }), '正在拆解素材');
    assert.equal(statusFor('Bash', { command: 'python3 x/talking_cut.py plan' }), '正在粗剪口播');
    assert.equal(statusFor('Skill', { skill: 'video-script' }), '正在写口播稿');
    assert.equal(statusFor('Skill', { skill: 'remotion-best-practices' }), '正在制作包装动画');
    assert.equal(statusFor('Skill', { skill: 'video-topic' }), '正在找选题');
    assert.equal(statusFor('Write', { file_path: '/ws/data/media/CNT-0001/edit/props.json' }), '正在设计包装');
    assert.equal(statusFor('WebSearch', { query: '短视频 获客' }), '正在搜索：短视频 获客');
    assert.equal(statusFor('WebFetch', { url: 'https://www.example.com/a?b=1' }), '正在读网页：www.example.com');
    assert.equal(statusFor('WebFetch', {}), '正在读网页');
    assert.equal(statusFor('Bash', { command: 'vc decide open --kind 脚本 --content CNT-0001 --title t' }), '正在请你拍板');
    assert.equal(statusFor('Bash', { command: 'vc content set CNT-0001 --stage 录制' }), '正在更新记录');
    assert.equal(statusFor('Bash', { command: 'cd x && vc check' }), '正在核对记录');
    assert.equal(statusFor('mcp__x__y', {}), null);
  });
});

describe('输入标记', () => {
  test('拼出标记、附件行、空行、原文；还原时拿回原文', () => {
    const prompt = buildPrompt('剪一下', 'expert', [{ path: 'data/media/_inbox/uploads/a.mp4' }, { path: 'data/media/CNT-0001/uploads/b.m4a' }]);
    assert.equal(prompt, '[网页输入][专家模式]\n附件：data/media/_inbox/uploads/a.mp4\n附件：data/media/CNT-0001/uploads/b.m4a\n\n剪一下');
    assert.equal(buildPrompt('好', 'fast', []), '[网页输入][快速模式]\n\n好');
    const back = parsePrompt(prompt);
    assert.equal(back.text, '剪一下');
    assert.equal(back.mode, 'expert');
    assert.equal(back.source, 'web');
    assert.deepEqual(back.attachments.map((a) => a.path), ['data/media/_inbox/uploads/a.mp4', 'data/media/CNT-0001/uploads/b.m4a']);
    assert.equal(parsePrompt(buildPrompt('好', 'fast', [])).mode, 'fast');
    assert.deepEqual(parsePrompt('飞书里说的话'), { text: '飞书里说的话', mode: 'fast', source: 'feishu', attachments: [], refs: [], content: null });
  });

  test('老标记照旧能解析：[boss模式] 当快速，[流程模式] 当专家，只有 [网页输入] 没有模式的（老工作台，那时按流程模式）当专家', () => {
    const boss = parsePrompt('[网页输入][boss模式]\n[当前视频 CNT-0001]\n附件：data/media/_inbox/uploads/a.png\n\n确认');
    assert.deepEqual([boss.text, boss.mode, boss.source, boss.content, boss.attachments.map((x) => x.path)], ['确认', 'fast', 'web', 'CNT-0001', ['data/media/_inbox/uploads/a.png']]);
    assert.deepEqual([parsePrompt('[网页输入][流程模式]\n\n剪一下').mode, parsePrompt('[网页输入][流程模式]\n\n剪一下').text], ['expert', '剪一下']);
    assert.equal(parsePrompt('[网页输入]\n\n老工作台').mode, 'expert');
  });

  test('点了决策卡并已记录：标记行后面加一行 [决策已记录 DEC-XXXX]，还原时不当作附件或原文', () => {
    const prompt = buildPrompt('确认', 'fast', [{ path: 'data/media/_inbox/uploads/a.png' }], ['[决策已记录 DEC-0001]']);
    assert.equal(prompt, '[网页输入][快速模式]\n[决策已记录 DEC-0001]\n附件：data/media/_inbox/uploads/a.png\n\n确认');
    const back = parsePrompt(prompt);
    assert.deepEqual([back.text, back.mode, back.source, back.attachments.map((x) => x.path)], ['确认', 'fast', 'web', ['data/media/_inbox/uploads/a.png']]);
  });
});
