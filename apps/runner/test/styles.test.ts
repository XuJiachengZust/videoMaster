// 动画风格：vc style 各命令（vc-render 用 test/fixtures/bin 里的假脚本）、ip／content 的 --style、resolve、check、runner 接口。
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { readJsonl } from '../src/util.ts';
import { FakeSdk, FIXTURES, makeWorkspace, startRunner, testConfig, vc, vcBin, vcOk } from './helpers.ts';

const FAKE_BIN = join(FIXTURES, 'bin');
chmodSync(join(FAKE_BIN, 'vc-render'), 0o755);

describe('动画风格', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let ws: string;
  let log: string;
  let withRender: NodeJS.ProcessEnv;
  beforeEach(() => {
    env = makeWorkspace();
    ws = env.ws;
    log = join(ws, 'vc-render-calls.jsonl');
    withRender = { PATH: `${FAKE_BIN}:${process.env.PATH}`, FAKE_VCRENDER_LOG: log };
  });
  afterEach(() => env.cleanup());

  const calls = () => readJsonl<{ argv: string[]; cwd: string; workspace: string | null }>(log);
  /** 经假的 vc-render 登记一个模板，返回编号。 */
  const addStyleOk = (...args: string[]): string => {
    const out = vc(ws, ['style', 'add', ...args], { env: withRender });
    assert.equal(out.code, 0, out.stderr);
    return out.json.id;
  };
  const styleJson = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: '草稿名', base: 'knowledge', overrides: { caption: { color: '#FFD400' } }, ...extra });

  test('style list／show：内置四种 + 本工作区的模板，标出各 IP 的默认', () => {
    let out = vc(ws, ['style', 'list']);
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(
      out.json.map((s: any) => [s.id, s.name, s.kind, s.defaultFor]),
      [
        ['clean', '简洁口播', 'builtin', []],
        ['knowledge', '知识卡片', 'builtin', []],
        ['variety', '综艺花字', 'builtin', []],
        ['business', '商务稳重', 'builtin', []],
      ],
    );
    writeFileSync(join(ws, 'tpl.json'), styleJson());
    vcOk(ws, 'ip', 'add', '--name', '王总');
    vcOk(ws, 'ip', 'add', '--name', '李律师');
    assert.equal(vc(ws, ['style', 'add', '--name', '王总同款', '--file', 'tpl.json'], { env: withRender }).code, 0);
    vcOk(ws, 'ip', 'set', 'IP-0001', '--style', 'STY-0001');
    vcOk(ws, 'ip', 'set', 'IP-0002', '--style', 'business');
    out = vc(ws, ['style', 'list']);
    assert.deepEqual(out.stdout.split('\n').slice(0, 5), [
      'clean  简洁口播  内置',
      'knowledge  知识卡片  内置',
      'variety  综艺花字  内置',
      'business  商务稳重  内置  默认：IP-0002',
      'STY-0001  王总同款  基于 knowledge  默认：IP-0001',
    ]);
    assert.deepEqual(out.json.at(-1), {
      id: 'STY-0001',
      name: '王总同款',
      kind: 'custom',
      base: 'knowledge',
      file: 'operations/styles/STY-0001.json',
      doc: null,
      source: null,
      createdAt: out.json.at(-1).createdAt,
      updatedAt: out.json.at(-1).updatedAt,
      defaultFor: ['IP-0001'],
    });

    const shown = vcOk(ws, 'style', 'show', 'STY-0001');
    assert.deepEqual([shown.kind, shown.base, shown.defaultFor, shown.contents, shown.preview], ['custom', 'knowledge', ['IP-0001'], [], null]);
    assert.deepEqual(shown.spec, { name: '王总同款', base: 'knowledge', overrides: { caption: { color: '#FFD400' } } });
    const builtin = vcOk(ws, 'style', 'show', 'clean');
    assert.deepEqual([builtin.name, builtin.kind, builtin.file, 'spec' in builtin], ['简洁口播', 'builtin', null, false]);
    assert.deepEqual([vc(ws, ['style', 'show', 'STY-0404']).code, vc(ws, ['style', 'show', 'STY-0404']).stderr], [1, '没有 STY-0404 这个风格（vc style list 看有哪些）\n']);
  });

  test('style add：先 vc-render --check-style，通过才取号；存成 operations/styles/<STY>.json（name 换成 --name）和 .md', () => {
    mkdirSync(join(ws, 'data/media/CNT-0001/teardown'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/teardown/style.json'), styleJson());
    writeFileSync(join(ws, 'data/media/CNT-0001/teardown/template.md'), '# 王总同款\n\n## 内容结构\n\n开头 3 秒抛问题。\n');
    const out = vc(
      ws,
      ['style', 'add', '--name', '王总同款', '--file', 'style.json', '--doc', 'template.md', '--source', 'https://v.douyin.com/abc'],
      { cwd: join(ws, 'data/media/CNT-0001/teardown'), env: withRender },
    );
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual([out.stdout, out.stderr], ['{"id":"STY-0001","file":"operations/styles/STY-0001.json","doc":"operations/styles/STY-0001.md"}\n', '']);
    assert.deepEqual(calls(), [{ argv: ['--check-style', join(ws, 'data/media/CNT-0001/teardown/style.json')], cwd: ws, workspace: ws }]);
    assert.deepEqual(JSON.parse(readFileSync(join(ws, 'operations/styles/STY-0001.json'), 'utf8')), {
      name: '王总同款',
      base: 'knowledge',
      overrides: { caption: { color: '#FFD400' } },
    });
    assert.equal(readFileSync(join(ws, 'operations/styles/STY-0001.md'), 'utf8'), '# 王总同款\n\n## 内容结构\n\n开头 3 秒抛问题。\n');
    const shown = vcOk(ws, 'style', 'show', 'STY-0001');
    assert.deepEqual([shown.name, shown.base, shown.source, shown.doc], ['王总同款', 'knowledge', 'https://v.douyin.com/abc', 'operations/styles/STY-0001.md']);
    assert.deepEqual(vcOk(ws, 'check'), { ok: true, problems: [] });
  });

  test('style add：校验不过、base 不对、文件不在、没有 vc-render 都不登记、不占号', () => {
    writeFileSync(join(ws, 'bad.json'), styleJson({ bad: 'red-ish' }));
    let out = vc(ws, ['style', 'add', '--name', '坏的', '--file', 'bad.json'], { env: withRender });
    assert.equal(out.code, 1);
    assert.equal(out.stdout, '');
    assert.equal(out.stderr, `风格文件没通过 vc-render --check-style：\n${join(ws, 'bad.json')}: overrides.caption.color 不是颜色："red-ish"\n`);

    writeFileSync(join(ws, 'base.json'), styleJson({ base: 'STY-0001' }));
    out = vc(ws, ['style', 'add', '--name', 'x', '--file', 'base.json'], { env: withRender });
    assert.deepEqual([out.code, out.stderr], [1, '风格文件的 base 要是内置风格之一（clean、knowledge、variety、business）："STY-0001"\n']);
    writeFileSync(join(ws, 'notjson.json'), '{坏');
    assert.match(vc(ws, ['style', 'add', '--name', 'x', '--file', 'notjson.json'], { env: withRender }).stderr, /^风格文件不是合法的 JSON 对象：notjson\.json/);
    assert.equal(vc(ws, ['style', 'add', '--name', 'x', '--file', 'nope.json'], { env: withRender }).stderr, '风格文件不存在：nope.json\n');
    writeFileSync(join(ws, 'ok.json'), styleJson());
    assert.equal(vc(ws, ['style', 'add', '--name', 'x', '--file', 'ok.json', '--doc', 'nope.md'], { env: withRender }).stderr, '模板说明不存在：nope.md\n');
    assert.equal(vc(ws, ['style', 'add', '--file', 'ok.json'], { env: withRender }).stderr, '缺少 --name\n');
    // PATH 上没有 vc-render
    out = vc(ws, ['style', 'add', '--name', 'x', '--file', 'ok.json'], { env: { PATH: '/usr/bin:/bin' } });
    assert.deepEqual([out.code, out.stderr], [1, 'PATH 上没有 vc-render（包装模板 packages/remotion-kit/bin），没法校验或预览风格\n']);

    // 只有 bad.json 真的调到了 --check-style；库里、目录里都没东西，号没被占
    assert.deepEqual(calls().map((c) => c.argv[1]), [join(ws, 'bad.json')]);
    assert.ok(!existsSync(join(ws, 'operations/styles')) || !readdirSync(join(ws, 'operations/styles')).length);
    assert.equal(vcOk(ws, 'style', 'list').length, 4);
    assert.equal(vc(ws, ['style', 'add', '--name', '第一个', '--file', 'ok.json'], { env: withRender }).json.id, 'STY-0001');
  });

  test('style add：多个进程同时登记，编号不重复', async () => {
    writeFileSync(join(ws, 'ok.json'), styleJson());
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => vcBin(['style', 'add', '--name', `模板${i}`, '--file', 'ok.json'], { cwd: ws, env: withRender })),
    );
    for (const r of results) assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(results.map((r) => r.json.id).sort(), ['STY-0001', 'STY-0002', 'STY-0003', 'STY-0004', 'STY-0005', 'STY-0006']);
    for (const r of results) assert.ok(existsSync(join(ws, r.json.file)));
    const names = results.map((r) => JSON.parse(readFileSync(join(ws, r.json.file), 'utf8')).name).sort();
    assert.deepEqual(names, ['模板0', '模板1', '模板2', '模板3', '模板4', '模板5']);
  });

  test('style preview：调 vc-render --preview，输出 data/media/_styles/<编号>.jpg；--frame、--at-ms；出错时说明', () => {
    let out = vc(ws, ['style', 'preview', 'knowledge'], { env: withRender });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual([out.stdout, out.stderr], ['{"style":"knowledge","preview":"data/media/_styles/knowledge.jpg"}\n', '']);
    assert.ok(readFileSync(join(ws, 'data/media/_styles/knowledge.jpg')).subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])));

    mkdirSync(join(ws, 'data/media/CNT-0001/uploads'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/uploads/口播.mp4'), 'mp4');
    writeFileSync(join(ws, 'ok.json'), styleJson());
    addStyleOk('--name', '王总同款', '--file', 'ok.json');
    out = vc(ws, ['style', 'preview', 'STY-0001', '--frame', 'uploads/口播.mp4', '--at-ms', '1500'], { cwd: join(ws, 'data/media/CNT-0001'), env: withRender });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(out.json, { style: 'STY-0001', preview: 'data/media/_styles/STY-0001.jpg' });
    assert.deepEqual(calls().at(-1), {
      argv: ['--preview', '--style', 'STY-0001', '--out', join(ws, 'data/media/_styles/STY-0001.jpg'), '--frame', join(ws, 'data/media/CNT-0001/uploads/口播.mp4'), '--at-ms', '1500'],
      cwd: ws,
      workspace: ws,
    });
    assert.equal(vcOk(ws, 'style', 'show', 'STY-0001').preview, 'data/media/_styles/STY-0001.jpg');
    out = vc(ws, ['style', 'preview', 'STY-0001', '--layout', 'avatar'], { env: withRender });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(out.json, { style: 'STY-0001', preview: 'data/media/_styles/STY-0001-avatar.jpg', layout: 'avatar' });
    assert.deepEqual(calls().at(-1)?.argv, ['--preview', '--style', 'STY-0001', '--out', join(ws, 'data/media/_styles/STY-0001-avatar.jpg'), '--layout', 'avatar']);
    assert.equal(vcOk(ws, 'style', 'show', 'STY-0001').preview, 'data/media/_styles/STY-0001.jpg', '版式预览图不顶替缺省预览图');

    const n = calls().length;
    const err = (args: string[], extra: NodeJS.ProcessEnv = {}) => vc(ws, ['style', 'preview', ...args], { env: { ...withRender, ...extra } });
    assert.deepEqual([err(['STY-0404']).code, err(['STY-0404']).stderr], [1, '没有 STY-0404 这个风格（vc style list 看有哪些）\n']);
    assert.equal(err(['clean', '--at-ms', '100']).stderr, '--at-ms 要和 --frame 一起给\n');
    assert.equal(err(['clean', '--frame', 'nope.jpg']).stderr, '底图不存在：nope.jpg\n');
    assert.equal(err(['clean', '--frame', 'ok.json', '--at-ms', '1.5s']).stderr, '--at-ms 要是非负整数（毫秒）：1.5s\n');
    assert.equal(err(['clean', '--layout', 'grid']).stderr, '--layout 要是 avatar（头像版式）或 split（上下分屏）：grid\n');
    assert.equal(calls().length, n, '参数不对的不调 vc-render');
    out = err(['variety'], { FAKE_PREVIEW_FAIL: '1' });
    assert.deepEqual([out.code, out.stdout, out.stderr], [1, '', 'vc-render --preview 失败：\n渲染预览失败：Chrome 起不来\n']);
    assert.ok(!existsSync(join(ws, 'data/media/_styles/variety.jpg')));
    assert.equal(vc(ws, ['style', 'preview', 'clean'], { env: { PATH: '/usr/bin:/bin' } }).stderr, 'PATH 上没有 vc-render（包装模板 packages/remotion-kit/bin），没法校验或预览风格\n');
  });

  test('ip set／content set --style 校验风格存在、"" 清空；content set --ip；style resolve：内容上的 → IP 的 → clean', () => {
    vcOk(ws, 'ip', 'add', '--name', '王总');
    vcOk(ws, 'ip', 'add', '--name', '李律师');
    vcOk(ws, 'account', 'add', '--ip', 'IP-0001', '--platform', 'douyin', '--handle', '王总');
    vcOk(ws, 'content', 'add', '--title', '没 IP 的');
    vcOk(ws, 'content', 'add', '--title', '王总的', '--ip', 'IP-0001');

    assert.deepEqual(vcOk(ws, 'style', 'resolve', 'CNT-0001'), { style: 'clean', name: '简洁口播', from: 'default' });
    assert.deepEqual(vcOk(ws, 'style', 'resolve', 'CNT-0002'), { style: 'clean', name: '简洁口播', from: 'default' });
    assert.equal(vc(ws, ['style', 'resolve', 'CNT-0404']).stderr, '没有 CNT-0404 这条内容\n');

    let out = vc(ws, ['ip', 'set', 'IP-0001', '--style', 'STY-0001']);
    assert.deepEqual([out.code, out.stderr], [1, '没有 STY-0001 这个风格（内置：clean、knowledge、variety、business；自定义的用 vc style list 查）\n']);
    assert.equal(vc(ws, ['ip', 'set', 'IP-0001', '--style', 'Knowledge']).code, 1, '编号区分大小写');
    assert.equal(vcOk(ws, 'ip', 'set', 'IP-0001', '--style', 'variety').style, 'variety');
    assert.deepEqual(vcOk(ws, 'style', 'resolve', 'CNT-0002'), { style: 'variety', name: '综艺花字', from: 'ip' });

    writeFileSync(join(ws, 'ok.json'), styleJson());
    addStyleOk('--name', '王总同款', '--file', 'ok.json');
    // 不在 PATH 上也能设：设风格不调 vc-render
    assert.equal(vcOk(ws, 'content', 'set', 'CNT-0002', '--style', 'STY-0001').style, 'STY-0001');
    assert.deepEqual(vcOk(ws, 'style', 'resolve', 'CNT-0002'), { style: 'STY-0001', name: '王总同款', from: 'content', file: 'operations/styles/STY-0001.json' });
    assert.equal(vc(ws, ['content', 'set', 'CNT-0002', '--style', 'fancy']).code, 1);
    assert.equal(vcOk(ws, 'content', 'set', 'CNT-0002', '--style', '').style, null);
    assert.equal(vcOk(ws, 'style', 'resolve', 'CNT-0002').from, 'ip');
    assert.equal(vcOk(ws, 'ip', 'set', 'IP-0001', '--style', '').style, null);
    assert.equal(vcOk(ws, 'style', 'resolve', 'CNT-0002').from, 'default');

    // content set --ip：设、换、清空；和账号对不上报错
    let c = vcOk(ws, 'content', 'set', 'CNT-0001', '--ip', 'IP-0002');
    assert.deepEqual([c.ip, c.account], ['IP-0002', null]);
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--ip', 'IP-0404']).stderr, '没有 IP-0404 这个 IP\n');
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--account', 'ACC-0001']).stderr, '账号 ACC-0001 属于 IP-0001，CNT-0001 属于 IP-0002\n');
    c = vcOk(ws, 'content', 'set', 'CNT-0001', '--ip', 'IP-0001', '--account', 'ACC-0001');
    assert.deepEqual([c.ip, c.account, c.platform], ['IP-0001', 'ACC-0001', 'douyin']);
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--ip', 'IP-0002']).stderr, '账号 ACC-0001 属于 IP-0001，不是 IP-0002\n');
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--ip', '']).stderr, '账号 ACC-0001 属于 IP-0001，不能清空 IP\n');
    c = vcOk(ws, 'content', 'set', 'CNT-0001', '--ip', 'IP-0002', '--account', '');
    assert.deepEqual([c.ip, c.account], ['IP-0002', null]);
    c = vcOk(ws, 'content', 'set', 'CNT-0001', '--ip', '');
    assert.equal(c.ip, null);
    // content show 带上实际用的风格
    vcOk(ws, 'ip', 'set', 'IP-0001', '--style', 'business');
    const show = vc(ws, ['content', 'show', 'CNT-0002']);
    assert.deepEqual(show.json.style, { style: 'business', name: '商务稳重', from: 'ip' });
    assert.match(show.stdout, /；风格 business（IP 默认）\n/);
  });

  test('check：风格文件不在、没登记的风格文件', () => {
    writeFileSync(join(ws, 'ok.json'), styleJson());
    writeFileSync(join(ws, 'tpl.md'), '# 说明\n');
    addStyleOk('--name', 'a', '--file', 'ok.json', '--doc', 'tpl.md');
    assert.equal(vc(ws, ['style', 'add', '--name', 'b', '--file', 'ok.json'], { env: withRender }).code, 0);
    rmSync(join(ws, 'operations/styles/STY-0001.md'));
    rmSync(join(ws, 'operations/styles/STY-0002.json'));
    writeFileSync(join(ws, 'operations/styles/STY-0009.json'), '{}');
    assert.deepEqual(vcOk(ws, 'check').problems.map((p: any) => p.text).sort(), [
      'STY-0001 的模板说明不在：operations/styles/STY-0001.md',
      'STY-0002 的风格文件不在：operations/styles/STY-0002.json',
      '风格文件没在库里登记：operations/styles/STY-0009.json',
    ]);
  });

  test('runner 接口：/api/styles（preview、doc 有文件才给），/api/ips、/api/contents 带 style', async () => {
    writeFileSync(join(ws, 'ok.json'), styleJson());
    writeFileSync(join(ws, 'tpl.md'), '# 说明\n');
    assert.equal(vc(ws, ['style', 'add', '--name', '王总同款', '--file', 'ok.json', '--doc', 'tpl.md'], { env: withRender }).code, 0);
    assert.equal(vc(ws, ['style', 'add', '--name', '没说明的', '--file', 'ok.json'], { env: withRender }).code, 0);
    assert.equal(vc(ws, ['style', 'preview', 'clean'], { env: withRender }).code, 0);
    assert.equal(vc(ws, ['style', 'preview', 'STY-0001'], { env: withRender }).code, 0);
    vcOk(ws, 'ip', 'add', '--name', '王总');
    vcOk(ws, 'ip', 'set', 'IP-0001', '--style', 'STY-0001');
    vcOk(ws, 'content', 'add', '--title', 'a', '--ip', 'IP-0001');
    vcOk(ws, 'content', 'add', '--title', 'b');
    vcOk(ws, 'content', 'set', 'CNT-0002', '--style', 'knowledge');
    const r = await startRunner(testConfig(ws, env.claudeDir), { query: new FakeSdk().query });
    try {
      assert.deepEqual(await r.json('/api/styles'), [
        { id: 'clean', name: '简洁口播', kind: 'builtin', preview: 'data/media/_styles/clean.jpg' },
        { id: 'knowledge', name: '知识卡片', kind: 'builtin' },
        { id: 'variety', name: '综艺花字', kind: 'builtin' },
        { id: 'business', name: '商务稳重', kind: 'builtin' },
        { id: 'STY-0001', name: '王总同款', kind: 'custom', base: 'knowledge', preview: 'data/media/_styles/STY-0001.jpg', doc: 'operations/styles/STY-0001.md' },
        { id: 'STY-0002', name: '没说明的', kind: 'custom', base: 'knowledge' },
      ]);
      const img = await r.api('/api/files/data/media/_styles/STY-0001.jpg');
      assert.deepEqual([img.status, img.headers.get('content-type')], [200, 'image/jpeg']);
      await img.arrayBuffer();
      assert.deepEqual((await r.json('/api/ips')).map((i: any) => [i.id, i.style]), [['IP-0001', 'STY-0001']]);
      assert.deepEqual((await r.json('/api/contents')).map((c: any) => [c.id, c.style]), [
        ['CNT-0001', null],
        ['CNT-0002', 'knowledge'],
      ]);
      // 预览目录不是 uploads/，扫描不会把预览图当素材登记
      r.runner.tick();
      r.runner.tick();
      assert.deepEqual(await r.json('/api/materials'), []);
    } finally {
      await r.close();
    }
  });
});
