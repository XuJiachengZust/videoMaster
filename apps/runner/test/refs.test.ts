// 发消息带引用（refs，一键加进对话的东西）和动作标签（intent）：校验和 400、提示词格式和顺序、往返还原、只有引用或只有动作也能发；
// 动作的内置做法说明只进提示词，事件流、GET events、GET sessions、会话日志里都没有。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { INTENT_TYPES, type Ref } from '../src/events.ts';
import { INTENTS } from '../src/intents.ts';
import { buildPrompt, contentNote, decisionNote, intentNote, parsePrompt, refLines } from '../src/prompt.ts';
import { FakeSdk, makeWorkspace, post, readSse, startRunner, testConfig, vcOk, type Started } from './helpers.ts';

/** 内置做法说明的每一行（拿来搜有没有漏出去）。 */
const HOWTO_LINES = Object.values(INTENTS).flatMap((x) => x.prompt.split('\n'));
const howto = (type: keyof typeof INTENTS) => INTENTS[type].prompt.split('\n').map((l) => `动作说明：${l}`);
function assertNoHowto(text: string, where: string): void {
  for (const line of HOWTO_LINES) assert.ok(!text.includes(line.slice(0, 24)), `${where} 里漏出了内置做法说明：${line.slice(0, 24)}`);
  assert.ok(!text.includes('动作说明'), `${where} 里有“动作说明”`);
}

function say(text: string): SDKMessage {
  return { type: 'assistant', parent_tool_use_id: null, uuid: 'a', session_id: 's', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } } as unknown as SDKMessage;
}
function result(): SDKMessage {
  return { type: 'result', subtype: 'success', is_error: false, duration_ms: 10, total_cost_usd: 0.01, permission_denials: [], session_id: 's' } as unknown as SDKMessage;
}

const REFS: Ref[] = [
  { type: 'knowledge', id: '20261029-100000-001', label: '罗福莉访谈' },
  { type: 'content', id: 'CNT-0001', label: '三分钟讲清获客' },
  { type: 'file', path: 'operations/contents/CNT-0001/script.md', label: '口播稿' },
  { type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 72_500 },
  { type: 'decision', id: 'DEC-0001', label: '确认脚本' },
  { type: 'style', id: 'knowledge', label: '知识卡片' },
  { type: 'ip', id: 'IP-0001', label: '王总' },
  { type: 'quote', path: 'operations/contents/CNT-0001/script.md', label: '口播稿', text: '第一句：别再乱投流了。\n\n> 第二句带个引号\n  第三句缩进' },
];

describe('引用和动作写进提示词', () => {
  test('每个引用一行（附件行之后），quote 逐行加 > ；动作行在 [当前视频] 之后、[决策已记录] 之前', () => {
    const prompt = buildPrompt(
      '把这段改短一点',
      'fast',
      [{ path: 'data/media/CNT-0001/uploads/a.mp4' }],
      [contentNote('CNT-0001'), intentNote({ type: 'revise' }), decisionNote('DEC-0002')],
      REFS,
    );
    assert.equal(
      prompt,
      [
        '[网页输入][快速模式]',
        '[当前视频 CNT-0001]',
        '动作：这里要改',
        ...howto('revise'),
        '[决策已记录 DEC-0002]',
        '附件：data/media/CNT-0001/uploads/a.mp4',
        '引用：资料 20261029-100000-001 · 罗福莉访谈',
        '引用：视频 CNT-0001 · 三分钟讲清获客',
        '引用：文件 operations/contents/CNT-0001/script.md · 口播稿',
        '引用：媒体 data/media/CNT-0001/final/成片-v001.mp4 @01:12 · 成片 v001',
        '引用：决策 DEC-0001 · 确认脚本',
        '引用：风格 knowledge · 知识卡片',
        '引用：IP IP-0001 · 王总',
        '引用片段（口播稿 · operations/contents/CNT-0001/script.md）：',
        '> 第一句：别再乱投流了。',
        '>',
        '> > 第二句带个引号',
        '>   第三句缩进',
        '',
        '把这段改短一点',
      ].join('\n'),
    );
    const p = parsePrompt(prompt);
    assert.equal(p.text, '把这段改短一点', '引用、动作都不算原文');
    assert.deepEqual(p.intent, { type: 'revise', label: '这里要改' });
    assertNoHowto(JSON.stringify(p), '还原出的输入');
    assert.deepEqual(p.attachments.map((a) => a.path), ['data/media/CNT-0001/uploads/a.mp4']);
    assert.equal(p.content, 'CNT-0001');
    // 媒体的位置按秒还原（毫秒舍掉）
    assert.deepEqual(p.refs, REFS.map((r) => (r.type === 'media' ? { ...r, atMs: 72_000 } : r)));
  });

  test('没有名字的引用、一小时以上的位置也能往返；每种动作都还原成 {type, label}，动作说明丢掉', () => {
    const refs: Ref[] = [
      { type: 'file', path: 'data/media/_inbox/uploads/有 空格 的文件.pdf' },
      { type: 'media', path: 'data/media/CNT-0001/final/a.mp4', atMs: 3_723_000 },
      { type: 'quote', path: 'operations/contents/CNT-0001/brief.md', text: '一句' },
    ];
    assert.deepEqual(refs.flatMap(refLines), [
      '引用：文件 data/media/_inbox/uploads/有 空格 的文件.pdf',
      '引用：媒体 data/media/CNT-0001/final/a.mp4 @1:02:03',
      '引用片段（operations/contents/CNT-0001/brief.md）：',
      '> 一句',
    ]);
    const p = parsePrompt(buildPrompt('', 'expert', [], [intentNote({ type: 'new_ip' })], refs));
    assert.deepEqual(p.refs, refs);
    assert.deepEqual(p.intent, { type: 'new_ip', label: '新建 IP' });
    assert.equal(p.text, '');
    for (const type of INTENT_TYPES) {
      const back = parsePrompt(buildPrompt('好', 'fast', [], [intentNote({ type })]));
      assert.deepEqual([back.intent, back.text], [{ type, label: INTENTS[type].label }, '好']);
      assertNoHowto(JSON.stringify(back), type);
    }
    assert.equal(new Set(Object.values(INTENTS).map((x) => x.label)).size, INTENT_TYPES.length, '动作名不重复（靠它还原类型）');
    // 原文里写的“引用：”“动作：”不算
    const typed = parsePrompt('[网页输入][快速模式]\n\n引用：视频 CNT-0001\n动作：新建 IP');
    assert.deepEqual([typed.refs, typed.intent], [[], undefined]);
    // 不认识的动作名不当动作
    assert.equal(parsePrompt('[网页输入][boss模式]\n动作：乱来\n\n你好').intent, undefined);
    // 去掉了的动作（切到专家模式）：旧消息照旧还原成 {type, label}，动作说明丢掉
    const old = parsePrompt('[网页输入][流程模式]\n[当前视频 CNT-0001]\n动作：切到专家模式\n动作说明：这是流程模式视频面板上的按钮……\n\n');
    assert.deepEqual([old.intent, old.mode, old.content, old.text], [{ type: 'to_expert', label: '切到专家模式' }, 'expert', 'CNT-0001', '']);
    assert.ok(!(INTENT_TYPES as readonly string[]).includes('to_expert'), 'to_expert 不在能发的动作里');
  });
});

describe('画面引用（视频工作台点选）', () => {
  test('写成一行“引用：画面 <CNT> 第 N 帧 · 名字 · 代码位置 · 截图 路径”，缺的部分不写；能往返（composition 不进提示词）', () => {
    const full: Ref = {
      type: 'frame',
      id: 'CNT-0008',
      frame: 361,
      label: '<CardTitle> 字卡标题',
      source: 'src/scenes/Hook.tsx:42',
      composition: 'Main',
      path: 'data/media/CNT-0008/studio/.selection/a.png',
    };
    assert.deepEqual(refLines(full), ['引用：画面 CNT-0008 第 361 帧 · <CardTitle> 字卡标题 · src/scenes/Hook.tsx:42 · 截图 data/media/CNT-0008/studio/.selection/a.png']);
    assert.deepEqual(refLines({ type: 'frame', id: 'CNT-0008', frame: 0 }), ['引用：画面 CNT-0008 第 0 帧']);
    const refs: Ref[] = [
      full,
      { type: 'frame', id: 'CNT-0008', frame: 0 },
      { type: 'frame', id: 'CNT-0008', frame: 5, source: 'src/scenes/Hook.tsx:7' },
      { type: 'frame', id: 'CNT-0008', frame: 6, label: '标题' },
      { type: 'frame', id: 'CNT-0008', frame: 7, label: '标题', path: 'data/media/CNT-0008/b.png' },
    ];
    const p = parsePrompt(buildPrompt('改成黄色', 'expert', [], [contentNote('CNT-0008')], refs));
    assert.equal(p.text, '改成黄色');
    assert.deepEqual(
      p.refs,
      refs.map((r) => {
        const { composition: _c, ...rest } = r as Extract<Ref, { type: 'frame' }>;
        return rest;
      }),
    );
  });
});

describe('发消息带 refs 和 intent', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let sdk: FakeSdk;
  let r: Started;
  let sid: string;
  let kid: string;
  beforeEach(async () => {
    env = makeWorkspace();
    sdk = new FakeSdk();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query, scanMs: 0 });
    vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客');
    vcOk(env.ws, 'ip', 'add', '--name', '王总');
    for (const [rel, body] of [
      ['operations/contents/CNT-0001/script.md', '# 口播稿\n'],
      ['data/media/CNT-0001/final/成片-v001.mp4', 'mp4'],
      ['reports/周报.md', '不许引用'],
    ]) {
      mkdirSync(join(env.ws, rel, '..'), { recursive: true });
      writeFileSync(join(env.ws, rel), body);
    }
    const up = await r.api('/api/uploads?name=笔记.md', { method: 'PUT', body: '获客笔记' });
    kid = ((await up.json()) as { id: string }).id;
    sid = (await r.json('/api/sessions', { method: 'POST' })).id;
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });
  const send = (body: Record<string, unknown>) => r.api(`/api/sessions/${sid}/messages`, post(body));
  const status = async (body: Record<string, unknown>): Promise<[number, string]> => {
    const res = await send(body);
    const json = (await res.json()) as { error?: string };
    return [res.status, json.error ?? ''];
  };

  test('只有引用、没有文字也能发：提示词带引用行，user 事件带 refs', async () => {
    sdk.push(say('好'), result());
    const refs = [
      { type: 'knowledge', id: kid, label: '笔记' },
      { type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: ' 成片\nv001 ', atMs: 12_000 },
      { type: 'quote', path: 'operations/contents/CNT-0001/script.md', label: '口播稿', text: '第一句\r\n第二句' },
    ];
    assert.equal((await send({ text: '', refs })).status, 202);
    await r.runner.sessions.idle();
    assert.equal(
      sdk.calls[0].prompt,
      [
        '[网页输入][快速模式]',
        `引用：资料 ${kid} · 笔记`,
        '引用：媒体 data/media/CNT-0001/final/成片-v001.mp4 @00:12 · 成片 v001',
        '引用片段（口播稿 · operations/contents/CNT-0001/script.md）：',
        '> 第一句',
        '> 第二句',
        '',
        '',
      ].join('\n'),
    );
    const [user] = (await r.json(`/api/sessions/${sid}/events`)).filter((e: any) => e.kind === 'user');
    assert.deepEqual(user.refs, [
      { type: 'knowledge', id: kid, label: '笔记' },
      { type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 12_000 },
      { type: 'quote', path: 'operations/contents/CNT-0001/script.md', label: '口播稿', text: '第一句\n第二句' },
    ]);
    assert.equal(user.text, '');
    assert.ok(!('intent' in user));
  });

  test('只有动作、没有文字也能发：动作行和动作说明在 [当前视频] 之后；前端传的动作名忽略；user 事件带 intent；会话标题用动作名', async () => {
    sdk.push(say('好'), result());
    assert.equal((await send({ intent: { type: 'new_ip', label: '前端随便写的' }, contentId: 'CNT-0001', refs: [{ type: 'ip', id: 'IP-0001', label: '王总' }] })).status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, ['[网页输入][快速模式]', '[当前视频 CNT-0001]', '动作：新建 IP', ...howto('new_ip'), '引用：IP IP-0001 · 王总', '', ''].join('\n'));
    const [user] = (await r.json(`/api/sessions/${sid}/events`)).filter((e: any) => e.kind === 'user');
    assert.deepEqual(user.intent, { type: 'new_ip', label: '新建 IP' });
    assert.deepEqual(user.refs, [{ type: 'ip', id: 'IP-0001', label: '王总' }]);
    assert.equal((await r.json('/api/sessions')).find((s: any) => s.id === sid).title, '新建 IP');
  });

  test('引用校验：类型、必填字段、编号要存在、路径只能是 data/media/ 和 operations/ 下的文件、原文限长', async () => {
    const cases: [unknown, RegExp][] = [
      ['CNT-0001', /refs 要是列表/],
      [[{ type: 'video', id: 'CNT-0001' }], /不认识的类型/],
      [[{ type: 'content' }], /缺少 id/],
      [[{ type: 'content', id: 'CNT-0404' }], /没有 CNT-0404/],
      [[{ type: 'knowledge', id: '20261029-000000-999' }], /没有/],
      [[{ type: 'decision', id: 'DEC-0001' }], /没有 DEC-0001/],
      [[{ type: 'style', id: 'STY-0009' }], /没有 STY-0009/],
      [[{ type: 'ip', id: 'IP-0002' }], /没有 IP-0002/],
      [[{ type: 'file' }], /缺少 path/],
      [[{ type: 'file', path: '../etc/passwd' }], /不能访问/],
      [[{ type: 'file', path: 'operations/../reports/周报.md' }], /不能访问/],
      [[{ type: 'file', path: '/etc/passwd' }], /不能访问/],
      [[{ type: 'file', path: 'reports/周报.md' }], /不能访问/],
      [[{ type: 'file', path: 'operations/contents/CNT-0001/没有.md' }], /没有这个文件/],
      [[{ type: 'file', path: 'operations/contents/CNT-0001' }], /没有这个文件/],
      [[{ type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', atMs: -1 }], /atMs/],
      [[{ type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', atMs: 1.5 }], /atMs/],
      [[{ type: 'quote', path: 'operations/contents/CNT-0001/script.md' }], /缺少 text/],
      [[{ type: 'quote', path: 'operations/contents/CNT-0001/script.md', text: '字'.repeat(2001) }], /最多 2000 字/],
      [[{ type: 'content', id: 'CNT-0001', label: 3 }], /label 要是字符串/],
      [[null], /要是对象/],
      [Array.from({ length: 21 }, () => ({ type: 'content', id: 'CNT-0001' })), /最多 20 个/],
    ];
    for (const [refs, why] of cases) {
      const [code, error] = await status({ text: '看看', refs });
      assert.equal(code, 400, JSON.stringify(refs).slice(0, 80));
      assert.match(error, why, JSON.stringify(refs).slice(0, 80));
    }
    // 2000 字正好可以；都没发出去
    sdk.push(say('好'), result());
    assert.equal((await send({ refs: [{ type: 'quote', path: 'operations/contents/CNT-0001/script.md', text: '字'.repeat(2000) }] })).status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 1);
  });

  test('画面引用校验：id 要是库里有的视频、frame 非负整数、文字一行且限长、截图只能是 data/media/ 下的文件；“ · ”换掉', async () => {
    mkdirSync(join(env.ws, 'data/media/CNT-0001/studio/.selection'), { recursive: true });
    writeFileSync(join(env.ws, 'data/media/CNT-0001/studio/.selection/a.png'), 'png');
    const frame = (extra: Record<string, unknown>) => [{ type: 'frame', id: 'CNT-0001', frame: 1, ...extra }];
    const cases: [unknown, RegExp][] = [
      [[{ type: 'frame', frame: 1 }], /缺少 id/],
      [frame({ id: 'CNT-0404' }), /没有 CNT-0404 这条视频/],
      [frame({ id: 'IP-0001' }), /没有 IP-0001 这条视频/],
      [frame({ frame: undefined }), /frame 要是非负整数/],
      [frame({ frame: -1 }), /frame 要是非负整数/],
      [frame({ frame: 1.5 }), /frame 要是非负整数/],
      [frame({ frame: '3' }), /frame 要是非负整数/],
      [frame({ source: 'x'.repeat(301) }), /source 不对/],
      [frame({ source: 'a\nb' }), /source 不对/],
      [frame({ composition: 5 }), /composition 要是字符串/],
      [frame({ composition: 'c'.repeat(101) }), /composition 不对/],
      [frame({ label: 7 }), /label 要是字符串/],
      [frame({ path: 'operations/contents/CNT-0001/script.md' }), /同帧截图只能是 data\/media\//],
      [frame({ path: 'data/media/CNT-0001/nope.png' }), /没有这个文件/],
      [frame({ path: '../a.png' }), /不能访问/],
    ];
    for (const [refs, why] of cases) {
      const [code, error] = await status({ text: '看看', refs });
      assert.equal(code, 400, JSON.stringify(refs).slice(0, 80));
      assert.match(error, why, JSON.stringify(refs).slice(0, 80));
    }
    sdk.push(say('好'), result());
    const ok = { type: 'frame', id: 'CNT-0001', frame: 0, label: '标题 · 大字', source: 'src/scenes/Hook.tsx:42', composition: 'Main', path: 'data/media/CNT-0001/studio/.selection/a.png' };
    assert.equal((await send({ text: '改', refs: [ok] })).status, 202);
    await r.runner.sessions.idle();
    assert.ok(sdk.calls[0].prompt.includes('引用：画面 CNT-0001 第 0 帧 · 标题・大字 · src/scenes/Hook.tsx:42 · 截图 data/media/CNT-0001/studio/.selection/a.png\n'));
    const [user] = (await r.json(`/api/sessions/${sid}/events`)).filter((e: any) => e.kind === 'user');
    assert.deepEqual(user.refs, [{ ...ok, label: '标题・大字' }]);
  });

  test('动作校验：type 只能是列出的那几种；什么都没有仍是 400', async () => {
    for (const [intent, why] of [
      ['new_ip', /intent 要是/],
      [{ type: 'delete_all', label: '删库' }, /intent.type 只能是/],
      [{ type: 'to_expert' }, /intent.type 只能是/],
      [{ label: '新建 IP' }, /intent.type 只能是/],
    ] as [unknown, RegExp][]) {
      const [code, error] = await status({ text: '', intent });
      assert.equal(code, 400);
      assert.match(error, why);
    }
    assert.deepEqual(await status({ text: '  ', refs: [] }), [400, '输入为空']);
    assert.equal(sdk.calls.length, 0);
  });

  test('GET /api/intents：只有类型和动作名（前端以它显示动作标签），没有做法说明；补充 IP 定位也在里面，切到专家模式不在（改走 POST /api/contents/:cnt/mode）', async () => {
    const list = await r.json('/api/intents');
    assert.deepEqual(list, INTENT_TYPES.map((type) => ({ type, label: INTENTS[type].label })));
    assert.equal(list.find((x: any) => x.type === 'to_expert' || x.label === '切到专家模式'), undefined);
    assert.ok(!('to_expert' in INTENTS));
    assert.deepEqual(Object.keys(list[0]).sort(), ['label', 'type']);
    assert.deepEqual(list.find((x: any) => x.type === 'improve_ip'), { type: 'improve_ip', label: '补充 IP 定位' });
    assertNoHowto(JSON.stringify(list), 'GET /api/intents');
    assert.match(INTENTS.improve_ip.prompt, /operations\/ips\/<IP>\.md/);
    assert.match(INTENTS.improve_ip.prompt, /改了哪几处/);
  });

  test('内置做法说明不对外：每种动作发一次，事件流（SSE）、GET events、GET sessions、会话日志里都搜不到', async () => {
    for (const type of INTENT_TYPES) sdk.push(say(`好，${INTENTS[type].label}`), result());
    for (const type of INTENT_TYPES) {
      assert.equal((await send({ text: type === 'revise' ? '这句改短' : '', intent: { type } })).status, 202);
      await r.runner.sessions.idle();
    }
    assert.equal(sdk.calls.length, INTENT_TYPES.length);
    for (const [i, type] of INTENT_TYPES.entries()) assert.ok(sdk.calls[i].prompt.includes(howto(type).join('\n')), '提示词里有');
    const events = await r.json(`/api/sessions/${sid}/events`);
    assert.deepEqual(events.filter((e: any) => e.kind === 'user').map((e: any) => e.intent), INTENT_TYPES.map((type) => ({ type, label: INTENTS[type].label })));
    assertNoHowto(JSON.stringify(events), 'GET events');
    assertNoHowto(JSON.stringify(await r.json('/api/sessions')), 'GET sessions');
    const stream = await readSse(`${r.url}/api/sessions/${sid}/stream?after=0`, (got) => got.filter((e) => e.kind === 'turn_end').length >= INTENT_TYPES.length);
    assert.equal(stream.filter((e) => e.kind === 'user').length, INTENT_TYPES.length);
    assertNoHowto(JSON.stringify(stream), '事件流');
    assertNoHowto(readFileSync(join(env.ws, '.video-core', 'sessions', `${sid}.jsonl`), 'utf8'), '会话日志');
  });
});
