// vc-studio 的验收（真起 Studio、真出帧出片，几分钟；npm test 不跑它）：
//   node --test --test-timeout=1800000 test/studio.smoke.ts            产物放到临时目录
//   VC_STUDIO_SMOKE_OUT=<目录> node --test … test/studio.smoke.ts        产物（帧、截图、成片、汇总 summary.json）留在这个目录
// 有 c003 的老工程（var/customers/c003/workspace/data/media/CNT-000x/remotion）时，复制一份（不带 node_modules）来试 adopt。
// 要 ffmpeg、ffprobe；Chrome Headless Shell 和 vc-render 共用缓存（没有会从 npmmirror 下）。
import assert from 'node:assert/strict';
import {execFile, spawn, type ChildProcess} from 'node:child_process';
import {cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {resolveBrowser} from '../cli/browser.ts';
import {makeFixtures} from './fixtures.ts';

const run = promisify(execFile);
const KIT = fileURLToPath(new URL('..', import.meta.url));
const VC_STUDIO = path.join(KIT, 'bin', 'vc-studio');
const VC_RENDER = path.join(KIT, 'bin', 'vc-render');
const C003 = path.resolve(KIT, '..', '..', 'var', 'customers', 'c003', 'workspace');

const summary: Record<string, unknown> = {};

const studio = (ws: string, args: string[]) => run(VC_STUDIO, args, {cwd: ws, env: {...process.env, VC_WORKSPACE: ws}, maxBuffer: 64 * 1024 * 1024});
const lastJson = (stdout: string) => JSON.parse(stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;

const ssim = async (a: string, b: string) => {
  const {stderr} = await run('ffmpeg', ['-v', 'info', '-i', a, '-i', b, '-lavfi', 'ssim', '-f', 'null', '-']);
  return Number(/All:([0-9.]+)/.exec(stderr)?.[1] ?? 0);
};

test('vc-studio 验收', {timeout: 1_800_000}, async (t) => {
  const out = process.env.VC_STUDIO_SMOKE_OUT ? path.resolve(process.env.VC_STUDIO_SMOKE_OUT) : await mkdtemp(path.join(os.tmpdir(), 'vc-studio-smoke-'));
  await rm(out, {recursive: true, force: true});
  await mkdir(out, {recursive: true});
  const ws = path.join(out, 'ws');
  const fx = await makeFixtures(path.join(out, 'fixtures'));
  for (const [cnt, dir] of [['CNT-0001', fx.portrait], ['CNT-0002', fx.showcase]] as const) {
    await mkdir(path.join(ws, 'data', 'media', cnt), {recursive: true});
    await cp(dir, path.join(ws, 'data', 'media', cnt, 'edit'), {recursive: true});
  }
  await mkdir(path.join(ws, 'operations', 'styles'), {recursive: true});
  await cp(path.join(fx.showcase, 'ws', 'operations', 'styles', 'STY-0001.json'), path.join(ws, 'operations', 'styles', 'STY-0001.json'));
  summary.workspace = ws;

  await t.test('new --from props：不装依赖，node_modules 是链接', async () => {
    for (const cnt of ['CNT-0001', 'CNT-0002']) {
      const result = lastJson((await studio(ws, ['new', cnt, '--from', 'props'])).stdout);
      assert.equal(result.from, 'props');
      const link = await lstat(path.join(ws, 'data', 'media', cnt, 'studio', 'node_modules'));
      assert.ok(link.isSymbolicLink());
    }
    const lock = await readdir(path.join(ws, 'data', 'media', 'CNT-0001', 'studio'));
    assert.ok(!lock.includes('package-lock.json'));
  });

  await t.test('check：生成的工程通过；写死颜色报“文件:行 问题”、退出码 1', async () => {
    assert.deepEqual(lastJson((await studio(ws, ['check', 'CNT-0002'])).stdout), {ok: true});
    const scene = path.join(ws, 'data', 'media', 'CNT-0002', 'studio', 'src', 'scenes', 'Main.tsx');
    const original = await readFile(scene, 'utf8');
    await writeFile(scene, original.replace('<Canvas>', "<Canvas>\n    <Headline name=\"写死颜色\" from={0} durationInFrames={30} line1=\"试\" style={{translate: '0px 0px'}} />\n    <div style={{color: '#FF0000'}} />"));
    const failed = await studio(ws, ['check', 'CNT-0002', '--no-bundle']).then(
      () => null,
      (error: {code: number; stderr: string}) => error,
    );
    await writeFile(scene, original);
    assert.ok(failed && failed.code === 1);
    assert.match(failed.stderr, /src\/scenes\/Main\.tsx:\d+ 写死了颜色 #FF0000/);
    summary.check = failed.stderr.trim().split('\n').filter((l) => l.startsWith('src/'));
  });

  await t.test('still：展开后的画面和 vc-render --still 同一时刻比较', async () => {
    const frames: Record<string, number[]> = {'CNT-0001': [30, 150, 210, 300, 360, 480], 'CNT-0002': [20, 150, 230, 300, 400]};
    const scores: {cnt: string; frame: number; ssim: number}[] = [];
    for (const [cnt, list] of Object.entries(frames)) {
      const edit = path.join(ws, 'data', 'media', cnt, 'edit');
      for (const frame of list) {
        const mine = path.join(out, `${cnt}-studio-${frame}.png`);
        const fast = path.join(out, `${cnt}-render-${frame}.png`);
        await studio(ws, ['still', cnt, '--frame', String(frame), '--out', mine]);
        await run(VC_RENDER, ['--still', '--props', path.join(edit, 'props.json'), '--assets', edit, '--at-ms', String(Math.round((frame * 1000) / 30)), '--out', fast], {
          env: {...process.env, VC_WORKSPACE: ws},
        });
        scores.push({cnt, frame, ssim: await ssim(mine, fast)});
      }
    }
    summary.still = scores;
    for (const s of scores) assert.ok(s.ssim >= 0.99, `${s.cnt} 第 ${s.frame} 帧 SSIM ${s.ssim}`);
  });

  await t.test('render：出成片和封面', async () => {
    const mp4 = path.join(out, 'CNT-0002-成片.mp4');
    const cover = path.join(out, 'CNT-0002-封面.jpg');
    const result = lastJson((await studio(ws, ['render', 'CNT-0002', '--out', mp4, '--cover', cover])).stdout);
    assert.deepEqual(result, {out: mp4, durationMs: 15000, frames: 450, cover});
    const {stdout} = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,nb_read_frames', '-of', 'json', mp4]);
    const streams = (JSON.parse(stdout) as {streams: {codec_type: string; nb_read_frames?: string}[]}).streams;
    assert.ok(streams.some((s) => s.codec_type === 'audio'));
    assert.equal(streams.find((s) => s.codec_type === 'video')?.nb_read_frames, '450');
    summary.render = result;
  });

  await t.test('snapshot、versions、restore', async () => {
    assert.deepEqual(lastJson((await studio(ws, ['snapshot', 'CNT-0001'])).stdout), {version: 1, changed: false});
    const scene = path.join(ws, 'data', 'media', 'CNT-0001', 'studio', 'src', 'scenes', 'Main.tsx');
    const original = await readFile(scene, 'utf8');
    await writeFile(scene, original.replace('text="拍了一百条口播没客户？" subtitle', 'text="改过的标题" subtitle'));
    assert.deepEqual(lastJson((await studio(ws, ['snapshot', 'CNT-0001'])).stdout), {version: 2, changed: true});
    const versions = lastJson((await studio(ws, ['versions', 'CNT-0001'])).stdout) as unknown as {version: number; files: string[]}[];
    assert.deepEqual(versions.map((v) => v.version), [1, 2]);
    assert.deepEqual(versions[1]!.files, ['src/scenes/Main.tsx']);
    assert.deepEqual(lastJson((await studio(ws, ['restore', 'CNT-0001', '1'])).stdout), {version: 1, saved: 2});
    assert.equal(await readFile(scene, 'utf8'), original);
  });

  await t.test('open：30 秒内能打开；点选元件，桥接把选中信息 POST 出去', async () => {
    const token = 'smoke-token';
    const received: {path: string; body: Record<string, unknown>}[] = [];
    let commands: unknown[] = [{id: 'seek-1', type: 'seek', frame: 210}];
    const bridge = http.createServer((req, res) => {
      const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-VC-Bridge', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'};
      if (req.method === 'OPTIONS') return void res.writeHead(204, cors).end();
      if (req.headers['x-vc-bridge'] !== token) return void res.writeHead(403, cors).end();
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        if (req.method === 'GET' && req.url === '/api/studio-bridge/commands') {
          const list = commands;
          commands = [];
          return void res.writeHead(200, {...cors, 'Content-Type': 'application/json'}).end(JSON.stringify(list));
        }
        received.push({path: req.url ?? '', body: JSON.parse(data || '{}') as Record<string, unknown>});
        res.writeHead(200, {...cors, 'Content-Type': 'application/json'}).end('{}');
      });
    });
    await new Promise<void>((resolve) => bridge.listen(0, '127.0.0.1', () => resolve()));
    const bridgeUrl = `http://127.0.0.1:${(bridge.address() as {port: number}).port}`;

    const started = Date.now();
    const child = spawn(VC_STUDIO, ['open', 'CNT-0001'], {
      cwd: ws,
      env: {...process.env, VC_WORKSPACE: ws, REMOTION_VC_BRIDGE_URL: bridgeUrl, REMOTION_VC_BRIDGE_TOKEN: token, REMOTION_VC_PROJECT: 'CNT-0001'},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let chrome: ChildProcess | null = null;
    try {
      const first = await new Promise<string>((resolve, reject) => {
        child.stdout!.once('data', (d) => resolve(String(d)));
        child.once('exit', (code) => reject(new Error(`vc-studio open 退出了：${code}`)));
      });
      const readyMs = Date.now() - started;
      const {url, port} = JSON.parse(first) as {url: string; port: number};
      assert.equal(url, `http://127.0.0.1:${port}`);
      assert.equal((await fetch(url)).status, 200);
      summary.open = {first: first.trim(), readyMs};
      assert.ok(readyMs < 30_000, `open 用了 ${readyMs}ms`);

      // 无头浏览器 + CDP：打开 Studio，等桥接执行 seek 命令（跳到第 210 帧），点字卡标题
      const browser = await resolveBrowser(() => {});
      const debugPort = 9300 + Math.floor(Math.random() * 500);
      chrome = spawn(browser.executable, [`--remote-debugging-port=${debugPort}`, '--no-sandbox', '--window-size=1600,1000', 'about:blank'], {stdio: 'ignore'});
      let socket: WebSocket | null = null;
      for (let i = 0; i < 100 && !socket; i++) {
        try {
          const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()) as {type: string; webSocketDebuggerUrl: string}[];
          const page = targets.find((x) => x.type === 'page');
          if (page) socket = new WebSocket(page.webSocketDebuggerUrl);
        } catch {
          await sleep(200);
        }
      }
      assert.ok(socket, '连不上浏览器');
      await new Promise((resolve) => socket!.addEventListener('open', resolve, {once: true}));
      let id = 0;
      const pending = new Map<number, (value: {result?: {value?: unknown}; data?: string}) => void>();
      socket!.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data)) as {id?: number; result?: never};
        if (msg.id && pending.has(msg.id)) pending.get(msg.id)!(msg.result ?? {});
      });
      const send = (method: string, params: object = {}) =>
        new Promise<{result?: {value?: unknown}; data?: string}>((resolve) => {
          const n = ++id;
          pending.set(n, resolve);
          socket!.send(JSON.stringify({id: n, method, params}));
        });
      const evaluate = async (expression: string) => (await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})).result?.value;
      await send('Emulation.setDeviceMetricsOverride', {width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false});
      await send('Page.navigate', {url: `${url}/Main`});
      for (let i = 0; i < 120; i++) {
        await sleep(500);
        if (received.some((r) => r.path === '/api/studio-bridge/result')) break;
      }
      assert.ok(received.some((r) => r.path === '/api/studio-bridge/result' && r.body.ok === true), '桥接没执行 seek 命令');
      await sleep(2500);
      const rect = (await evaluate(`(() => {
        const el = [...document.querySelectorAll('div')].find((d) => d.textContent === '开头定生死' && d.children.length === 0);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {x: r.x + r.width / 2, y: r.y + r.height / 2};
      })()`)) as {x: number; y: number} | null;
      assert.ok(rect, '画面里找不到字卡标题');
      let selection: Record<string, unknown> | null = null;
      // 先移过去（Studio 要先算出鼠标下面是哪个元件），再按下、松开；没选上就再点一次
      for (let attempt = 0; attempt < 3 && !selection; attempt++) {
        await send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: rect.x, y: rect.y});
        await sleep(400);
        await send('Input.dispatchMouseEvent', {type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1});
        await sleep(120);
        await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1});
        for (let i = 0; i < 10 && !selection; i++) {
          await sleep(300);
          selection = (received.findLast((r) => r.path === '/api/studio-bridge/selection' && r.body.selection)?.body.selection as Record<string, unknown>) ?? null;
        }
      }
      const shot = await send('Page.captureScreenshot', {format: 'png'});
      await writeFile(path.join(out, 'studio-点选.png'), Buffer.from(shot.data ?? '', 'base64'));
      summary.selection = selection;
      assert.ok(selection, '桥接没 POST 选中信息');
      assert.equal(selection.element, '<Card>');
      assert.equal(selection.frame, 210);
      assert.equal(selection.composition, 'Main');
      assert.match(String(selection.source), /^src\/scenes\/Main\.tsx:\d+$/);
      assert.equal(selection.label, '<Card> 字卡：开头定生死');
      socket!.close();
    } finally {
      chrome?.kill();
      // runner 停 Studio 的两种办法都试：关 stdin（runner 崩了）
      child.stdin!.end();
      await new Promise((resolve) => child.once('exit', resolve));
      bridge.close();
    }
  });

  await t.test('adopt：c003 的老工程复制一份，改成用底座后能出帧', {skip: (await lstat(C003).catch(() => null)) ? false : '没有 c003 的工作区'}, async () => {
    const legacyWs = path.join(out, 'c003');
    await mkdir(path.join(legacyWs, 'data', 'media'), {recursive: true});
    await cp(path.join(C003, 'operations', 'styles'), path.join(legacyWs, 'operations', 'styles'), {recursive: true});
    const results: Record<string, unknown>[] = [];
    for (const cnt of ['CNT-0004', 'CNT-0005', 'CNT-0006', 'CNT-0007', 'CNT-0008']) {
      const source = path.join(C003, 'data', 'media', cnt, 'remotion');
      if (!(await lstat(source).catch(() => null))) continue;
      const target = path.join(legacyWs, 'data', 'media', cnt, 'remotion');
      await cp(source, target, {recursive: true, filter: (src) => !/[/\\](node_modules|build|out)([/\\]|$)/.test(path.relative(source, src) ? `/${path.relative(source, src)}` : '')});
      // 老工程会 import ../../edit/ 下的字幕、时间轴：edit/ 一起复制（不带视频）
      const edit = path.join(C003, 'data', 'media', cnt, 'edit');
      if (await lstat(edit).catch(() => null)) {
        await cp(edit, path.join(legacyWs, 'data', 'media', cnt, 'edit'), {recursive: true, filter: (src) => !/\.(mp4|mov|m4v|webm|mkv)$/i.test(src)});
      }
      await mkdir(path.join(target, 'node_modules', 'fake'), {recursive: true});
      await writeFile(path.join(target, 'node_modules', 'fake', 'index.js'), '');
      const adopted = lastJson((await studio(legacyWs, ['adopt', cnt])).stdout);
      const still = path.join(out, `${cnt}-adopt.jpg`);
      await studio(legacyWs, ['still', cnt, '--frame', '150', '--out', still]);
      assert.ok(!(await lstat(path.join(legacyWs, 'data', 'media', cnt, 'remotion')).catch(() => null)));
      results.push({cnt, composition: adopted.composition, theme: (adopted.theme as {base: string}).base, hardcoded: adopted.hardcoded, problems: adopted.problems, still});
    }
    summary.adopt = results;
    assert.ok(results.length >= 4);
  });

  await writeFile(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(`验收产物：${out}\n${JSON.stringify(summary, null, 2)}\n`);
});
