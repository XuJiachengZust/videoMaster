// HTTP 接口：鉴权、会话、409、停止、SSE、上传、文件防护、Range、飞书会话。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { expectedTranscriptPath } from '../src/transcripts.ts';
import { readJsonl } from '../src/util.ts';
import { FakeSdk, FEISHU_ID, fixture, makeWorkspace, placeFeishuFixture, post, readSse, startRunner, testConfig, TOKEN, vc, vcOk, waitFor, type Started } from './helpers.ts';

const TURN = () => fixture<SDKMessage[]>('sdk-turn.json');

function result(total: number, extra: Record<string, unknown> = {}): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 100,
    duration_api_ms: 50,
    num_turns: 1,
    result: '好',
    stop_reason: 'end_turn',
    total_cost_usd: total,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    uuid: 'r',
    session_id: 's',
    ...extra,
  } as unknown as SDKMessage;
}

function say(text: string): SDKMessage {
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'a-' + text.length,
    session_id: 's',
    message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' },
  } as unknown as SDKMessage;
}

/** 原始 HTTP 请求：路径原样发出（fetch 会把 ../ 规整掉），可分块发送请求体。 */
function raw(
  port: number,
  opts: { method?: string; path: string; headers?: Record<string, string>; chunks?: Buffer[]; between?: () => Promise<void>; abortAfter?: number },
): Promise<{ status: number; headers: Record<string, any>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers: { Authorization: `Bearer ${TOKEN}`, ...opts.headers } },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
      },
    );
    req.on('error', reject);
    void (async () => {
      const chunks = opts.chunks ?? [];
      for (let i = 0; i < chunks.length; i++) {
        req.write(chunks[i]);
        if (opts.abortAfter === i) {
          await new Promise((r) => setTimeout(r, 50));
          req.destroy();
          resolve({ status: 0, headers: {}, body: Buffer.alloc(0) });
          return;
        }
        if (i === 0 && opts.between) await opts.between();
      }
      req.end();
    })();
  });
}

describe('runner HTTP', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let sdk: FakeSdk;
  let r: Started;
  let port: number;

  async function boot(extra = {}, deps = {}) {
    if (r) await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir, extra), { query: sdk.query, ...deps });
    port = Number(new URL(r.url).port);
  }

  beforeEach(async () => {
    env = makeWorkspace();
    sdk = new FakeSdk();
    await boot();
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });

  test('健康检查不要令牌，其余都要；没有或不对返回 401', async () => {
    const health = await r.api('/health', { auth: false });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, version: '0.0.0-test' });
    for (const headers of [{}, { Authorization: 'Bearer wrong' }, { Authorization: `Basic ${TOKEN}` }, { Authorization: `Bearer ${TOKEN}x` }]) {
      const res = await r.api('/api/sessions', { auth: false, headers });
      assert.equal(res.status, 401);
      assert.ok(((await res.json()) as any).error);
    }
    assert.equal((await r.api('/api/nope', { auth: false })).status, 401);
    assert.equal((await r.api('/api/nope')).status, 404);
    assert.equal((await r.api(`/api/files/data/media/x`, { auth: false })).status, 401);
  });

  test('新建会话、发消息：标记、SDK 选项、事件、用量、标题', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    let list = await r.json('/api/sessions');
    assert.deepEqual(list.map((s: any) => [s.id, s.source, s.title, s.running]), [[id, 'web', '新会话', false]]);

    sdk.push(...TURN());
    // mode 是老网页的全局开关，不再看：没绑视频的对话按快速模式
    const res = await r.api(`/api/sessions/${id}/messages`, post({ text: '  帮我出三个选题\n要接地气  ', mode: 'process' }));
    assert.equal(res.status, 202);
    const accepted = (await res.json()) as any;
    assert.equal(accepted.ok, true);
    await r.runner.sessions.idle();

    const call = sdk.calls[0];
    assert.equal(call.prompt, '[网页输入][快速模式]\n\n帮我出三个选题\n要接地气');
    assert.equal(call.options.cwd, env.ws);
    assert.ok(call.options.settingSources?.includes('project'));
    assert.equal(call.options.permissionMode, 'acceptEdits');
    assert.equal(call.options.sessionId, id);
    assert.equal(call.options.resume, undefined);
    assert.deepEqual(call.options.systemPrompt, { type: 'preset', preset: 'claude_code', snapshot: false });
    assert.equal(call.options.forwardSubagentText, true);
    assert.equal(call.options.allowedTools, undefined);
    assert.equal(call.options.disallowedTools, undefined);
    assert.equal(call.options.env?.OPS_NO_OPEN, '1');
    assert.equal(call.options.env?.VC_WORKSPACE, env.ws);

    const events = await r.json(`/api/sessions/${id}/events`);
    assert.deepEqual(events.map((e: any) => e.seq), events.map((_: any, i: number) => i + 1));
    assert.deepEqual(events[0], { kind: 'user', text: '帮我出三个选题\n要接地气', mode: 'fast', source: 'web', attachments: [], refs: [], seq: 1, ts: events[0].ts });
    assert.equal(accepted.userSeq, 1);
    assert.match(events[0].ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);
    assert.deepEqual(events[1], { kind: 'status', text: '正在思考', seq: 2, ts: events[1].ts });
    const end = events.at(-1);
    assert.equal(end.kind, 'turn_end');
    assert.equal(end.costUsd, 0.1234);
    assert.equal(events.find((e: any) => e.seq === end.lastAssistantSeq).kind, 'assistant');
    assert.ok(events.some((e: any) => e.kind === 'decision'));
    assert.ok(events.some((e: any) => e.kind === 'agent' && e.status === 'done'));

    const after = await r.json(`/api/sessions/${id}/events?after=${end.seq - 2}`);
    assert.deepEqual(after.map((e: any) => e.seq), [end.seq - 1, end.seq]);

    // 每轮用量直接写库的 usage 表，不再写 usage.jsonl
    const usage = r.runner.db.all<any>('SELECT * FROM usage');
    assert.equal(usage.length, 1);
    assert.deepEqual([usage[0].kind, usage[0].session_id, usage[0].source, usage[0].cost_usd, usage[0].duration_ms], ['turn', id, 'web', 0.1234, 4200]);
    assert.ok(!existsSync(join(env.ws, '.video-core/usage.jsonl')));
    assert.deepEqual(await r.json('/api/usage'), { totalCostUsd: 0.1234, renderSeconds: 0, renderWallSeconds: 0, turns: 1, renders: 0, thirdParty: false });

    list = await r.json('/api/sessions');
    assert.equal(list[0].title, '帮我出三个选题');
    // 事件落在 .video-core/sessions/<id>.jsonl
    assert.equal(readJsonl(join(env.ws, '.video-core/sessions', `${id}.jsonl`)).length, events.length);
  });

  test('代理只给 claude：设了 VC_CLAUDE_PROXY 才带上（shell 里的代理变量带不进去），数字员工的 Bash 命令先 source 去掉代理变量', async () => {
    const shellEnv = { ...process.env, HTTPS_PROXY: 'http://shell:1', https_proxy: 'http://shell:1', ALL_PROXY: 'http://shell:1', NO_PROXY: 'x' };
    for (const [extraEnv, want] of [[{}, undefined], [{ VC_CLAUDE_PROXY: ' http://claude-proxy:1 ' }, 'http://claude-proxy:1']] as const) {
      await boot({ env: { ...shellEnv, VC_CLAUDE_PROXY: undefined, ...extraEnv } });
      const { id } = await r.json('/api/sessions', { method: 'POST' });
      sdk.push(...TURN());
      await r.api(`/api/sessions/${id}/messages`, post({ text: '你好' }));
      await r.runner.sessions.idle();
      const e = sdk.calls.at(-1)!.options.env!;
      if (!want) {
        assert.deepEqual([e.HTTPS_PROXY, e.https_proxy, e.ALL_PROXY, e.NO_PROXY, e.CLAUDE_ENV_FILE], [undefined, undefined, undefined, undefined, undefined], '没设就没有代理变量');
        continue;
      }
      assert.deepEqual([e.HTTPS_PROXY, e.HTTP_PROXY, e.NO_PROXY], [want, want, 'localhost,127.0.0.1']);
      const out = execFileSync('/bin/sh', ['-c', `. "${e.CLAUDE_ENV_FILE}"; env`], { env: e as NodeJS.ProcessEnv, encoding: 'utf8' });
      assert.deepEqual(out.split('\n').filter((l) => /^(https?_proxy|all_proxy|no_proxy|VC_CLAUDE_PROXY)=/i.test(l)), []);
    }
  });

  test('第二轮用 resume 续接，花费按会话文件里的累计值算差', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('第一轮'), result(0.1));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '一' }));
    await r.runner.sessions.idle();
    // 模拟 Claude Code 写下的会话文件
    const file = expectedTranscriptPath(env.claudeDir, env.ws, id);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      [
        { type: 'user', message: { role: 'user', content: '[网页输入][boss模式]\n\n一' }, cwd: env.ws, timestamp: '2026-10-27T01:00:00Z' },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '第一轮' }], stop_reason: 'end_turn' }, cwd: env.ws },
        { type: 'cost-state', totalCostUSD: 0.1, totalDuration: 100 },
      ]
        .map((x) => JSON.stringify(x) + '\n')
        .join(''),
    );
    sdk.push(say('第二轮'), result(0.25));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '二' }));
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[1].options.resume, id);
    assert.equal(sdk.calls[1].options.sessionId, undefined);
    const ends = (await r.json(`/api/sessions/${id}/events`)).filter((e: any) => e.kind === 'turn_end');
    assert.deepEqual(ends.map((e: any) => e.costUsd), [0.1, 0.15]);
    // 自己的会话文件不会被当作飞书会话列出来
    const list = await r.json('/api/sessions');
    assert.deepEqual(list.map((s: any) => s.source), ['web']);
    // 自己跑过的内容也不会被当作新条目再导入一遍
    assert.equal((await r.json(`/api/sessions/${id}/events`)).filter((e: any) => e.kind === 'user').length, 2);
  });

  test('同一会话在跑时再发返回 409；不同会话可以同时跑；结束后能再发', async () => {
    const a = (await r.json('/api/sessions', { method: 'POST' })).id;
    const b = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('A 开始'), { wait: 'a' }, result(0.01));
    sdk.push(say('B 开始'), { wait: 'b' }, result(0.02));
    assert.equal((await r.api(`/api/sessions/${a}/messages`, post({ text: 'a' }))).status, 202);
    assert.equal((await r.api(`/api/sessions/${b}/messages`, post({ text: 'b' }))).status, 202);
    const again = await r.api(`/api/sessions/${a}/messages`, post({ text: 'a2' }));
    assert.equal(again.status, 409);
    assert.ok(((await again.json()) as any).error);
    const list = await r.json('/api/sessions');
    assert.deepEqual(list.map((s: any) => s.running), [true, true]);
    // runner 自己起的一轮，网页能停
    assert.deepEqual(list.map((s: any) => s.stoppable), [true, true]);
    sdk.release('a');
    sdk.release('b');
    await r.runner.sessions.idle();
    sdk.push(say('再来'), result(0.01));
    assert.equal((await r.api(`/api/sessions/${a}/messages`, post({ text: 'a3' }))).status, 202);
    await r.runner.sessions.idle();
    const users = (await r.json(`/api/sessions/${a}/events`)).filter((e: any) => e.kind === 'user');
    assert.deepEqual(users.map((e: any) => e.text), ['a', 'a3']);
  });

  test('停止当前一轮', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('开始了'), { wait: 'never' }, result(1));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '跑' }));
    await waitFor(() => sdk.calls.length === 1);
    const res = await r.json(`/api/sessions/${id}/stop`, { method: 'POST' });
    assert.deepEqual(res, { ok: true, stopping: true });
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].interrupted, true);
    const events = await r.json(`/api/sessions/${id}/events`);
    const kinds = events.map((e: any) => e.kind);
    assert.deepEqual(kinds.slice(-2), ['system', 'turn_end']);
    assert.equal(events.at(-2).text, '已停止');
    assert.equal(events.at(-1).ok, false);
    assert.ok(!kinds.includes('error'));
    assert.deepEqual(await r.json(`/api/sessions/${id}/stop`, { method: 'POST' }), { ok: true, stopping: false });
  });

  test('SDK 抛错：error 事件和 ok=false 的 turn_end', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('一半'), { throw: 'Claude Code process exited with code 1' });
    await r.api(`/api/sessions/${id}/messages`, post({ text: '跑' }));
    await r.runner.sessions.idle();
    const events = await r.json(`/api/sessions/${id}/events`);
    assert.deepEqual(events.slice(-2).map((e: any) => e.kind), ['error', 'turn_end']);
    assert.match(events.at(-2).text, /exited with code 1/);
    assert.equal(events.at(-1).ok, false);
  });

  test('不再有额度：花费再多也照常开跑（没有 402）；/api/usage 照旧汇总库里的花费和 usage.jsonl 里还没导入的行', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    // 旧 runner 写在 usage.jsonl 里的 turn 行也算
    writeFileSync(join(env.ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: 'x', kind: 'turn', costUsd: 0.3, durationMs: 1 }) + '\n');
    sdk.push(say('好'), result(0.1));
    assert.equal((await r.api(`/api/sessions/${id}/messages`, post({ text: '一' }))).status, 202);
    await r.runner.sessions.idle();
    appendFileSync(join(env.ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: 'x', kind: 'render', durationMs: 31518, seconds: 17 }) + '\n');
    appendFileSync(join(env.ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: 'x', kind: 'turn', costUsd: 0.2, durationMs: 1 }) + '\n');
    assert.deepEqual(await r.json('/api/usage'), { totalCostUsd: 0.6, renderSeconds: 17, renderWallSeconds: 31.518, turns: 3, renders: 1, thirdParty: false });
    sdk.push(say('好'), result(0.2));
    const res = await r.api(`/api/sessions/${id}/messages`, post({ text: '二' }));
    assert.equal(res.status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls.length, 2);
  });

  test('发消息的参数校验', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    assert.equal((await r.api(`/api/sessions/${id}/messages`, post({ text: '' }))).status, 400);
    assert.equal((await r.api(`/api/sessions/${id}/messages`, post({ text: 'x', attachments: ['nope'] }))).status, 400);
    assert.equal((await r.api(`/api/sessions/${id}/messages`, { method: 'POST', body: '{坏' })).status, 400);
    assert.equal((await r.api(`/api/sessions/00000000-0000-4000-8000-000000000000/messages`, post({ text: 'x' }))).status, 404);
    assert.equal((await r.api(`/api/sessions/00000000-0000-4000-8000-000000000000/events`)).status, 404);
    assert.equal(sdk.calls.length, 0);
  });

  test('附件：提示词里加附件行，user 事件存素材信息', async () => {
    const up = await r.api('/api/uploads?name=' + encodeURIComponent('客户资料.pdf') + '&scope=CNT-0001', { method: 'PUT', body: Buffer.from('%PDF-1.4 测试') });
    assert.equal(up.status, 201);
    const item = (await up.json()) as any;
    assert.match(item.path, /^data\/media\/CNT-0001\/uploads\/\d{8}-\d{6}-客户资料\.pdf$/);
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('看到了'), result(0.01));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '看看这个', attachments: [item.id] }));
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, `[网页输入][快速模式]\n附件：${item.path}\n\n看看这个`);
    const [user] = await r.json(`/api/sessions/${id}/events`);
    assert.deepEqual(user.attachments, [{ id: item.id, name: '客户资料.pdf', path: item.path }]);
    assert.equal(user.mode, 'fast');
  });

  test('SSE：补发 after 之后的历史，再推实时事件', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(...TURN());
    let opened!: () => void;
    const open = new Promise<void>((resolve) => (opened = resolve));
    const reading = readSse(`${r.url}/api/sessions/${id}/stream`, (es) => es.some((e) => e.kind === 'turn_end'), { onOpen: () => opened() });
    await open;
    await r.api(`/api/sessions/${id}/messages`, post({ text: '开始' }));
    const live = await reading;
    const stored = await r.json(`/api/sessions/${id}/events`);
    assert.deepEqual(live, stored);

    const replay = await readSse(`${r.url}/api/sessions/${id}/stream?after=3`, (es) => es.length >= stored.length - 3);
    assert.deepEqual(replay.map((e) => e.seq), stored.slice(3).map((e: any) => e.seq));
    const byHeader = await readSse(`${r.url}/api/sessions/${id}/stream`, (es) => es.length >= 2, { headers: { 'Last-Event-ID': String(stored.length - 2) } });
    assert.deepEqual(byHeader.map((e) => e.seq), [stored.length - 1, stored.length]);
  });

  test('上传是流式写盘：请求还没发完，文件已经在写', async () => {
    const first = Buffer.alloc(256 * 1024, 1);
    const rest = Buffer.alloc(300 * 1024, 2);
    const dir = join(env.ws, 'data/media/_inbox/uploads');
    let seenPart = 0;
    const res = await raw(port, {
      method: 'PUT',
      path: '/api/uploads?name=' + encodeURIComponent('口播 原片.mp4'),
      chunks: [first, rest],
      between: async () => {
        // 不给 Content-Length（分块传输），第一块写完后看磁盘
        seenPart = await waitFor(() => {
          const part = existsSync(dir) && readdirSync(dir).find((f) => f.endsWith('.part'));
          const size = part ? readFileSync(join(dir, part)).length : 0;
          return size >= first.length ? size : 0;
        });
      },
    });
    assert.equal(res.status, 201);
    assert.ok(seenPart >= first.length);
    const item = JSON.parse(res.body.toString());
    assert.equal(item.size, first.length + rest.length);
    assert.equal(item.kind, 'video');
    assert.equal(item.scope, '_inbox');
    assert.ok(readFileSync(join(env.ws, item.path)).equals(Buffer.concat([first, rest])));
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.part')), []);
    const materials = await r.json('/api/materials');
    assert.equal(materials[0].id, item.id);
  });

  test('上传的校验：超限、scope 不对、空文件、中途断开、文件名清洗', async () => {
    await boot({}, { maxUploadBytes: 1000 });
    let res = await r.api('/api/uploads?name=a.mp4', { method: 'PUT', body: Buffer.alloc(2000) });
    assert.equal(res.status, 413);
    const chunked = await raw(port, { method: 'PUT', path: '/api/uploads?name=b.mp4', chunks: [Buffer.alloc(600), Buffer.alloc(600)] });
    assert.equal(chunked.status, 413, '没给长度、分块发送，超限也要挡');
    res = await r.api('/api/uploads?name=a.mp4&scope=../../etc', { method: 'PUT', body: Buffer.alloc(10) });
    assert.equal(res.status, 400);
    res = await r.api('/api/uploads?name=a.mp4', { method: 'PUT', body: Buffer.alloc(0) });
    assert.equal(res.status, 400);
    res = await r.api('/api/uploads', { method: 'PUT', body: Buffer.alloc(3) });
    assert.equal(res.status, 400);
    // 声明 500 字节只发 100 就断开
    await raw(port, { method: 'PUT', path: '/api/uploads?name=c.mp4', headers: { 'Content-Length': '500' }, chunks: [Buffer.alloc(100)], abortAfter: 0 });
    const dir = join(env.ws, 'data/media/_inbox/uploads');
    await waitFor(() => !readdirSync(dir).some((f) => f.endsWith('.part')));
    assert.deepEqual(await r.json('/api/materials'), []);

    res = await r.api('/api/uploads?name=' + encodeURIComponent('../../etc/passwd'), { method: 'PUT', body: Buffer.from('x') });
    const a = (await res.json()) as any;
    assert.match(a.path, /^data\/media\/_inbox\/uploads\/\d{8}-\d{6}-passwd$/);
    res = await r.api('/api/uploads?name=' + encodeURIComponent('.env'), { method: 'PUT', body: Buffer.from('x') });
    assert.match(((await res.json()) as any).path, /-env$/);
    // 同一秒同名不覆盖
    res = await r.api('/api/uploads?name=passwd', { method: 'PUT', body: Buffer.from('y') });
    const b = (await res.json()) as any;
    assert.notEqual(b.path, a.path);
    assert.equal(readFileSync(join(env.ws, a.path), 'utf8'), 'x');
  });

  test('文件：放行目录、Range、HEAD；挡住 ../、绝对路径、符号链接逃逸和其他目录', async () => {
    const bytes = Buffer.from('0123456789abcdef');
    mkdirSync(join(env.ws, 'data/media/CNT-0001/final'), { recursive: true });
    writeFileSync(join(env.ws, 'data/media/CNT-0001/final/成片-v001.mp4'), bytes);
    mkdirSync(join(env.ws, 'reports/operations'), { recursive: true });
    writeFileSync(join(env.ws, 'reports/operations/index.html'), '<script>1</script>');
    mkdirSync(join(env.ws, 'operations'), { recursive: true });
    writeFileSync(join(env.ws, '.video-core/secret.json'), '{}');
    const outside = join(dirname(env.ws), 'outside.txt');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(env.ws, 'data/media/escape.txt'));
    symlinkSync(join(env.ws, '.video-core/secret.json'), join(env.ws, 'data/media/inner.json'));
    symlinkSync(dirname(env.ws), join(env.ws, 'operations/up'));
    symlinkSync(join(env.ws, 'data/media/CNT-0001/final/成片-v001.mp4'), join(env.ws, 'operations/ok.mp4'));

    const file = '/api/files/' + encodeURIComponent('data/media/CNT-0001/final/成片-v001.mp4').replace(/%2F/g, '/');
    let res = await r.api(file);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes));

    res = await r.api(file, { headers: { Range: 'bytes=2-5' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 2-5/16');
    assert.equal(await res.text(), '2345');
    res = await r.api(file, { headers: { Range: 'bytes=-3' } });
    assert.equal(await res.text(), 'def');
    res = await r.api(file, { headers: { Range: 'bytes=10-' } });
    assert.deepEqual([res.status, await res.text()], [206, 'abcdef']);
    res = await r.api(file, { headers: { Range: 'bytes=10-999' } });
    assert.equal(res.headers.get('content-range'), 'bytes 10-15/16');
    await res.arrayBuffer();
    res = await r.api(file, { headers: { Range: 'bytes=99-' } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */16');
    res = await r.api(file, { method: 'HEAD' });
    assert.deepEqual([res.status, res.headers.get('content-length')], [200, '16']);

    res = await r.api('/api/files/reports/operations/index.html');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/);
    await res.text();
    res = await r.api('/api/files/operations/ok.mp4');
    assert.equal(res.status, 200, '放行目录之间的链接可以');
    await res.arrayBuffer();

    const blocked = [
      '/api/files/data/media/../../.video-core/secret.json',
      '/api/files/data/media/%2e%2e/%2e%2e/.video-core/secret.json',
      '/api/files/data%2Fmedia%2F..%2F..%2F.video-core%2Fsecret.json',
      '/api/files//etc/passwd',
      '/api/files/%2Fetc%2Fpasswd',
      '/api/files/.video-core/secret.json',
      '/api/files/scripts/ops.py',
      '/api/files/data/media/escape.txt',
      '/api/files/data/media/inner.json',
      '/api/files/operations/up/outside.txt',
      '/api/files/data/media/./CNT-0001/final/x',
    ];
    for (const path of blocked) {
      const res = await raw(port, { path });
      assert.equal(res.status, 403, path);
      assert.ok(!res.body.toString().includes('secret'), path);
    }
    assert.equal((await raw(port, { path: '/api/files/data/media/missing.mp4' })).status, 404);
    assert.equal((await raw(port, { path: '/api/files/data/media/CNT-0001' })).status, 404);
    assert.equal((await raw(port, { path: '/api/files/data/media/a%00b' })).status, 400);
  });

  test('内容、决策、IP、账号列表读客户库', async () => {
    const ip = vcOk(env.ws, 'ip', 'add', '--name', '王总');
    const acc = vcOk(env.ws, 'account', 'add', '--ip', ip.id, '--platform', 'douyin', '--handle', '王总说获客', '--url', 'https://www.douyin.com/user/x');
    const c1 = vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客', '--account', acc.id);
    vcOk(env.ws, 'content', 'add', '--title', '还没定账号的一条');
    vcOk(env.ws, 'content', 'set', c1.id, '--stage', '脚本', '--status', '待确认', '--next', '确认脚本');
    const d1 = vcOk(env.ws, 'decide', 'open', '--kind', '脚本', '--content', c1.id, '--title', '确认口播稿', '--question', '可以吗？', '--option', 'ok=确认', '--allow-text');
    const d2 = vcOk(env.ws, 'decide', 'open', '--kind', '其他', '--title', '账号头像', '--question', '用哪张？', '--allow-text');
    vcOk(env.ws, 'decide', 'cancel', d2.id, '--reason', '不用选了');

    const contents = await r.json('/api/contents');
    assert.deepEqual(
      contents.map((c: any) => [c.id, c.title, c.stage, c.status, c.next, c.ip, c.account, c.platform]),
      [
        ['CNT-0001', '三分钟讲清获客', '脚本', '待确认', '确认脚本', 'IP-0001', 'ACC-0001', 'douyin'],
        ['CNT-0002', '还没定账号的一条', '选题', '进行中', null, null, null, null],
      ],
    );
    for (const key of ['createdAt', 'updatedAt']) assert.match(contents[0][key], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);

    const decisions = await r.json('/api/decisions');
    assert.deepEqual(
      decisions.map((d: any) => [d.id, d.kind, d.title, d.status, d.content, d.page, d.decidedAt === null]),
      [
        ['DEC-0001', '脚本', '确认口播稿', '待决定', 'CNT-0001', 'operations/contents/CNT-0001/decisions/DEC-0001.md', true],
        ['DEC-0002', '其他', '账号头像', '作废', null, 'operations/decisions/DEC-0002.md', false],
      ],
    );
    assert.equal(d1.id, 'DEC-0001');
    assert.deepEqual((await r.json(`/api/decisions?content=${c1.id}`)).map((d: any) => d.id), ['DEC-0001']);
    assert.deepEqual((await r.json(`/api/decisions?status=${encodeURIComponent('作废')}`)).map((d: any) => d.id), ['DEC-0002']);
    assert.equal((await r.api(`/api/decisions?status=${encodeURIComponent('随便')}`)).status, 400);
    // 决策页能经文件接口取到
    const page = await r.api(`/api/files/${encodeURI(decisions[0].page)}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /^# DEC-0001 确认口播稿/);

    assert.deepEqual(
      (await r.json('/api/ips')).map((i: any) => [i.id, i.name, i.doc]),
      [['IP-0001', '王总', 'operations/ips/IP-0001.md']],
    );
    const accounts = await r.json('/api/accounts');
    assert.deepEqual(
      accounts.map((a: any) => [a.id, a.ip, a.platform, a.handle, a.url]),
      [['ACC-0001', 'IP-0001', 'douyin', '王总说获客', 'https://www.douyin.com/user/x']],
    );
    assert.deepEqual(await r.json('/api/accounts?ip=IP-0009'), []);
  });

  test('网页点决策卡：先替 agent 记录，再转给 agent，标记后加一行 [决策已记录]', async () => {
    const c = vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客');
    writeFileSync(join(env.ws, c.dir, '脚本.md'), '大家好\n');
    const d = vcOk(env.ws, 'decide', 'open', '--kind', '脚本', '--content', c.id, '--title', '确认口播稿', '--question', '这版可以吗？', '--snapshot', `${c.dir}/脚本.md`, '--option', 'confirm=确认脚本:就按这版录', '--allow-text');
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('好的，开始准备录制指引'), result(0.01));
    const res = await r.api(`/api/sessions/${id}/messages`, post({ text: '确认脚本', attachments: [], decision: { id: d.id, optionId: 'confirm' } }));
    assert.equal(res.status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, `[网页输入][快速模式]\n[决策已记录 ${d.id}]\n\n确认脚本`);
    const row = r.runner.db.get<any>('SELECT * FROM decision WHERE id = ?', d.id);
    assert.deepEqual(
      [row.status, row.source, row.actor, row.option_id, row.words, row.session_id, row.confirmed],
      ['已决定', '网页', '客户', 'confirm', '确认脚本', id, 1],
    );
    assert.equal(r.runner.db.get<any>('SELECT status FROM content WHERE id = ?', c.id).status, '已确认');
    const page = readFileSync(join(env.ws, d.page), 'utf8');
    assert.match(page, /\| 状态 \| 已决定 \|/);
    assert.match(page, /\| 来源 \| 网页 \|\n\| 谁 \| 客户 \|\n\| 选了 \| `confirm` 确认脚本 \|/);
    assert.match(page, /客户原话：\n\n> 确认脚本\n$/);
    let events = await r.json(`/api/sessions/${id}/events`);
    assert.deepEqual([events[0].kind, events[0].text], ['user', '确认脚本']);
    assert.ok(!events.some((e: any) => e.kind === 'system'));

    // 再点一次（已决定）、点不存在的：不记录，照常转发，system 事件说明
    sdk.push(say('收到'), result(0.01));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '要改', decision: { id: d.id } }));
    await r.runner.sessions.idle();
    sdk.push(say('收到'), result(0.01));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '选 A', decision: { id: 'DEC-0099', optionId: 'a' } }));
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[1].prompt, '[网页输入][快速模式]\n\n要改');
    assert.equal(sdk.calls[2].prompt, '[网页输入][快速模式]\n\n选 A');
    events = await r.json(`/api/sessions/${id}/events`);
    assert.deepEqual(
      events.filter((e: any) => e.kind === 'system').map((e: any) => e.text),
      [`这次点选没有记录到 ${d.id}：${d.id} 已经是“已决定”`, '这次点选没有记录到 DEC-0099：没有 DEC-0099 这个决策'],
    );
    assert.equal(r.runner.db.get<any>('SELECT words FROM decision WHERE id = ?', d.id).words, '确认脚本', '已决定的不会被改');
    assert.equal(readFileSync(join(env.ws, d.page), 'utf8'), page, '决策页写完结果后不再改');
  });

  test('点决策卡：只发卡片不写字也行（原话取选项文字）；卡片输入框的文字不带选项、不算确认；在跑时 409 不记录', async () => {
    const c = vcOk(env.ws, 'content', 'add', '--title', '选题待定');
    const pick = vcOk(env.ws, 'decide', 'open', '--kind', '选题', '--content', c.id, '--title', '选题方向', '--question', '讲哪个？', '--option', 'a=讲获客', '--option', 'b=讲交付');
    const film = vcOk(env.ws, 'decide', 'open', '--kind', '成片', '--content', c.id, '--title', '确认成片', '--question', '可以发吗？', '--option', 'confirm=确认成片', '--allow-text');
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('好'), result(0.01));
    assert.equal((await r.api(`/api/sessions/${id}/messages`, post({ text: '', decision: { id: pick.id, optionId: 'a' } }))).status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].prompt, `[网页输入][快速模式]\n[决策已记录 ${pick.id}]\n\n`);
    const row = r.runner.db.get<any>('SELECT * FROM decision WHERE id = ?', pick.id);
    assert.deepEqual([row.status, row.option_id, row.words, row.confirmed], ['已决定', 'a', '讲获客', 0]);

    // 正在跑：409，决策保持待决定
    sdk.push(say('跑着'), { wait: 'x' }, result(0.01));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '先跑着' }));
    await waitFor(() => sdk.calls.length === 2);
    const busy = await r.api(`/api/sessions/${id}/messages`, post({ text: '确认成片', decision: { id: film.id, optionId: 'confirm' } }));
    assert.equal(busy.status, 409);
    assert.equal(r.runner.db.get<any>('SELECT status FROM decision WHERE id = ?', film.id).status, '待决定');
    sdk.release('x');
    await r.runner.sessions.idle();

    // 卡片输入框发的文字（没有 optionId）：不带选项记录，原话照记，不算确认，内容状态不动
    sdk.push(say('好，我改'), result(0.01));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '可以发，标题再短一点', decision: { id: film.id } }));
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[2].prompt, `[网页输入][快速模式]\n[决策已记录 ${film.id}]\n\n可以发，标题再短一点`);
    const filmRow = r.runner.db.get<any>('SELECT * FROM decision WHERE id = ?', film.id);
    assert.deepEqual([filmRow.status, filmRow.option_id, filmRow.words, filmRow.confirmed], ['已决定', null, '可以发，标题再短一点', 0]);
    assert.equal(r.runner.db.get<any>('SELECT status FROM content WHERE id = ?', c.id).status, '待确认');

    for (const bad of [{ decision: 'DEC-0001' }, { decision: { optionId: 'a' } }, { decision: { id: 'DEC-0001', optionId: 3 } }]) {
      assert.equal((await r.api(`/api/sessions/${id}/messages`, post({ text: 'x', ...bad }))).status, 400);
    }
    assert.equal((await r.api(`/api/sessions/${id}/messages`, post({ text: '' }))).status, 400, '没字、没附件、没决策才算空');
  });

  test('agent 回复里 decision 代码块的 decision_id 成为 decision 事件的 decisionId', async () => {
    const d = vcOk(env.ws, 'decide', 'open', '--kind', '其他', '--title', '挑封面', '--question', '用哪张？', '--option', 'a=第一张', '--option', 'b=第二张');
    const block = vc(env.ws, ['decide', 'list']).stdout; // 列表里不带代码块；代码块在 open 的输出里
    assert.ok(!block.includes('```'));
    const opened = vc(env.ws, ['decide', 'open', '--kind', '其他', '--title', '挑标题', '--question', '哪个好？', '--option', 'a=甲', '--allow-text']).stdout;
    const code = opened.slice(0, opened.lastIndexOf('```') + 3);
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say(`两件事要你定。\n\n${code}\n\n\`\`\`decision\n{"title":"老格式","question":"没编号的卡","options":["好"]}\n\`\`\``), result(0.01));
    await r.api(`/api/sessions/${id}/messages`, post({ text: '继续' }));
    await r.runner.sessions.idle();
    const cards = (await r.json(`/api/sessions/${id}/events`)).filter((e: any) => e.kind === 'decision');
    assert.deepEqual(
      cards.map((e: any) => [e.decisionId, e.title, e.allowText]),
      [
        ['DEC-0002', '挑标题', true],
        [undefined, '老格式', true],
      ],
    );
    assert.deepEqual(cards[0].options, [{ id: 'a', label: '甲', detail: '' }]);
    assert.equal(d.id, 'DEC-0001');
  });

  test('飞书会话：列出、读历史、网页接着发（resume）、之后 bridge 的新轮次补进来', async () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    const { id: webId } = await r.json('/api/sessions', { method: 'POST' });
    const list = await r.json('/api/sessions');
    const feishu = list.find((s: any) => s.id === FEISHU_ID);
    assert.deepEqual([feishu.source, feishu.title, feishu.running], ['feishu', '写口播稿', false]);
    assert.equal(list.find((s: any) => s.id === webId).source, 'web');

    const history = await r.json(`/api/sessions/${FEISHU_ID}/events`);
    assert.equal(history.length, 17);
    assert.equal(history[0].source, 'feishu');
    assert.deepEqual((await r.json(`/api/sessions/${FEISHU_ID}/events?after=15`)).map((e: any) => e.seq), [16, 17]);

    sdk.push(say('网页这边接着来'), result(0.9));
    assert.equal((await r.api(`/api/sessions/${FEISHU_ID}/messages`, post({ text: '再改改开头' }))).status, 202);
    await r.runner.sessions.idle();
    assert.equal(sdk.calls[0].options.resume, FEISHU_ID);
    assert.equal(sdk.calls[0].options.sessionId, undefined);
    let events = await r.json(`/api/sessions/${FEISHU_ID}/events`);
    assert.deepEqual(events.slice(0, 17), history);
    const turn = events.slice(17);
    assert.deepEqual(turn.map((e: any) => e.kind), ['user', 'status', 'assistant', 'turn_end']);
    assert.deepEqual([turn[0].source, turn[0].seq], ['web', 18]);
    assert.equal(turn[3].costUsd, 0.2, '0.9 减去会话文件里记下的 0.7');

    // 模拟 Claude Code 把网页这一轮写进会话文件，再模拟飞书那边接着说了一轮
    const lines = [
      { type: 'user', message: { role: 'user', content: '[网页输入][boss模式]\n\n再改改开头' }, timestamp: '2026-10-27T03:00:00Z', cwd: env.ws },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '网页这边接着来' }], stop_reason: 'end_turn' }, timestamp: '2026-10-27T03:00:01Z' },
    ];
    appendFileSync(file, lines.map((x) => JSON.stringify(x) + '\n').join(''));
    // 网页那一轮由 runner 记过；这里模拟“runner 结束时会话文件还没写完”的情况，要靠游标跳过
    await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    events = await r.json(`/api/sessions/${FEISHU_ID}/events`);
    const bridge = [
      { type: 'user', message: { role: 'user', content: '飞书：标题再短点' }, timestamp: '2026-10-27T04:00:00Z', cwd: env.ws },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '改好了' }], stop_reason: 'end_turn' }, timestamp: '2026-10-27T04:00:05Z' },
    ];
    appendFileSync(file, bridge.map((x) => JSON.stringify(x) + '\n').join(''));
    events = await r.json(`/api/sessions/${FEISHU_ID}/events`);
    const added = events.filter((e: any) => e.seq > 21);
    const users = events.filter((e: any) => e.kind === 'user').map((e: any) => [e.text, e.source]);
    assert.deepEqual(users.at(-1), ['飞书：标题再短点', 'feishu']);
    assert.ok(added.some((e: any) => e.kind === 'assistant' && e.text === '改好了'));
    assert.deepEqual(events.map((e: any) => e.seq), events.map((_: any, i: number) => i + 1));
    const listed = (await r.json('/api/sessions')).filter((s: any) => s.id === FEISHU_ID);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].source, 'feishu');
  });

  test('飞书那边正在跑（最后一句没收尾、最近还在写）：列表 running=true、stoppable=false，网页发消息 409', async () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    appendFileSync(file, JSON.stringify({ type: 'user', message: { role: 'user', content: '飞书：再来一版' }, timestamp: '2026-10-27T06:00:00Z', cwd: env.ws }) + '\n');
    let [s] = await r.json('/api/sessions');
    assert.deepEqual([s.id, s.running, s.stoppable], [FEISHU_ID, true, false]);
    const res = await r.api(`/api/sessions/${FEISHU_ID}/messages`, post({ text: '网页插一句' }));
    assert.equal(res.status, 409);
    assert.equal(sdk.calls.length, 0);
    // 没收尾的是网页发的那句（比如被停止的一轮），不算飞书在跑
    appendFileSync(
      file,
      [
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '好' }], stop_reason: 'end_turn' } },
        { type: 'user', message: { role: 'user', content: '[网页输入][boss模式]\n\n停掉的一轮' }, timestamp: '2026-10-27T06:01:00Z', cwd: env.ws },
      ]
        .map((x) => JSON.stringify(x) + '\n')
        .join(''),
    );
    [s] = await r.json('/api/sessions');
    assert.equal(s.running, false);
    sdk.push(say('好的'), result(0.8));
    assert.equal((await r.api(`/api/sessions/${FEISHU_ID}/messages`, post({ text: '网页插一句' }))).status, 202);
    await r.runner.sessions.idle();
  });

  test('没接管的飞书会话：SSE 轮询会话文件，推送 bridge 的新动静', async () => {
    const file = placeFeishuFixture(env.ws, env.claudeDir);
    let opened!: () => void;
    const open = new Promise<void>((resolve) => (opened = resolve));
    const reading = readSse(`${r.url}/api/sessions/${FEISHU_ID}/stream`, (es) => es.some((e) => e.kind === 'turn_end'), { onOpen: () => opened() });
    await open;
    await new Promise((res) => setTimeout(res, 120));
    appendFileSync(
      file,
      [
        { type: 'user', message: { role: 'user', content: '飞书新消息' }, timestamp: '2026-10-27T05:00:00Z', cwd: env.ws },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '收到' }], stop_reason: 'end_turn' } },
      ]
        .map((x) => JSON.stringify(x) + '\n')
        .join(''),
    );
    const live = await reading;
    assert.deepEqual(live.map((e) => [e.seq, e.kind]), [
      [18, 'user'],
      [19, 'assistant'],
      [20, 'turn_end'],
    ]);
  });

  test('上次没跑完就退出：重启后补 error 和 turn_end', async () => {
    const { id } = await r.json('/api/sessions', { method: 'POST' });
    sdk.push(say('跑着'), { wait: 'forever' });
    await r.api(`/api/sessions/${id}/messages`, post({ text: '跑' }));
    await waitFor(() => sdk.calls.length === 1);
    // 不经正常收尾直接换一个 runner（模拟进程被杀）：先看库里记着这一轮在跑
    assert.equal(r.runner.db.get<any>('SELECT active_turn FROM session WHERE id = ?', id).active_turn, 1);
    assert.ok(!existsSync(join(env.ws, '.video-core/sessions/index.json')), '会话索引在库里，不再写 index.json');
    const r2 = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query });
    const events = await r2.json(`/api/sessions/${id}/events`);
    assert.deepEqual(events.slice(-2).map((e: any) => [e.kind, e.text ?? e.ok]), [
      ['error', '上次运行意外中断'],
      ['turn_end', false],
    ]);
    await r2.close();
  });
});
