// 网页工作台的接口：会话绑定视频和过滤、[当前视频] 标记往返、一条视频的全部成果、飞书接入状态。
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { buildPrompt, contentNote, decisionNote, parsePrompt } from '../src/prompt.ts';
import { convertTranscript, expectedTranscriptPath } from '../src/transcripts.ts';
import { sessionTitle, stripPaths, touches, workedOn } from '../src/sessionmeta.ts';
import { openDb } from '../src/db/db.ts';
import { saveSession } from '../src/db/records.ts';
import { FakeSdk, FEISHU_ID, makeWorkspace, placeFeishuFixture, post, startRunner, testConfig, vc, vcOk, type Started } from './helpers.ts';

function say(text: string): SDKMessage {
  return { type: 'assistant', parent_tool_use_id: null, uuid: 'a', session_id: 's', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } } as unknown as SDKMessage;
}
function result(): SDKMessage {
  return { type: 'result', subtype: 'success', is_error: false, duration_ms: 10, total_cost_usd: 0.01, permission_denials: [], session_id: 's' } as unknown as SDKMessage;
}
function bash(id: string, command: string): SDKMessage {
  return { type: 'assistant', parent_tool_use_id: null, uuid: 'b-' + id, session_id: 's', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } } as unknown as SDKMessage;
}
function toolResult(id: string, text: string): SDKMessage {
  return { type: 'user', parent_tool_use_id: null, session_id: 's', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } } as unknown as SDKMessage;
}
/** 带用量的回复：上下文 = input + cache_read。 */
function sayWithContext(text: string, context: number): SDKMessage {
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'a',
    session_id: 's',
    message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 10, cache_read_input_tokens: context - 10, cache_creation_input_tokens: 0, output_tokens: 5 } },
  } as unknown as SDKMessage;
}
/** /compact 的回放：压缩边界和 result（total_cost_usd 是会话累计的）。 */
function compacted(totalCost: number): SDKMessage[] {
  return [
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 200_000, post_tokens: 9000 }, session_id: 's' },
    { type: 'result', subtype: 'success', is_error: false, duration_ms: 5, total_cost_usd: totalCost, permission_denials: [], session_id: 's' },
  ] as unknown as SDKMessage[];
}
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('会话标题和归属的规则', () => {
  test('标题：第一行有字的那行，去掉路径和链接；什么都不剩用动作名，再不行写上传了几个文件', () => {
    assert.equal(sessionTitle({ text: 'data/media/_inbox/uploads/公司介绍.pdf\n帮我做个模板' }), '帮我做个模板');
    assert.equal(sessionTitle({ text: 'https://v.douyin.com/abc/ 拆一下这条' }), '拆一下这条');
    assert.equal(sessionTitle({ text: '看看 /Users/li/Desktop/a.mp4 这个' }), '看看 这个');
    assert.equal(sessionTitle({ text: '抖音/小红书都发' }), '抖音/小红书都发', '不是路径的斜杠不动');
    assert.equal(sessionTitle({ text: 'operations/contents/CNT-0001/script.md', intent: { label: '这里要改' } }), '这里要改');
    assert.equal(sessionTitle({ text: '', attachments: [{}, {}] }), '上传了 2 个文件');
    assert.equal(sessionTitle({ text: 'data/media/x.mp4' }), '');
    assert.equal(stripPaths('稿子在 operations/contents/CNT-0001/script.md。'), '稿子在');
  });

  test('归属：只认真的动过——content add 建的、content set、decide open --content、改它名下的文件；提到编号、读文件不算', () => {
    const ev = (list: Record<string, unknown>[]) => list.map((e, i) => ({ seq: i + 1, ts: 't', ...e })) as any;
    assert.deepEqual(workedOn(ev([{ kind: 'tool', toolUseId: 'a', name: 'Bash', summary: '$ vc content set CNT-0001 --stage 脚本' }])), ['CNT-0001']);
    assert.deepEqual(workedOn(ev([{ kind: 'tool', toolUseId: 'a', name: 'Bash', summary: '$ vc decide open --kind 脚本 --content CNT-0003 --title t' }])), ['CNT-0003']);
    assert.deepEqual(workedOn(ev([{ kind: 'tool', toolUseId: 'a', name: 'Write', summary: '修改 data/media/CNT-0002/final/final.md' }])), ['CNT-0002']);
    assert.deepEqual(workedOn(ev([{ kind: 'agent_activity', agentId: 'x', text: '修改 operations/contents/CNT-0004/script.md' }])), ['CNT-0004'], '协作员工动的也算');
    assert.deepEqual(
      workedOn(ev([{ kind: 'tool', toolUseId: 'n', name: 'Bash', summary: '$ vc content add --title 新的' }, { kind: 'tool_result', toolUseId: 'n', isError: false, summary: '{"id":"CNT-0005"}' }])),
      ['CNT-0005'],
    );
    assert.deepEqual(
      workedOn(
        ev([
          { kind: 'assistant', text: 'CNT-0001 已经交付了' },
          { kind: 'tool', toolUseId: 'r', name: 'Read', summary: '读取 operations/contents/CNT-0001/script.md' },
          { kind: 'tool', toolUseId: 'l', name: 'Bash', summary: '$ vc content list' },
          { kind: 'tool_result', toolUseId: 'l', isError: false, summary: 'CNT-0001 CNT-0002' },
        ]),
      ),
      [],
    );
  });
});

describe('[当前视频] 标记', () => {
  test('在标记行之后、[决策已记录] 之前；parsePrompt 还原出 content，不当作原文或附件', () => {
    const prompt = buildPrompt('就这版', 'expert', [{ path: 'data/media/CNT-0001/uploads/a.mp4' }], [contentNote('CNT-0001'), decisionNote('DEC-0002')]);
    assert.equal(prompt, '[网页输入][专家模式]\n[当前视频 CNT-0001]\n[决策已记录 DEC-0002]\n附件：data/media/CNT-0001/uploads/a.mp4\n\n就这版');
    assert.deepEqual(parsePrompt(prompt), {
      text: '就这版',
      mode: 'expert',
      source: 'web',
      attachments: [{ id: null, name: 'a.mp4', path: 'data/media/CNT-0001/uploads/a.mp4' }],
      refs: [],
      content: 'CNT-0001',
    });
    assert.equal(parsePrompt('[网页输入][boss模式]\n\n没说哪条视频').content, null);
    assert.equal(parsePrompt('飞书里说的话 [当前视频 CNT-0001]').content, null, '飞书会话没有这一行');
    assert.equal(parsePrompt('[网页输入][boss模式]\n\n[当前视频 CNT-0001]').content, null, '原文里的不算');
  });

  test('会话文件转事件时 user 事件带回 content', () => {
    const env = makeWorkspace();
    try {
      const file = expectedTranscriptPath(env.claudeDir, env.ws, '11111111-1111-4111-8111-111111111111');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        [
          { type: 'user', message: { role: 'user', content: '[网页输入][boss模式]\n[当前视频 CNT-0003]\n\n改开头' }, cwd: env.ws, timestamp: '2026-10-29T01:00:00Z' },
          { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '好' }], stop_reason: 'end_turn' } },
          { type: 'user', message: { role: 'user', content: '飞书：再短点' }, cwd: env.ws, timestamp: '2026-10-29T02:00:00Z' },
        ]
          .map((x) => JSON.stringify(x) + '\n')
          .join(''),
      );
      const users = convertTranscript(file, env.ws).filter((e) => e.kind === 'user') as any[];
      assert.deepEqual(users.map((u) => [u.text, u.source, u.content]), [
        ['改开头', 'web', 'CNT-0003'],
        ['飞书：再短点', 'feishu', undefined],
      ]);
    } finally {
      env.cleanup();
    }
  });
});

describe('会话绑定视频', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let sdk: FakeSdk;
  let r: Started;
  beforeEach(async () => {
    env = makeWorkspace();
    sdk = new FakeSdk();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客');
    vcOk(env.ws, 'content', 'add', '--title', '第二条');
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });
  const send = (id: string, body: Record<string, unknown>) => r.api(`/api/sessions/${id}/messages`, post(body));

  test('启动时复核归属：动过的视频正好一条（客户库里真有）就绑；只提到编号、两条、没有、不存在的都不绑；以前错绑的解绑；客户自己带视频开始的不动', async () => {
    const make = async () => (await r.json('/api/sessions', { method: 'POST' })).id as string;
    const [one, mention, two, none, ghost, wrong, explicit] = [await make(), await make(), await make(), await make(), await make(), await make(), await make()];
    const dir = join(env.ws, '.video-core', 'sessions');
    const line = (seq: number, body: Record<string, unknown>) => JSON.stringify({ seq, ts: '2026-10-28T10:00:00+08:00', ...body }) + '\n';
    appendFileSync(join(dir, `${one}.jsonl`), line(1, { kind: 'tool', toolUseId: 't', name: 'Bash', summary: '$ vc content set CNT-0001 --stage 脚本' }));
    appendFileSync(join(dir, `${one}.jsonl`), line(2, { kind: 'tool', toolUseId: 'u', name: 'Read', summary: '读取 references/examples/fde-CNT-0021-script-v001.md' }));
    appendFileSync(join(dir, `${mention}.jsonl`), line(1, { kind: 'assistant', text: '风格模板做好了，CNT-0001 那条想用就说一声' }));
    appendFileSync(join(dir, `${two}.jsonl`), line(1, { kind: 'tool', toolUseId: 'a', name: 'Bash', summary: '$ vc content set CNT-0001 --next x && vc content set CNT-0002 --next y' }));
    appendFileSync(join(dir, `${none}.jsonl`), line(1, { kind: 'assistant', text: '你好' }));
    appendFileSync(join(dir, `${ghost}.jsonl`), line(1, { kind: 'tool', toolUseId: 'g', name: 'Bash', summary: '$ vc content set CNT-0404 --stage 脚本' }));
    // 以前按“只提到一条”错绑上的：第一句话没带视频，日志里只是提到
    // 文件名里带着编号、标题是路径：解绑，标题按新规则重起
    appendFileSync(join(dir, `${wrong}.jsonl`), line(1, { kind: 'user', text: 'data/media/_inbox/uploads/CNT-0002-v003.mp4 拆成模版', mode: 'boss', source: 'web', attachments: [], refs: [] }));
    appendFileSync(join(dir, `${wrong}.jsonl`), line(2, { kind: 'tool', toolUseId: 'd', name: 'Bash', summary: '$ vc decide open --kind 其他 --title "用新模板当默认风格" --question q' }));
    r.runner.db.run('UPDATE session SET content = ?, title = ? WHERE id = ?', 'CNT-0002', 'data/media/_inbox/uploads/CNT-0002-v003.mp4 拆成…', wrong);
    // 客户在视频页里开始的：第一句话带着视频，就算日志里没动过也不动
    appendFileSync(join(dir, `${explicit}.jsonl`), line(1, { kind: 'user', text: '说说进度', mode: 'boss', source: 'web', attachments: [], refs: [], content: 'CNT-0002' }));
    r.runner.db.run('UPDATE session SET content = ? WHERE id = ?', 'CNT-0002', explicit);
    await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    const bound = Object.fromEntries((await r.json('/api/sessions')).map((x: any) => [x.id, x.content]));
    assert.deepEqual(
      [one, mention, two, none, ghost, wrong, explicit].map((id) => bound[id]),
      ['CNT-0001', null, null, null, null, null, 'CNT-0002'],
    );
    const titles = Object.fromEntries((await r.json('/api/sessions')).map((x: any) => [x.id, x.title]));
    assert.equal(titles[wrong], '拆成模版');
    assert.equal(titles[none], '新会话', '标题没有路径的不动');
  });

  test('新视频页开始的会话：这一轮数字员工动了哪条视频就归到它下面；只是提到的不归', async () => {
    const moved = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(bash('t1', 'vc content set CNT-0002 --stage 脚本 --next 写稿'), toolResult('t1', '{"id":"CNT-0002"}'), say('开始写稿了'), result());
    await send(moved, { text: '用这些资料做一条' });
    await r.runner.sessions.idle();
    const talk = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('CNT-0001 已经交付了，要再做一条吗'), result());
    await send(talk, { text: '之前那条怎么样了' });
    await r.runner.sessions.idle();
    const list = Object.fromEntries((await r.json('/api/sessions')).map((x: any) => [x.id, x.content]));
    assert.deepEqual([list[moved], list[talk]], ['CNT-0002', null]);
  });

  test('标题不露路径：第一句是文件路径时用下一行的话', async () => {
    const id = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('好'), result());
    await send(id, { text: 'data/media/_inbox/uploads/对标.mp4\n照这个做个模板' });
    await r.runner.sessions.idle();
    assert.equal((await r.json('/api/sessions')).find((x: any) => x.id === id).title, '照这个做个模板');
  });

  test('POST /api/sessions 带 content 就绑上；列表项有 content；?content= 只列这条视频的；不存在的视频 400', async () => {
    const bound = (await r.json('/api/sessions', post({ content: 'CNT-0001' }))).id;
    const loose = (await r.json('/api/sessions', { method: 'POST' })).id;
    assert.equal((await r.api('/api/sessions', post({ content: 'CNT-0404' }))).status, 400);
    assert.equal((await r.api('/api/sessions', post({ content: 3 }))).status, 400);
    const all = await r.json('/api/sessions');
    assert.deepEqual(all.map((s: any) => [s.id, s.content]).sort(), [
      [bound, 'CNT-0001'],
      [loose, null],
    ].sort());
    assert.deepEqual((await r.json('/api/sessions?content=CNT-0001')).map((s: any) => s.id), [bound]);
    assert.deepEqual(await r.json('/api/sessions?content=CNT-0002'), []);
    assert.equal(r.runner.db.get<any>('SELECT content FROM session WHERE id = ?', bound).content, 'CNT-0001');
  });

  test('发消息带 contentId：第一次带时绑上；标记后加 [当前视频]；之后不带也用绑的；带别的只影响这一条', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    for (let i = 0; i < 3; i++) sdk.push(say('好'), result());
    assert.equal((await send(id, { text: '写脚本', contentId: 'CNT-0002' })).status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, '[网页输入][快速模式]\n[当前视频 CNT-0002]\n\n写脚本');
    assert.equal((await r.json('/api/sessions'))[0].content, 'CNT-0002');
    await send(id, { text: '再改改' });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[1].prompt, '[网页输入][快速模式]\n[当前视频 CNT-0002]\n\n再改改');
    await send(id, { text: '顺便看看那条', contentId: 'CNT-0001' });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[2].prompt, '[网页输入][快速模式]\n[当前视频 CNT-0001]\n\n顺便看看那条');
    assert.equal((await r.json('/api/sessions'))[0].content, 'CNT-0002', '只在第一次带时绑');
    const users = (await r.json(`/api/sessions/${id}/events`)).filter((e: any) => e.kind === 'user');
    assert.deepEqual(users.map((u: any) => u.content), ['CNT-0002', 'CNT-0002', 'CNT-0001']);
    // 没绑也没带的会话不加这一行
    const plain = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('好'), result());
    await send(plain, { text: '随便问问' });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[3].prompt, '[网页输入][快速模式]\n\n随便问问');
    assert.ok(!('content' in (await r.json(`/api/sessions/${plain}/events`))[0]));
    // 绑定存在库里，重启后还在
    await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    assert.deepEqual((await r.json('/api/sessions?content=CNT-0002')).map((s: any) => s.id), [id]);
  });

  test('contentId 不存在或不是字符串 400、不开跑；和决策卡一起时 [当前视频] 在 [决策已记录] 前', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    assert.equal((await send(id, { text: 'x', contentId: 'CNT-0404' })).status, 400);
    assert.equal((await send(id, { text: 'x', contentId: ['CNT-0001'] })).status, 400);
    assert.equal(sdk.calls.length, 0);
    assert.equal((await r.json('/api/sessions'))[0].content, null);
    const d = vcOk(env.ws, 'decide', 'open', '--kind', '脚本', '--content', 'CNT-0001', '--title', '确认脚本', '--question', '可以吗？', '--option', 'confirm=确认脚本', '--allow-text');
    sdk.push(say('好'), result());
    await send(id, { text: '确认脚本', contentId: 'CNT-0001', decision: { id: d.id, optionId: 'confirm' } });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, `[网页输入][快速模式]\n[当前视频 CNT-0001]\n[决策已记录 ${d.id}]\n\n确认脚本`);
  });

  test('飞书会话：没接管时 content 为 null；网页带 contentId 发消息后接管并绑上', async () => {
    placeFeishuFixture(env.ws, env.claudeDir);
    assert.equal((await r.json('/api/sessions')).find((s: any) => s.id === FEISHU_ID).content, null);
    sdk.push(say('好'), result());
    assert.equal((await send(FEISHU_ID, { text: '接着做这条', contentId: 'CNT-0001' })).status, 202);
    await r.runner.sessions.idle();
    assert.deepEqual((await r.json('/api/sessions?content=CNT-0001')).map((s: any) => [s.id, s.source]), [[FEISHU_ID, 'feishu']]);
  });

  test('输入标记按对话绑定的视频的模式算：专家模式的视频写 [专家模式]，快速模式的视频、没绑视频的对话写 [快速模式]；请求体的 mode 不看；user 事件记 fast／expert', async () => {
    vcOk(env.ws, 'content', 'set', 'CNT-0002', '--mode', 'expert');
    const expert = (await r.json('/api/sessions', post({ content: 'CNT-0002' }))).id;
    const fast = (await r.json('/api/sessions', post({ content: 'CNT-0001' }))).id;
    const loose = (await r.json('/api/sessions', { method: 'POST' })).id;
    const turn = async (id: string, body: Record<string, unknown>) => {
      sdk.push(say('好'), result());
      assert.equal((await send(id, body)).status, 202);
      await r.runner.sessions.idle();
      return sdk.calls.at(-1)!.prompt;
    };
    // 老网页还会发 mode（boss／process，甚至乱写的），照收、不看
    assert.equal(await turn(expert, { text: '改开头', mode: 'boss' }), '[网页输入][专家模式]\n[当前视频 CNT-0002]\n\n改开头');
    assert.equal(await turn(fast, { text: '写稿', mode: 'process' }), '[网页输入][快速模式]\n[当前视频 CNT-0001]\n\n写稿');
    assert.equal(await turn(loose, { text: '随便聊聊', mode: 'god' }), '[网页输入][快速模式]\n\n随便聊聊');
    // 消息带了视频：按带的那条算
    assert.equal(await turn(loose, { text: '看看那条', contentId: 'CNT-0002' }), '[网页输入][专家模式]\n[当前视频 CNT-0002]\n\n看看那条');
    // 视频切回快速模式（还没有专家工程），同一个对话下一句就是快速
    vcOk(env.ws, 'content', 'set', 'CNT-0002', '--mode', 'fast');
    assert.equal(await turn(expert, { text: '再看看' }), '[网页输入][快速模式]\n[当前视频 CNT-0002]\n\n再看看');
    const modes = async (id: string) => (await r.json(`/api/sessions/${id}/events`)).filter((e: any) => e.kind === 'user').map((e: any) => e.mode);
    assert.deepEqual(await modes(expert), ['expert', 'fast']);
    assert.deepEqual(await modes(fast), ['fast']);
    assert.deepEqual(await modes(loose), ['fast', 'expert']);
  });

  test('飞书来的输入按快速模式；接管后网页发的按绑定的视频算', async () => {
    placeFeishuFixture(env.ws, env.claudeDir);
    const before = (await r.json(`/api/sessions/${FEISHU_ID}/events`)).filter((e: any) => e.kind === 'user');
    assert.deepEqual(before.map((e: any) => [e.source, e.mode]), [['feishu', 'fast'], ['web', 'expert']], '飞书的是快速，老的 [流程模式] 网页输入当专家');
    vcOk(env.ws, 'content', 'set', 'CNT-0001', '--mode', 'expert');
    sdk.push(say('好'), result());
    assert.equal((await send(FEISHU_ID, { text: '接着做这条', contentId: 'CNT-0001' })).status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, '[网页输入][专家模式]\n[当前视频 CNT-0001]\n\n接着做这条');
  });
});

describe('GET /api/contents/<CNT>', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let r: Started;
  beforeEach(async () => {
    env = makeWorkspace();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query });
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });

  const touch = (rel: string, text = 'x', mtime?: string) => {
    const file = join(env.ws, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mtime) utimesSync(file, new Date(mtime), new Date(mtime));
  };

  test('一条视频的全部成果：字段、风格、成果文件按名字认种类、素材、粗剪、成片按版本配对、决策、会话', async () => {
    vcOk(env.ws, 'ip', 'add', '--name', '王总');
    vcOk(env.ws, 'ip', 'set', 'IP-0001', '--style', 'knowledge');
    vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客', '--ip', 'IP-0001');
    vcOk(env.ws, 'content', 'set', 'CNT-0001', '--stage', '成片', '--status', '待确认', '--next', '等客户确认成片');
    vcOk(env.ws, 'content', 'add', '--title', '别的视频');
    const dir = 'operations/contents/CNT-0001';
    const t = '2026-10-29T10:00:00+08:00';
    for (const name of ['final.md', 'script.md', 'notes.md', 'brief.md', 'production-plan.md', 'storyboard.md', 'recording-guide.md', 'topics.md', 'script-v2.md']) touch(`${dir}/${name}`, `# ${name}`, t);
    touch(`${dir}/teardown/拆解.md`, '# 拆解', t);
    touch(`${dir}/.draft.md`, '隐藏的');
    touch(`${dir}/cover.png`, 'png');
    const d = vcOk(env.ws, 'decide', 'open', '--kind', '成片', '--content', 'CNT-0001', '--title', '确认成片', '--question', '可以发吗？', '--option', 'confirm=确认成片', '--allow-text');
    vcOk(env.ws, 'decide', 'open', '--kind', '其他', '--content', 'CNT-0002', '--title', '别的', '--question', '?', '--allow-text');
    touch('data/media/CNT-0001/edit/cut/a-roll.mp4', 'mp4');
    for (const f of ['成片-v001.mp4', '封面-v001.jpg', '成片-v002.mp4', '封面-v003.jpg', '成片-v002.mov', '封面-v004.mp4', 'final-v005.mp4']) touch(`data/media/CNT-0001/final/${f}`);
    const up: any = await (await r.api('/api/uploads?name=' + encodeURIComponent('口播.m4a') + '&scope=CNT-0001', { method: 'PUT', body: Buffer.from('m4a') })).json();
    await r.api('/api/uploads?name=a.pdf', { method: 'PUT', body: Buffer.from('pdf') });
    const bound = (await r.json('/api/sessions', post({ content: 'CNT-0001' }))).id;
    await r.json('/api/sessions', post({ content: 'CNT-0002' }));

    const detail = await r.json('/api/contents/CNT-0001');
    assert.deepEqual(
      { ...detail, files: undefined, uploads: undefined, decisions: undefined, sessions: undefined, createdAt: undefined, updatedAt: undefined },
      {
        id: 'CNT-0001',
        title: '三分钟讲清获客',
        stage: '成片',
        status: '待确认',
        next: '等客户确认成片',
        ip: 'IP-0001',
        account: null,
        platform: null,
        style: { id: 'knowledge', name: '知识卡片', from: 'ip' },
        mode: 'fast',
        studio: 'none',
        dir: 'operations/contents/CNT-0001',
        roughCut: 'data/media/CNT-0001/edit/cut/a-roll.mp4',
        finals: [
          { version: 3, cover: 'data/media/CNT-0001/final/封面-v003.jpg' },
          { version: 2, video: 'data/media/CNT-0001/final/成片-v002.mp4' },
          { version: 1, video: 'data/media/CNT-0001/final/成片-v001.mp4', cover: 'data/media/CNT-0001/final/封面-v001.jpg' },
        ],
        files: undefined,
        uploads: undefined,
        decisions: undefined,
        sessions: undefined,
        createdAt: undefined,
        updatedAt: undefined,
      },
    );
    assert.deepEqual(
      detail.files.map((f: any) => [f.name, f.kind]),
      [
        ['topics.md', 'topics'],
        ['brief.md', 'brief'],
        ['script.md', 'script'],
        ['recording-guide.md', 'recording-guide'],
        ['storyboard.md', 'storyboard'],
        ['production-plan.md', 'production-plan'],
        ['final.md', 'final'],
        ['notes.md', 'other'],
        ['script-v2.md', 'other'],
        ['teardown/拆解.md', 'other'],
      ],
    );
    assert.deepEqual(detail.files[2], { name: 'script.md', path: 'operations/contents/CNT-0001/script.md', kind: 'script', updatedAt: t });
    assert.deepEqual(detail.uploads.map((m: any) => [m.id, m.name, m.scope]), [[up.id, '口播.m4a', 'CNT-0001']]);
    assert.deepEqual(detail.decisions.map((x: any) => [x.id, x.kind, x.status, x.page]), [[d.id, '成片', '待决定', `${dir}/decisions/${d.id}.md`]]);
    assert.deepEqual(detail.sessions.map((s: any) => [s.id, s.content, s.source]), [[bound, 'CNT-0001', 'web']]);
    for (const f of detail.files) assert.equal((await r.api(`/api/files/${encodeURI(f.path)}`)).status, 200, f.path);

    // 内容上指定了风格：from content；没有粗剪、成片、成果文件时这几项为空
    vcOk(env.ws, 'content', 'set', 'CNT-0002', '--style', 'variety');
    const other = await r.json('/api/contents/CNT-0002');
    assert.deepEqual([other.style, other.files, other.uploads, other.finals, 'roughCut' in other], [{ id: 'variety', name: '综艺花字', from: 'content' }, [], [], [], false]);
    assert.equal(other.decisions.length, 1);
  });

  test('没有这条视频 404', async () => {
    let res = await r.api('/api/contents/CNT-0404');
    assert.deepEqual([res.status, ((await res.json()) as any).error], [404, '没有 CNT-0404 这条视频']);
    res = await r.api('/api/contents/%E0%A4%A');
    assert.equal(res.status, 404);
    await res.text();
    res = await r.api('/api/contents/CNT-0001/extra');
    assert.equal(res.status, 404);
    await res.text();
  });
});

describe('一个对话动过几条视频', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let sdk: FakeSdk;
  let r: Started;
  beforeEach(async () => {
    env = makeWorkspace();
    sdk = new FakeSdk();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客');
    vcOk(env.ws, 'content', 'add', '--title', '早餐怎么接');
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });
  const send = (id: string, body: Record<string, unknown>) => r.api(`/api/sessions/${id}/messages`, post(body));
  const ids = async (q: string) => (await r.json(`/api/sessions${q}`)).map((s: any) => s.id).sort();

  test('touches 分出建出来的视频', () => {
    const ev = [
      { seq: 1, ts: 't', kind: 'tool', toolUseId: 'n', name: 'Bash', summary: '$ vc content add --title 新的' },
      { seq: 2, ts: 't', kind: 'tool_result', toolUseId: 'n', isError: false, summary: '{"id":"CNT-0002"}' },
      { seq: 3, ts: 't', kind: 'tool', toolUseId: 'm', name: 'Bash', summary: '$ vc content set CNT-0001 --next 顺手' },
    ] as any;
    assert.deepEqual(touches(ev), { worked: ['CNT-0002', 'CNT-0001'], created: ['CNT-0002'] });
  });

  test('闲聊里建了一条视频、又顺手改了另一条：绑到建出来的那条，两条视频下都列出这个对话，不放进其他对话', async () => {
    const id = (await r.json('/api/sessions', { method: 'POST' })).id;
    const loose = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(bash('n', 'vc content add --title 早餐怎么接'), toolResult('n', '{"id":"CNT-0002"}'), bash('m', 'vc content set CNT-0001 --next 顺手改了'), toolResult('m', '{}'), say('建好了'), result());
    await send(id, { text: '基于这个视频出一个选题' });
    await r.runner.sessions.idle();
    const item = (await r.json('/api/sessions')).find((s: any) => s.id === id);
    assert.equal(item.content, 'CNT-0002');
    assert.deepEqual(item.videos, ['CNT-0002', 'CNT-0001']);
    assert.deepEqual(await ids('?content=CNT-0001'), [id]);
    assert.deepEqual(await ids('?content=CNT-0002'), [id]);
    assert.deepEqual((await r.json('/api/contents/CNT-0001')).sessions.map((s: any) => s.id), [id]);
    assert.deepEqual((await r.json('/api/sessions')).find((s: any) => s.id === loose).videos, []);
  });

  test('启动时复核：以前没绑上的多视频对话按新规则绑、videos 补齐；两条都只是改过的不绑，但两条下都列出', async () => {
    const make = async () => (await r.json('/api/sessions', { method: 'POST' })).id as string;
    const [made, two] = [await make(), await make()];
    const dir = join(env.ws, '.video-core', 'sessions');
    const line = (seq: number, body: Record<string, unknown>) => JSON.stringify({ seq, ts: '2026-11-02T10:00:00+08:00', ...body }) + '\n';
    appendFileSync(join(dir, `${made}.jsonl`), line(1, { kind: 'tool', toolUseId: 'n', name: 'Bash', summary: '$ vc content add --title 早餐怎么接' }));
    appendFileSync(join(dir, `${made}.jsonl`), line(2, { kind: 'tool_result', toolUseId: 'n', isError: false, summary: '{"id":"CNT-0002"}' }));
    appendFileSync(join(dir, `${made}.jsonl`), line(3, { kind: 'tool', toolUseId: 'm', name: 'Bash', summary: '$ vc content set CNT-0001 --next x' }));
    appendFileSync(join(dir, `${two}.jsonl`), line(1, { kind: 'tool', toolUseId: 'a', name: 'Bash', summary: '$ vc content set CNT-0001 --next x && vc content set CNT-0002 --next y' }));
    await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    const list = Object.fromEntries((await r.json('/api/sessions')).map((x: any) => [x.id, [x.content, x.videos]]));
    assert.deepEqual(list[made], ['CNT-0002', ['CNT-0002', 'CNT-0001']]);
    assert.deepEqual(list[two], [null, ['CNT-0001', 'CNT-0002']]);
    assert.deepEqual(await ids('?content=CNT-0001'), [made, two].sort());
  });
});

describe('会话压缩', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let sdk: FakeSdk;
  let r: Started;
  beforeEach(async () => {
    env = makeWorkspace();
    sdk = new FakeSdk();
    r = await startRunner(testConfig(env.ws, env.claudeDir, { compactTokens: 150_000 }), { query: sdk.query });
    vcOk(env.ws, 'content', 'add', '--title', '早餐怎么接');
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });
  const send = (id: string, body: Record<string, unknown>) => r.api(`/api/sessions/${id}/messages`, post(body));
  const usage = () => r.runner.db.all<any>('SELECT kind, cost_usd FROM usage ORDER BY id').map((u) => [u.kind, u.cost_usd]);

  test('这一轮视频换了阶段：后台 resume 同一个会话发 /compact，花费记成 compact（不算轮数），不出事件', async () => {
    const { id } = await r.json('/api/sessions', post({ content: 'CNT-0001' }));
    sdk.push({ wait: 'mid' }, say('脚本写好了'), result());
    sdk.push(...compacted(0.04));
    assert.equal((await send(id, { text: '写稿' })).status, 202);
    await until(() => sdk.calls.length === 1);
    vcOk(env.ws, 'content', 'set', 'CNT-0001', '--stage', '脚本');
    sdk.release('mid');
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 2);
    assert.match(sdk.calls[1].prompt, /^\/compact 只留接着干活需要的/);
    assert.equal(sdk.calls[1].options.resume, id);
    assert.deepEqual(usage(), [
      ['turn', 0.01],
      ['compact', 0.04],
    ]);
    assert.equal((await r.json('/api/usage')).turns, 1);
    const events = await r.json(`/api/sessions/${id}/events`);
    assert.equal(events.at(-1).kind, 'turn_end');
    assert.ok(!events.some((e: any) => /compact|压缩/.test(JSON.stringify(e))));
  });

  test('上下文到了 VC_COMPACT_TOKENS 也压；没到的、阶段没变的、停掉的不压', async () => {
    const { id } = await r.json('/api/sessions', post({ content: 'CNT-0001' }));
    sdk.push(sayWithContext('好', 149_000), result());
    await send(id, { text: '一' });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 1, '没到不压');
    sdk.push(sayWithContext('好', 160_000), result());
    sdk.push(...compacted(0.05));
    await send(id, { text: '二' });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 3);
    assert.match(sdk.calls[2].prompt, /^\/compact /);
    sdk.push({ wait: 'never' }, sayWithContext('好', 300_000), result());
    await send(id, { text: '三' });
    await until(() => sdk.calls.length === 4);
    await r.api(`/api/sessions/${id}/stop`, post({}));
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 4, '停掉的不压');
  });

  test('压缩没完时客户发来的消息照收，等压完再开跑', async () => {
    const { id } = await r.json('/api/sessions', post({ content: 'CNT-0001' }));
    sdk.push(sayWithContext('好', 200_000), result());
    sdk.push({ wait: 'compact' }, ...compacted(0.02));
    sdk.push(say('接着来'), result());
    await send(id, { text: '一' });
    await until(() => sdk.calls.length === 2);
    assert.equal((await send(id, { text: '二' })).status, 202);
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(sdk.calls.length, 2, '还在压缩，第二轮没开跑');
    sdk.release('compact');
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 3);
    assert.match(sdk.calls[2].prompt, /二$/);
    const events = await r.json(`/api/sessions/${id}/events`);
    assert.equal(events.filter((e: any) => e.kind === 'turn_end').length, 2);
  });
});

describe('vc history 和 vc context', () => {
  test('history 按视频和关键词查原话（只要客户和数字员工说的话）；context --hook 按 session_id 补状态，不带 JSON；出错也退出 0', () => {
    const env = makeWorkspace();
    try {
      vcOk(env.ws, 'content', 'add', '--title', '早餐怎么接');
      vcOk(env.ws, 'content', 'add', '--title', '保健品');
      vcOk(env.ws, 'content', 'set', 'CNT-0001', '--stage', '成片', '--status', '待确认', '--next', '等客户确认成片');
      const db = openDb(env.ws);
      const base = { source: 'web' as const, createdAt: 't', updatedAt: 't', cursor: 0 };
      saveSession(db, { ...base, id: 's1', title: '基于这个视频出一个选题', claudeSessionId: 'c1', aliases: ['c1'], content: 'CNT-0001', videos: ['CNT-0001', 'CNT-0002'] });
      saveSession(db, { ...base, id: 's2', title: '你是谁', claudeSessionId: 's2', aliases: ['s2'], content: null, videos: [] });
      db.close();
      const dir = join(env.ws, '.video-core', 'sessions');
      mkdirSync(dir, { recursive: true });
      const log = (id: string, events: Record<string, unknown>[]) =>
        writeFileSync(join(dir, `${id}.jsonl`), events.map((e, i) => JSON.stringify({ seq: i + 1, ...e }) + '\n').join(''));
      log('s1', [
        { ts: '2026-11-02T10:00:00+08:00', kind: 'user', text: '开头别用反问句，我不喜欢', mode: 'boss', source: 'web', attachments: [], refs: [] },
        { ts: '2026-11-02T10:00:05+08:00', kind: 'tool', toolUseId: 't', name: 'Bash', summary: '$ vc content show CNT-0001' },
        { ts: '2026-11-02T10:01:00+08:00', kind: 'assistant', text: '好的，开头改成直接给结论' },
      ]);
      log('s2', [{ ts: '2026-11-02T09:00:00+08:00', kind: 'user', text: '你是谁', mode: 'boss', source: 'web', attachments: [], refs: [] }]);
      const env2 = { CLAUDE_CONFIG_DIR: env.claudeDir };

      const hit = vc(env.ws, ['history', '--content', 'CNT-0002', '--q', '反问'], { env: env2 });
      assert.equal(hit.code, 0, hit.stderr);
      assert.deepEqual(hit.json.map((i: any) => [i.session, i.who, i.text]), [['s1', '客户', '开头别用反问句，我不喜欢']]);
      const last = vc(env.ws, ['history', '--limit', '2'], { env: env2 });
      assert.deepEqual(last.json.map((i: any) => i.text), ['开头别用反问句，我不喜欢', '好的，开头改成直接给结论']);
      assert.equal(vc(env.ws, ['history', '--limit', '0'], { env: env2 }).code, 2);

      const ctx = vc(env.ws, ['context', '--hook'], { env: env2, stdin: JSON.stringify({ session_id: 'c1', source: 'compact' }) });
      assert.equal(ctx.code, 0, ctx.stderr);
      assert.match(ctx.stdout, /当前视频 CNT-0001《早餐怎么接》：阶段 成片，状态 待确认，下一步：等客户确认成片/);
      assert.match(ctx.stdout, /这个对话还动过：\n  CNT-0002《保健品》/);
      assert.match(ctx.stdout, /vc history --content CNT-0001/);
      assert.ok(!ctx.stdout.trim().split('\n').at(-1)!.startsWith('{'), 'hook 输出不带 JSON');
      const unbound = vc(env.ws, ['context', '--hook'], { env: env2, stdin: JSON.stringify({ session_id: 's2' }) });
      assert.match(unbound.stdout, /在做的视频：\n  CNT-0001《早餐怎么接》 成片／待确认/);
      const json = vc(env.ws, ['context', '--session', 's1'], { env: env2 });
      assert.deepEqual(json.json, { session: 's1', content: 'CNT-0001', videos: ['CNT-0001', 'CNT-0002'] });
      const broken = vc(env.ws, ['context', '--hook'], { env: { ...env2, VC_WORKSPACE: join(env.ws, '没有') }, stdin: '{}' });
      assert.equal(broken.code, 0);
      assert.equal(broken.stdout, '');
    } finally {
      env.cleanup();
    }
  });
});
