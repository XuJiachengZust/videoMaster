// 视频工作台（专家模式）：runner 起和关 Studio（假的 vc-studio，test/fixtures/kit）、/api/studio/*、Studio 桥接 /api/studio-bridge/*
// （X-VC-Bridge 一次性令牌、跨域只放行开着的 Studio）、最多开 2 个、runner 退出全关；带 frame 引用的一轮出改前改后帧发 compare 事件、
// 让 Studio 跳回这一帧，专家模式的视频每轮存一版；这些失败不影响对话。切模式（POST /api/contents/:cnt/mode）：切到专家后台展开工程、
// 有工程不能退回快速（接口 409、vc content set 一样拦）。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { QueryFn } from '../src/sessions.ts';
import { readJsonl } from '../src/util.ts';
import { FakeSdk, FIXTURES, makeWorkspace, post, startRunner, testConfig, vc, vcOk, waitFor, type Started } from './helpers.ts';

const KIT = join(FIXTURES, 'kit');

type Call = { bin: string; argv: string[]; cwd: string; workspace: string | null; bridge: { url: string | null; token: string | null; project: string | null }; pid: number };

function say(text: string): SDKMessage {
  return { type: 'assistant', parent_tool_use_id: null, uuid: 'a', session_id: 's', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } } as unknown as SDKMessage;
}
function result(): SDKMessage {
  return { type: 'result', subtype: 'success', is_error: false, duration_ms: 10, total_cost_usd: 0.01, permission_denials: [], session_id: 's' } as unknown as SDKMessage;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('视频工作台', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let ws: string;
  let log: string;
  let sdk: FakeSdk;
  let r: Started;
  let extraEnv: Record<string, string>;
  let query: QueryFn | null;

  const start = async () => {
    const bin = join(ws, '..', 'bin');
    mkdirSync(bin, { recursive: true });
    for (const name of ['vc-render', 'vc-studio']) if (!existsSync(join(bin, name))) symlinkSync(join(KIT, name), join(bin, name));
    r = await startRunner(testConfig(ws, env.claudeDir, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VC_FAKE_KIT_LOG: log, ...extraEnv } }), {
      query: query ?? sdk.query,
      scanMs: 0,
    });
  };
  const project = (cnt: string) => {
    mkdirSync(join(ws, 'data/media', cnt, 'studio'), { recursive: true });
    writeFileSync(join(ws, 'data/media', cnt, 'studio/project.json'), JSON.stringify({ kit: '0.1.0', from: 'props', composition: 'Main' }));
    writeFileSync(join(ws, 'data/media', cnt, 'studio/theme.json'), JSON.stringify({ name: '主题', base: 'clean', overrides: {} }));
    vcOk(ws, 'content', 'set', cnt, '--mode', 'expert');
  };
  const calls = () => (existsSync(log) ? readJsonl<Call>(log) : []).filter((c) => c.bin === 'vc-studio');
  const opens = () => calls().filter((c) => c.argv[0] === 'open');

  beforeEach(() => {
    env = makeWorkspace();
    ws = env.ws;
    log = join(ws, '..', 'kit-calls.jsonl');
    sdk = new FakeSdk();
    extraEnv = {};
    query = null;
    for (const t of ['一', '二', '三']) vcOk(ws, 'content', 'add', '--title', `第${t}条`);
  });
  afterEach(async () => {
    await r?.close();
    env.cleanup();
  });

  test('open：起 Studio（cwd 是工作区，带桥接地址、一次性令牌、工程目录），复用；status、close；没有工程 400', async () => {
    await start();
    let res = await r.api('/api/studio/CNT-0001/open', { method: 'POST' });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as any).error, /CNT-0001 还没有专家工程/);
    assert.equal((await r.api('/api/studio/CNT-0404/open', { method: 'POST' })).status, 404);
    assert.equal((await r.api('/api/studio/xx/open', { method: 'POST' })).status, 404);

    project('CNT-0001');
    const opened = await r.json('/api/studio/CNT-0001/open', { method: 'POST' });
    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(opened.url, `http://127.0.0.1:${opened.port}`);
    assert.equal(await (await fetch(opened.url)).text(), 'studio CNT-0001', 'Studio 真在听这个端口');
    const [call] = opens();
    assert.deepEqual(call.argv, ['open', 'CNT-0001', '--port', String(opened.port)]);
    assert.equal(call.cwd, ws);
    assert.equal(call.workspace, ws);
    assert.equal(call.bridge.url, r.url);
    assert.match(call.bridge.token!, /^[0-9a-f]{48}$/);
    assert.equal(call.bridge.project, join(ws, 'data/media/CNT-0001/studio'));
    // 再开：复用
    assert.deepEqual(await r.json('/api/studio/CNT-0001/open', { method: 'POST' }), opened);
    assert.equal(opens().length, 1);
    assert.deepEqual(await r.json('/api/studio/CNT-0001'), { running: true, url: opened.url, port: opened.port });
    assert.deepEqual(await r.json('/api/studio/CNT-0002'), { running: false });

    assert.deepEqual(await r.json('/api/studio/CNT-0001/close', { method: 'POST' }), { ok: true, closed: true });
    assert.equal(alive(call.pid), false, '进程关了');
    assert.deepEqual(await r.json('/api/studio/CNT-0001'), { running: false });
    assert.deepEqual(await r.json('/api/studio/CNT-0001/close', { method: 'POST' }), { ok: true, closed: false });
    assert.equal((await r.api('/api/studio/CNT-0001', { auth: false })).status, 401);
    assert.equal((await r.api('/api/studio/CNT-0001/open')).status, 405);
  });

  test('起不来：第一行不是 {url, port}、进程退出都是 400，原因带 stderr 的最后一行', async () => {
    extraEnv = { VC_FAKE_STUDIO_FAIL: '1' };
    await start();
    project('CNT-0001');
    const res = await r.api('/api/studio/CNT-0001/open', { method: 'POST' });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as any).error, /视频工作台没起来：vc-studio 退出了（退出码 1）（Studio 打包失败：src\/scenes\/Hook\.tsx 第 3 行语法错误）/);
    assert.deepEqual(await r.json('/api/studio/CNT-0001'), { running: false });
  });

  test('最多同时开 2 个，多了先关最早起的；runner 关的时候全关', async () => {
    await start();
    for (const cnt of ['CNT-0001', 'CNT-0002', 'CNT-0003']) project(cnt);
    await r.json('/api/studio/CNT-0001/open', { method: 'POST' });
    await r.json('/api/studio/CNT-0002/open', { method: 'POST' });
    await r.json('/api/studio/CNT-0003/open', { method: 'POST' });
    const [first, second, third] = opens();
    await waitFor(() => !alive(first.pid));
    assert.deepEqual(r.runner.studios.running(), ['CNT-0002', 'CNT-0003']);
    assert.equal((await r.json('/api/studio/CNT-0001')).running, false);
    assert.ok(alive(second.pid) && alive(third.pid));
    await r.close();
    assert.ok(!alive(second.pid) && !alive(third.pid), 'runner 关了 Studio 也关了');
    // afterEach 再关一次也没事
  });

  test('桥接：X-VC-Bridge 令牌（不用 Bearer）报选中的元件（截图存进 studio/.selection/）、取 seek 命令、回报结果；跨域只放行开着的 Studio', async () => {
    await start();
    project('CNT-0001');
    const { url: studioUrl } = await r.json('/api/studio/CNT-0001/open', { method: 'POST' });
    const token = opens()[0].bridge.token!;
    const bridge = (path: string, init: RequestInit = {}, tok: string | null = token) =>
      fetch(`${r.url}/api/studio-bridge/${path}`, { ...init, headers: { ...(tok ? { 'X-VC-Bridge': tok } : {}), Origin: studioUrl, ...(init.headers as Record<string, string>) } });

    // 预检：Studio 的来源放行，别的来源不给 CORS 头
    let res = await fetch(`${r.url}/api/studio-bridge/selection`, { method: 'OPTIONS', headers: { Origin: studioUrl, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-vc-bridge,content-type' } });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), studioUrl);
    assert.match(res.headers.get('access-control-allow-headers')!, /X-VC-Bridge/);
    res = await fetch(`${r.url}/api/studio-bridge/selection`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:1', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(res.headers.get('access-control-allow-origin'), null);

    // 令牌不对、只给 Bearer 都不行
    assert.equal((await bridge('commands', {}, 'x'.repeat(48))).status, 401);
    assert.equal((await bridge('commands', {}, null)).status, 401);
    assert.equal((await r.api('/api/studio-bridge/commands')).status, 401);

    const png = 'data:image/png;base64,' + Buffer.from('fake png').toString('base64');
    res = await bridge('selection', post({ frame: 361, composition: 'Main', element: 'CardTitle', label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', image: png }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), studioUrl);
    const sel = ((await res.json()) as any).selection;
    assert.deepEqual({ ...sel, at: undefined, image: undefined }, { seq: 1, frame: 361, composition: 'Main', element: 'CardTitle', label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', at: undefined, image: undefined });
    assert.match(sel.image, /^data\/media\/CNT-0001\/studio\/\.selection\/\d{8}-\d{6}-1\.png$/);
    assert.equal(readFileSync(join(ws, sel.image), 'utf8'), 'fake png');
    const status = await r.json('/api/studio/CNT-0001');
    assert.deepEqual(status.selection, sel);
    // 网页把它加成引用：截图能读
    assert.equal((await r.api(`/api/files/${sel.image}`)).status, 200);
    assert.equal((await bridge('selection', post({ frame: -1 }))).status, 400);
    // 底座 studio/bridge.ts 的写法：{project, selection}，多报的序列信息和选中框也留下；selection 为 null 是取消选中
    res = await bridge(
      'selection',
      post({
        project: join(ws, 'data/media/CNT-0001/studio'),
        selection: { frame: 30, composition: 'Main', element: '<Card>', name: '字卡', label: '<Card> 字卡', source: 'src/scenes/Main.tsx:12', sequenceId: 'seq-1', from: 20, durationInFrames: 60, box: { x: 1, y: 2, width: 300, height: 400 } },
      }),
    );
    const sel2 = ((await res.json()) as any).selection;
    assert.deepEqual({ ...sel2, at: undefined }, { seq: 2, frame: 30, composition: 'Main', element: '<Card>', label: '<Card> 字卡', source: 'src/scenes/Main.tsx:12', name: '字卡', sequenceId: 'seq-1', from: 20, durationInFrames: 60, box: { x: 1, y: 2, width: 300, height: 400 }, at: undefined });
    assert.deepEqual((await r.json('/api/studio/CNT-0001')).selection, sel2);
    assert.deepEqual(await (await bridge('selection', post({ project: 'x', selection: null }))).json(), { ok: true, selection: null });
    assert.ok(!('selection' in (await r.json('/api/studio/CNT-0001'))), '取消选中');

    // seek：网页发、桥接取（取走就没了；没取走的 seek 只留最新的）
    assert.deepEqual(await (await bridge('commands')).json(), []);
    await r.json('/api/studio/CNT-0001/seek', post({ frame: 10 }));
    await r.json('/api/studio/CNT-0001/seek', post({ frame: 120, composition: 'Main' }));
    assert.deepEqual(await (await bridge('commands')).json(), [{ id: 2, type: 'seek', frame: 120, composition: 'Main' }]);
    assert.deepEqual(await (await bridge('commands')).json(), []);
    // 长轮询：等到新命令就回
    const waiting = bridge('commands?wait=5000').then((x) => x.json());
    await new Promise((res2) => setTimeout(res2, 50));
    await r.json('/api/studio/CNT-0001/seek', post({ frame: 7 }));
    assert.deepEqual(await waiting, [{ id: 3, type: 'seek', frame: 7 }]);
    res = await bridge('result', post({ id: 3, ok: true }));
    assert.deepEqual(await res.json(), { ok: true });
    assert.deepEqual(r.runner.studios.results('CNT-0001'), [{ id: 3, ok: true }]);

    assert.equal((await r.api('/api/studio/CNT-0001/seek', post({ frame: 'x' }))).status, 400);
    assert.equal((await r.api('/api/studio/CNT-0002/seek', post({ frame: 1 }))).status, 409, '没开的不能 seek');
    // 关了以后令牌作废
    await r.json('/api/studio/CNT-0001/close', { method: 'POST' });
    assert.equal((await bridge('commands')).status, 401);
  });

  test('versions：vc-studio versions；还没有工程是空列表', async () => {
    await start();
    assert.deepEqual(await r.json('/api/studio/CNT-0001/versions'), []);
    project('CNT-0001');
    assert.deepEqual(await r.json('/api/studio/CNT-0001/versions'), [
      { version: '001', at: '2026-11-03T10:00:00+08:00', files: 4 },
      { version: '002', at: '2026-11-03T10:05:00+08:00', files: 5 },
    ]);
  });

  test('带 frame 引用的一轮：发给数字员工之前出改前的帧，结束后出改后的帧、发 compare 事件、让 Studio 跳回这一帧；专家模式每轮存一版', async () => {
    project('CNT-0001');
    const theme = join(ws, 'data/media/CNT-0001/studio/theme.json');
    let beforeAtQuery: string[] = [];
    // 数字员工“改了主题”：开跑时改前的帧已经出好了
    query = (params) => {
      beforeAtQuery = calls().filter((c) => c.argv[0] === 'still').map((c) => c.argv.at(-1)!);
      writeFileSync(theme, JSON.stringify({ name: '主题', base: 'clean', overrides: { fonts: { title: 'wenkai' } } }));
      return sdk.query(params);
    };
    await start();
    await r.json('/api/studio/CNT-0001/open', { method: 'POST' });
    const token = opens()[0].bridge.token!;
    mkdirSync(join(ws, 'data/media/CNT-0001/studio/.selection'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/studio/.selection/a.png'), 'png');
    const sid = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('改好了'), result());
    const frame = { type: 'frame', id: 'CNT-0001', frame: 361, label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', composition: 'Main', path: 'data/media/CNT-0001/studio/.selection/a.png' };
    const res = await r.api(`/api/sessions/${sid}/messages`, post({ text: '这行字换成文楷', refs: [frame, frame], contentId: 'CNT-0001' }));
    assert.equal(res.status, 202);
    await r.runner.sessions.idle();

    assert.equal(
      sdk.calls[0].prompt,
      [
        '[网页输入][专家模式]',
        '[当前视频 CNT-0001]',
        '引用：画面 CNT-0001 第 361 帧 · <CardTitle> 字卡标题 · src/scenes/Hook.tsx:42 · 截图 data/media/CNT-0001/studio/.selection/a.png',
        '引用：画面 CNT-0001 第 361 帧 · <CardTitle> 字卡标题 · src/scenes/Hook.tsx:42 · 截图 data/media/CNT-0001/studio/.selection/a.png',
        '',
        '这行字换成文楷',
      ].join('\n'),
    );
    const stills = calls().filter((c) => c.argv[0] === 'still');
    assert.equal(stills.length, 2, '同一帧只出一次改前、一次改后');
    assert.deepEqual(stills[0].argv.slice(0, 4), ['still', 'CNT-0001', '--frame', '361']);
    assert.deepEqual(stills[0].argv.slice(-2), ['--composition', 'Main'], '引用带了合成就出那个合成的帧');
    assert.deepEqual(beforeAtQuery, [stills[0].argv.at(-1)], '开跑前改前的帧已经出好');

    const events = await r.json(`/api/sessions/${sid}/events`);
    const kinds = events.map((e: any) => e.kind);
    assert.ok(kinds.indexOf('compare') > kinds.indexOf('turn_end'), 'compare 在 turn_end 之后');
    const compare = events.find((e: any) => e.kind === 'compare');
    assert.match(compare.before, /^data\/media\/CNT-0001\/studio\/\.compare\/\d{8}-\d{6}-[0-9a-f]{4}-f361-before\.png$/);
    assert.equal(compare.after, compare.before.replace('-before.png', '-after.png'));
    assert.deepEqual([compare.content, compare.frame], ['CNT-0001', 361]);
    assert.doesNotMatch(readFileSync(join(ws, compare.before), 'utf8'), /wenkai/);
    assert.match(readFileSync(join(ws, compare.after), 'utf8'), /wenkai/);
    assert.equal((await r.api(`/api/files/${compare.after}`)).status, 200);
    const [user] = events.filter((e: any) => e.kind === 'user');
    assert.deepEqual(user.refs[0], frame);
    // Studio 跳回这一帧
    const cmds = await (await fetch(`${r.url}/api/studio-bridge/commands`, { headers: { 'X-VC-Bridge': token } })).json();
    assert.deepEqual(cmds, [{ id: 1, type: 'seek', frame: 361, composition: 'Main' }]);
    // 专家模式的视频每轮存一版
    assert.deepEqual(calls().filter((c) => c.argv[0] === 'snapshot').map((c) => c.argv), [['snapshot', 'CNT-0001']]);
  });

  test('这一轮没改到那一帧（比如先问清楚再改）：不发 compare、Studio 照样跳回；下一轮客户只回一句话、改了，用留下的改前帧发 compare', async () => {
    project('CNT-0001');
    const theme = join(ws, 'data/media/CNT-0001/studio/theme.json');
    let edit = false;
    // 第二轮数字员工才改主题（第一轮只问）
    query = (params) => {
      if (edit) writeFileSync(theme, JSON.stringify({ name: '主题', base: 'clean', overrides: { fonts: { title: 'wenkai' } } }));
      return sdk.query(params);
    };
    await start();
    await r.json('/api/studio/CNT-0001/open', { method: 'POST' });
    const token = opens()[0].bridge.token!;
    const sid = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('你要改的是顶部标题条吗？'), result());
    await r.json(`/api/sessions/${sid}/messages`, post({ text: '这个大一点', refs: [{ type: 'frame', id: 'CNT-0001', frame: 233, composition: 'Main' }], contentId: 'CNT-0001' }));
    await r.runner.sessions.idle();
    assert.equal(calls().filter((c) => c.argv[0] === 'still').length, 2, '改前改后都出了');
    let events = await r.json(`/api/sessions/${sid}/events`);
    assert.ok(!events.some((e: any) => e.kind === 'compare'));
    const dir = join(ws, 'data/media/CNT-0001/studio/.compare');
    const pngs = () => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png')) : []);
    assert.equal(pngs().length, 1, '改后的删掉，改前的留给下一轮');
    assert.match(pngs()[0], /-f233-before\.png$/);
    let cmds = await (await fetch(`${r.url}/api/studio-bridge/commands`, { headers: { 'X-VC-Bridge': token } })).json();
    assert.deepEqual(cmds, [{ id: 1, type: 'seek', frame: 233, composition: 'Main' }]);

    // 下一轮：客户只回答，没再点画面；数字员工改了主题
    edit = true;
    sdk.push(say('改好了'), result());
    await r.json(`/api/sessions/${sid}/messages`, post({ text: '是顶部标题条', contentId: 'CNT-0001' }));
    await r.runner.sessions.idle();
    const stills = calls().filter((c) => c.argv[0] === 'still');
    assert.equal(stills.length, 3, '这一轮只出改后的帧');
    events = await r.json(`/api/sessions/${sid}/events`);
    const compare = events.find((e: any) => e.kind === 'compare');
    assert.ok(compare, '接着用上一轮的改前帧发了 compare');
    assert.deepEqual([compare.content, compare.frame], ['CNT-0001', 233]);
    assert.doesNotMatch(readFileSync(join(ws, compare.before), 'utf8'), /wenkai/);
    assert.match(readFileSync(join(ws, compare.after), 'utf8'), /wenkai/);
    cmds = await (await fetch(`${r.url}/api/studio-bridge/commands`, { headers: { 'X-VC-Bridge': token } })).json();
    assert.deepEqual(cmds, [{ id: 2, type: 'seek', frame: 233, composition: 'Main' }]);

    // 再下一轮：没有留下的了，不再出帧
    edit = false;
    sdk.push(say('好'), result());
    await r.json(`/api/sessions/${sid}/messages`, post({ text: '谢谢', contentId: 'CNT-0001' }));
    await r.runner.sessions.idle();
    assert.equal(calls().filter((c) => c.argv[0] === 'still').length, 3);
  });

  test('出帧失败、没开 Studio、快速模式的视频：对话照常，没有 compare 事件、不报错；快速模式不存版本', async () => {
    extraEnv = { VC_FAKE_STILL_FAIL: '1' };
    await start();
    project('CNT-0001');
    const sid = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('改好了'), result());
    await r.json(`/api/sessions/${sid}/messages`, post({ text: '改', refs: [{ type: 'frame', id: 'CNT-0001', frame: 3 }], contentId: 'CNT-0001' }));
    await r.runner.sessions.idle();
    let events = await r.json(`/api/sessions/${sid}/events`);
    assert.deepEqual(
      events.map((e: any) => e.kind).filter((k: string) => k !== 'status'),
      ['user', 'assistant', 'turn_end'],
    );
    assert.equal(events.find((e: any) => e.kind === 'turn_end').ok, true);
    assert.equal(calls().filter((c) => c.argv[0] === 'snapshot').length, 1, '专家模式照样存版本');

    // 快速模式的视频：不出帧、不存版本
    const sid2 = (await r.json('/api/sessions', { method: 'POST' })).id;
    sdk.push(say('好'), result());
    const before = calls().length;
    await r.json(`/api/sessions/${sid2}/messages`, post({ text: '改', refs: [{ type: 'frame', id: 'CNT-0002', frame: 3 }], contentId: 'CNT-0002' }));
    await r.runner.sessions.idle();
    assert.equal(calls().length, before);
    events = await r.json(`/api/sessions/${sid2}/events`);
    assert.ok(!events.some((e: any) => e.kind === 'compare' || e.kind === 'error' || e.kind === 'system'));
  });

  // ---------- 切模式（POST /api/contents/:cnt/mode） ----------

  const props = (cnt: string) => {
    mkdirSync(join(ws, 'data/media', cnt, 'edit'), { recursive: true });
    writeFileSync(join(ws, 'data/media', cnt, 'edit/props.json'), JSON.stringify({ aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题' }));
  };
  const switchMode = (cnt: string, body: unknown) => r.api(`/api/contents/${cnt}/mode`, post(body));
  const news = () => calls().filter((c) => c.argv[0] === 'new');
  const content = async (cnt: string) => (await r.json('/api/contents')).find((c: any) => c.id === cnt);

  test('切到专家模式：有 props、没有工程时后台跑 vc-studio new <CNT> --from props，返回 preparing；GET /api/contents 的 studio 从 preparing 变 ready', async () => {
    const gate = join(ws, '..', 'new-gate');
    extraEnv = { VC_FAKE_STUDIO_NEW_GATE: gate };
    await start();
    props('CNT-0001');
    assert.deepEqual([(await content('CNT-0001')).mode, (await content('CNT-0001')).studio], ['fast', 'none']);
    const res = await switchMode('CNT-0001', { mode: 'expert' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: 'CNT-0001', mode: 'expert', studio: 'preparing' });
    assert.equal(r.runner.db.get<any>('SELECT mode FROM content WHERE id = ?', 'CNT-0001').mode, 'expert', '模式当场就改了');
    await waitFor(() => news().length === 1);
    assert.deepEqual(news()[0].argv, ['new', 'CNT-0001', '--from', 'props']);
    assert.equal(news()[0].cwd, ws);
    assert.equal(news()[0].workspace, ws);
    // 还在展开：列表和详情里是 preparing；再点一次不重复起
    assert.deepEqual([(await content('CNT-0001')).mode, (await content('CNT-0001')).studio], ['expert', 'preparing']);
    assert.equal((await r.json('/api/contents/CNT-0001')).studio, 'preparing');
    assert.deepEqual(await r.json('/api/contents/CNT-0001/mode', post({ mode: 'expert' })), { id: 'CNT-0001', mode: 'expert', studio: 'preparing' });
    // 展开中不能退回快速模式
    const back = await switchMode('CNT-0001', { mode: 'fast' });
    assert.equal(back.status, 409);
    assert.match(((await back.json()) as any).error, /视频工作台正在准备/);
    writeFileSync(gate, '');
    await r.runner.studios.prepared('CNT-0001');
    assert.equal(news().length, 1);
    assert.ok(existsSync(join(ws, 'data/media/CNT-0001/studio/project.json')));
    assert.equal((await content('CNT-0001')).studio, 'ready');
    assert.equal((await r.json('/api/contents/CNT-0001')).studio, 'ready');
    // 已经有工程：再切专家直接 ready，不再展开；视频工作台能开了
    assert.deepEqual(await r.json('/api/contents/CNT-0001/mode', post({ mode: 'expert' })), { id: 'CNT-0001', mode: 'expert', studio: 'ready' });
    assert.equal(news().length, 1);
    assert.match((await r.json('/api/studio/CNT-0001/open', { method: 'POST' })).url, /^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test('有专家工程时切回快速模式 409，模式不变；vc content set --mode fast 一样拦', async () => {
    await start();
    props('CNT-0001');
    await r.json('/api/contents/CNT-0001/mode', post({ mode: 'expert' }));
    await r.runner.studios.prepared('CNT-0001');
    const res = await switchMode('CNT-0001', { mode: 'fast' });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: '这条视频已经在视频工作台里精修过，不能退回快速模式' });
    assert.equal((await content('CNT-0001')).mode, 'expert');
    const cli = vc(ws, ['content', 'set', 'CNT-0001', '--mode', 'fast']);
    assert.deepEqual([cli.code, cli.stderr], [1, '这条视频已经在视频工作台里精修过，不能退回快速模式\n']);
    assert.equal((await content('CNT-0001')).mode, 'expert');
    // 一起改的别的字段也不改
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--mode', 'fast', '--title', '新标题']).code, 1);
    assert.equal((await content('CNT-0001')).title, '第一条');
    // 设 expert 照常（已经是）
    assert.equal(vcOk(ws, 'content', 'set', 'CNT-0001', '--mode', 'expert').mode, 'expert');
  });

  test('还没有 props：切到专家只改模式、不展开（none），也能切回快速；展开失败只记日志，状态回到 none，模式还是专家', async () => {
    extraEnv = { VC_FAKE_STUDIO_NEW_FAIL: '1' };
    await start();
    assert.deepEqual(await r.json('/api/contents/CNT-0002/mode', post({ mode: 'expert' })), { id: 'CNT-0002', mode: 'expert', studio: 'none' });
    assert.equal(news().length, 0);
    assert.deepEqual([(await content('CNT-0002')).mode, (await content('CNT-0002')).studio], ['expert', 'none']);
    assert.deepEqual(await r.json('/api/contents/CNT-0002/mode', post({ mode: 'fast' })), { id: 'CNT-0002', mode: 'fast', studio: 'none' });
    assert.equal((await content('CNT-0002')).mode, 'fast');

    props('CNT-0003');
    assert.deepEqual(await r.json('/api/contents/CNT-0003/mode', post({ mode: 'expert' })), { id: 'CNT-0003', mode: 'expert', studio: 'preparing' });
    await r.runner.studios.prepared('CNT-0003');
    assert.equal(news().length, 1);
    assert.deepEqual([(await content('CNT-0003')).mode, (await content('CNT-0003')).studio], ['expert', 'none']);
    // 没有工程，可以切回快速
    assert.equal((await switchMode('CNT-0003', { mode: 'fast' })).status, 200);
  });

  test('studio/ 目录在、没有 project.json 不算有工程：切专家照样展开（加 --force，vc-studio new 看到目录在就当已有工程），可以切回快速', async () => {
    await start();
    props('CNT-0001');
    mkdirSync(join(ws, 'data/media/CNT-0001/studio'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/studio/theme.json'), JSON.stringify({ name: '留下的', base: 'clean', overrides: {} }));
    assert.equal((await content('CNT-0001')).studio, 'none');
    assert.deepEqual(await r.json('/api/contents/CNT-0001/mode', post({ mode: 'expert' })), { id: 'CNT-0001', mode: 'expert', studio: 'preparing' });
    await r.runner.studios.prepared('CNT-0001');
    assert.deepEqual(news()[0].argv, ['new', 'CNT-0001', '--from', 'props', '--force']);
    assert.ok(existsSync(join(ws, 'data/media/CNT-0001/studio/project.json')));
    assert.equal((await content('CNT-0001')).studio, 'ready');
    // 没有 props、只有 studio/ 目录：不展开，能切回快速
    mkdirSync(join(ws, 'data/media/CNT-0002/studio'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0002/studio/theme.json'), '{}');
    assert.deepEqual(await r.json('/api/contents/CNT-0002/mode', post({ mode: 'expert' })), { id: 'CNT-0002', mode: 'expert', studio: 'none' });
    assert.deepEqual(await r.json('/api/contents/CNT-0002/mode', post({ mode: 'fast' })), { id: 'CNT-0002', mode: 'fast', studio: 'none' });
  });

  test('参数：mode 只能是 fast／expert；没有这条视频 404；只收 POST', async () => {
    await start();
    for (const body of [{}, { mode: 'boss' }, { mode: 'process' }, { mode: ' expert' }]) {
      const res = await switchMode('CNT-0001', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(((await res.json()) as any).error, /mode 只能是 fast 或 expert/);
    }
    assert.equal((await switchMode('CNT-0404', { mode: 'expert' })).status, 404);
    assert.equal((await switchMode('xx', { mode: 'expert' })).status, 404);
    assert.equal((await r.api('/api/contents/CNT-0001/mode')).status, 405);
    assert.equal((await r.api('/api/contents/CNT-0001/mode', { ...post({ mode: 'expert' }), auth: false })).status, 401);
    assert.equal((await content('CNT-0001')).mode, 'fast');
  });
});
