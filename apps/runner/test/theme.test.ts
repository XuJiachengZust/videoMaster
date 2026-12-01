// 统一改主题（vc theme、/api/themes、/api/fonts）和 content.mode：vc-render 用 test/fixtures/kit 里的假脚本（放进临时 bin、排在 PATH 最前）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { parseCheckErrors } from '../src/db/themes.ts';
import { readJsonl } from '../src/util.ts';
import { FIXTURES, makeWorkspace, startRunner, testConfig, vc, vcAsync, vcOk, type Started } from './helpers.ts';

const KIT = join(FIXTURES, 'kit');

type Call = { bin: string; argv: string[]; cwd: string; workspace: string | null };

describe('vc theme', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let ws: string;
  let bin: string;
  let log: string;
  let kitEnv: NodeJS.ProcessEnv;
  beforeEach(() => {
    env = makeWorkspace();
    ws = env.ws;
    bin = join(ws, '..', 'bin');
    mkdirSync(bin);
    for (const name of ['vc-render', 'vc-studio']) symlinkSync(join(KIT, name), join(bin, name));
    log = join(ws, '..', 'kit-calls.jsonl');
    kitEnv = { PATH: `${bin}:${process.env.PATH}`, VC_FAKE_KIT_LOG: log };
    vcOk(ws, 'ip', 'add', '--name', '王总');
    vcOk(ws, 'content', 'add', '--title', '三分钟讲清获客', '--ip', 'IP-0001');
    vcOk(ws, 'content', 'add', '--title', '第二条', '--ip', 'IP-0001');
  });
  afterEach(() => env.cleanup());

  const theme = (...args: string[]) => vcAsync(ws, ['theme', ...args], { env: kitEnv });
  const ok = async (...args: string[]) => {
    const out = await theme(...args);
    assert.equal(out.code, 0, out.stderr);
    return out.json;
  };
  const calls = () => (existsSync(log) ? readJsonl<Call>(log) : []);
  const readJson = (rel: string) => JSON.parse(readFileSync(join(ws, rel), 'utf8'));

  test('show：没设过就是缺省 clean；带合并好的完整主题（resolved）', async () => {
    const shown = await ok('show', 'CNT-0001');
    assert.deepEqual(
      { ...shown, resolved: undefined },
      { target: 'CNT-0001', mode: 'fast', style: 'clean', from: 'default', name: '简洁口播', base: 'clean', overrides: {}, resolved: undefined },
    );
    assert.equal(shown.resolved.fonts.title, 'sans');
    const out = await theme('show', 'IP-0001');
    assert.deepEqual([out.json.target, out.json.style, out.json.from], ['IP-0001', 'clean', 'default']);
    assert.equal(out.stdout.split('\n')[0], 'IP-0001 的主题：clean 简洁口播，缺省风格；基于 clean');
    assert.deepEqual([(await theme('show', 'CNT-0404')).code, (await theme('show', 'CNT-0404')).stderr], [1, '没有 CNT-0404 这条视频\n']);
    assert.match((await theme('show', 'STY-0001')).stderr, /主题的目标要是视频编号 CNT-XXXX 或 IP 编号 IP-XXXX/);
    assert.equal((await theme('show')).code, 2);
  });

  test('set：快速模式的视频第一次改，新建专属主题 STY（base、覆盖取自现在的风格）并指过去；值按 schema 解析；再改就改这个文件', async () => {
    let t = await ok('set', 'CNT-0001', 'fonts.title=wenkai', 'colors.accent=#FF7A1A', 'captions.fontSize=72', 'captions.reveal=true', 'captions.color=accent');
    assert.deepEqual(t, {
      target: 'CNT-0001',
      mode: 'fast',
      style: 'STY-0001',
      from: 'content',
      file: 'operations/styles/STY-0001.json',
      name: '三分钟讲清获客的主题',
      base: 'clean',
      overrides: { fonts: { title: 'wenkai' }, colors: { accent: '#FF7A1A' }, captions: { fontSize: 72, reveal: true, color: 'accent' } },
    });
    assert.deepEqual(readJson('operations/styles/STY-0001.json'), { name: '三分钟讲清获客的主题', base: 'clean', overrides: t.overrides });
    const st = vcOk(ws, 'style', 'show', 'STY-0001');
    assert.deepEqual([st.source, st.contents, st.defaultFor], ['theme:CNT-0001', ['CNT-0001'], []]);
    assert.equal(vcOk(ws, 'style', 'resolve', 'CNT-0001').style, 'STY-0001');
    assert.equal(vcOk(ws, 'style', 'resolve', 'CNT-0002').style, 'clean', '别的视频不受影响');
    // 先取 schema 再校验，都在工作区根目录跑、VC_WORKSPACE 指向工作区
    assert.deepEqual(
      calls().map((c) => c.argv[0]),
      ['--print-style-schema', '--check-style'],
    );
    assert.ok(calls().every((c) => c.cwd === ws && c.workspace === ws));

    // 再改：直接改 STY-0001，不再新建；覆盖合并进去
    t = await ok('set', 'CNT-0001', 'captions.stroke={"width":4}', 'fonts.body=kuaile');
    assert.equal(t.style, 'STY-0001');
    assert.deepEqual(t.overrides, { fonts: { title: 'wenkai', body: 'kuaile' }, colors: { accent: '#FF7A1A' }, captions: { fontSize: 72, reveal: true, color: 'accent', stroke: { width: 4 } } });
    assert.equal(vcOk(ws, 'style', 'list').length, 5, '只有一个自定义风格');
    const out = await theme('show', 'CNT-0001');
    assert.equal(out.json.resolved.fonts.title, 'wenkai');
    assert.equal(out.json.resolved.captions.stroke.color, '#000000', '没覆盖的取 base');
    assert.deepEqual(out.stdout.split('\n').slice(0, 3), [
      'CNT-0001 的主题：STY-0001 三分钟讲清获客的主题，这条视频指定的风格；基于 clean',
      '  文件 operations/styles/STY-0001.json',
      '  覆盖：fonts.title=wenkai  fonts.body=kuaile  colors.accent=#FF7A1A  captions.fontSize=72  captions.reveal=true  captions.color=accent  captions.stroke.width=4',
    ]);
  });

  test('set：IP 的主题影响它所有没单独设风格的视频；视频再改就从 IP 的主题分出自己的', async () => {
    let t = await ok('set', 'IP-0001', 'fonts.title=serif');
    assert.deepEqual([t.style, t.from, t.name], ['STY-0001', 'ip', '王总的主题']);
    assert.equal(vcOk(ws, 'ip', 'show', 'IP-0001').ip.style, 'STY-0001');
    assert.equal(vcOk(ws, 'style', 'show', 'STY-0001').source, 'theme:IP-0001');
    for (const cnt of ['CNT-0001', 'CNT-0002']) {
      const shown = await ok('show', cnt);
      assert.deepEqual([shown.style, shown.from, shown.overrides], ['STY-0001', 'ip', { fonts: { title: 'serif' } }]);
    }
    // 视频改：不动 IP 的主题，新建 STY-0002（base 和覆盖从 IP 的主题来）
    t = await ok('set', 'CNT-0002', 'colors.accent=#3DD6C6');
    assert.deepEqual([t.style, t.from, t.name, t.overrides], ['STY-0002', 'content', '第二条的主题', { fonts: { title: 'serif' }, colors: { accent: '#3DD6C6' } }]);
    assert.deepEqual(readJson('operations/styles/STY-0001.json').overrides, { fonts: { title: 'serif' } });
    // IP 再改：改 STY-0001，CNT-0001 跟着变，CNT-0002 有自己的
    await ok('set', 'IP-0001', 'fonts.title=mashan');
    assert.deepEqual((await ok('show', 'CNT-0001')).overrides, { fonts: { title: 'mashan' } });
    assert.deepEqual((await ok('show', 'CNT-0002')).overrides, { fonts: { title: 'serif' }, colors: { accent: '#3DD6C6' } });
  });

  test('set：建了专属主题、风格编号换了时，props.json 里还写着旧编号（没写算 clean）的改成新的；写着别的风格的不动', async () => {
    const props = (cnt: string, extra: Record<string, unknown>) => {
      mkdirSync(join(ws, 'data/media', cnt, 'edit'), { recursive: true });
      writeFileSync(join(ws, 'data/media', cnt, 'edit/props.json'), JSON.stringify({ aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题', ...extra }));
    };
    props('CNT-0001', {});
    props('CNT-0002', { style: 'knowledge' });
    // IP 第一次改：它没单独设风格的视频里，props 还是旧编号的跟着换
    let out = await theme('set', 'IP-0001', 'fonts.title=wenkai');
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(out.json.updatedProps, ['data/media/CNT-0001/edit/props.json']);
    assert.match(out.stdout, /包装参数里的 style 已改成 STY-0001：data\/media\/CNT-0001\/edit\/props\.json/);
    assert.equal(readJson('data/media/CNT-0001/edit/props.json').style, 'STY-0001');
    assert.equal(readJson('data/media/CNT-0001/edit/props.json').title, '标题', '别的字段原样');
    assert.equal(readJson('data/media/CNT-0002/edit/props.json').style, 'knowledge');
    // 再改同一个主题：编号没换，不动 props
    out = await theme('set', 'IP-0001', 'fonts.title=kuaile');
    assert.ok(!('updatedProps' in out.json));
    // 视频自己分出专属主题
    out = await theme('set', 'CNT-0001', 'colors.accent=#FF7A1A');
    assert.deepEqual([out.json.style, out.json.updatedProps], ['STY-0002', ['data/media/CNT-0001/edit/props.json']]);
    assert.equal(readJson('data/media/CNT-0001/edit/props.json').style, 'STY-0002');
  });

  test('set：用的是客户模板（拆出来的 STY）时不改模板，另建专属主题；两条视频共用的专属主题也不算“只有它在用”', async () => {
    writeFileSync(join(ws, 'tpl.json'), JSON.stringify({ name: '王总同款', base: 'knowledge', overrides: { colors: { accent: '#123456' } } }));
    assert.equal(vc(ws, ['style', 'add', '--name', '王总同款', '--file', 'tpl.json', '--source', 'https://v.douyin.com/x'], { env: kitEnv }).code, 0);
    vcOk(ws, 'content', 'set', 'CNT-0001', '--style', 'STY-0001');
    const t = await ok('set', 'CNT-0001', 'fonts.title=wenkai');
    assert.deepEqual([t.style, t.base, t.overrides], ['STY-0002', 'knowledge', { colors: { accent: '#123456' }, fonts: { title: 'wenkai' } }]);
    assert.deepEqual(readJson('operations/styles/STY-0001.json').overrides, { colors: { accent: '#123456' } }, '模板没动');
    // CNT-0002 也指向 CNT-0001 的专属主题：它不再是专属的，CNT-0001 再改就另建
    vcOk(ws, 'content', 'set', 'CNT-0002', '--style', 'STY-0002');
    assert.equal((await ok('set', 'CNT-0001', 'fonts.title=smiley')).style, 'STY-0003');
    assert.deepEqual(readJson('operations/styles/STY-0002.json').overrides.fonts, { title: 'wenkai' });
  });

  test('set：字段不对、值不对、校验不过都不写，报每个字段的原因', async () => {
    let out = await theme('set', 'CNT-0001', 'fonts.titel=wenkai', 'captions.fontSize=很大', 'captions.reveal=也许', 'name=新名字', 'a..b=1');
    assert.equal(out.code, 1);
    assert.equal(
      out.stderr,
      [
        '主题没改：',
        '  fonts.titel：没有这个字段（能改的字段见 vc-render --print-style-schema）',
        '  captions.fontSize：要写数字（现在是 "很大"）',
        '  captions.reveal：要写布尔（true／false）（现在是 "也许"）',
        '  name：主题的名字不在这里改（要存成模板用 vc theme save --name）',
        '  a..b：字段名不对（写风格 schema 的路径，如 fonts.title、colors.accent）',
        '',
      ].join('\n'),
    );
    // 类型对、取值不对：vc-render --check-style 说的每个字段
    out = await theme('set', 'CNT-0001', 'fonts.title=nosuch', 'colors.accent=red', 'captions.fontSize=999');
    assert.equal(out.code, 1);
    assert.deepEqual(out.stderr.split('\n').slice(0, 4), [
      '主题没改：',
      '  fonts.title：无效选项：期望以下之一 "sans"|"serif"|"wenkai"|"smiley"|"kuaile"|"huangyou"|"xiaowei"|"mashan"（现在是 "nosuch"）',
      '  colors.accent：不是颜色，要写成 #RRGGBB（现在是 "red"）',
      '  captions.fontSize：要在 20–200 之间（现在是 999）',
    ]);
    assert.equal(out.stdout, '');
    assert.equal(vcOk(ws, 'style', 'list').length, 4, '没建 STY');
    assert.equal(vcOk(ws, 'style', 'resolve', 'CNT-0001').style, 'clean');
    assert.deepEqual(readdirSync(join(ws, '.video-core/tmp')), [], '校验用的临时文件清掉了');
    // 参数格式
    assert.equal((await theme('set', 'CNT-0001')).code, 2);
    assert.equal((await theme('set', 'CNT-0001', 'fonts.title')).stderr, '要写成 <字段>=<值>：fonts.title\n');
    // 没有 vc-render
    rmSync(join(bin, 'vc-render'));
    out = await theme('set', 'CNT-0001', 'fonts.title=wenkai');
    assert.equal(out.code, 1);
    assert.match(out.stderr, /PATH 上没有 vc-render/);
  });

  test('reset：去掉某几个字段的覆盖（变空的上级一起删）；不给字段全去掉', async () => {
    await ok('set', 'CNT-0001', 'fonts.title=wenkai', 'fonts.body=kuaile', 'colors.accent=#FF7A1A');
    let t = await ok('reset', 'CNT-0001', 'fonts.title', 'colors');
    assert.deepEqual([t.style, t.overrides], ['STY-0001', { fonts: { body: 'kuaile' } }]);
    t = await ok('reset', 'CNT-0001', 'fonts.body');
    assert.deepEqual(t.overrides, {});
    await ok('set', 'CNT-0001', 'fonts.title=wenkai', 'colors.accent=#FF7A1A');
    t = await ok('reset', 'CNT-0001');
    assert.deepEqual([t.style, t.overrides], ['STY-0001', {}]);
    assert.deepEqual(readJson('operations/styles/STY-0001.json').overrides, {});
    // 没有覆盖可去：什么都不建
    const before = calls().length;
    assert.deepEqual((await ok('reset', 'CNT-0002')).style, 'clean');
    assert.equal(calls().length, before, '没调 vc-render');
    assert.equal((await theme('reset', 'CNT-0001', 'fonts.title=1')).code, 2);
  });

  test('专家模式、已经有专家工程的视频改 data/media/<CNT>/studio/theme.json，不建 STY；工程里还没有 theme.json 时按现在的风格建出来', async () => {
    vcOk(ws, 'content', 'set', 'CNT-0001', '--style', 'knowledge', '--mode', 'expert');
    mkdirSync(join(ws, 'data/media/CNT-0001/studio'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/studio/project.json'), JSON.stringify({ kit: '0.1.0', from: 'blank', composition: 'Main' }));
    let t = await ok('show', 'CNT-0001');
    assert.deepEqual({ ...t, resolved: undefined }, { target: 'CNT-0001', mode: 'expert', style: null, from: 'studio', name: '三分钟讲清获客的主题', base: 'knowledge', overrides: {}, resolved: undefined });
    assert.equal(t.resolved.fonts.title, 'serif');
    t = await ok('set', 'CNT-0001', 'fonts.title=wenkai');
    assert.deepEqual(t, { target: 'CNT-0001', mode: 'expert', style: null, from: 'studio', file: 'data/media/CNT-0001/studio/theme.json', name: '三分钟讲清获客的主题', base: 'knowledge', overrides: { fonts: { title: 'wenkai' } } });
    assert.deepEqual(readJson('data/media/CNT-0001/studio/theme.json'), { name: '三分钟讲清获客的主题', base: 'knowledge', overrides: { fonts: { title: 'wenkai' } } });
    // 工程自己的 theme.json（vc-studio new 写的）：照它改，名字不动
    writeFileSync(join(ws, 'data/media/CNT-0001/studio/theme.json'), JSON.stringify({ name: '工程主题', base: 'variety', overrides: { colors: { accent: '#000000' } } }));
    t = await ok('set', 'CNT-0001', 'captions.fontSize=80');
    assert.deepEqual([t.name, t.base, t.overrides], ['工程主题', 'variety', { colors: { accent: '#000000' }, captions: { fontSize: 80 } }]);
    assert.equal((await ok('show', 'CNT-0001')).resolved.captions.fontSize, 80);
    assert.equal(vcOk(ws, 'style', 'list').length, 4, '没建 STY');
    assert.equal(vcOk(ws, 'style', 'resolve', 'CNT-0001').style, 'knowledge', '快速模式的风格没动');
    const out = await theme('show', 'CNT-0001');
    assert.equal(out.stdout.split('\n')[0], 'CNT-0001 的主题：专家模式，data/media/CNT-0001/studio/theme.json；基于 variety');
  });

  test('专家模式但还没有专家工程（先切了专家、还没到剪辑）：照快速模式改专属主题 STY、同步 props 的 style，不建 studio/；之后 vc-studio new --from props 能正常建', async () => {
    vcOk(ws, 'content', 'set', 'CNT-0001', '--style', 'knowledge', '--mode', 'expert');
    mkdirSync(join(ws, 'data/media/CNT-0001/edit'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/edit/props.json'), JSON.stringify({ aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题', style: 'knowledge' }));
    let t = await ok('show', 'CNT-0001');
    assert.deepEqual([t.mode, t.style, t.from], ['fast', 'knowledge', 'content'], '主题还在风格里');
    t = await ok('set', 'CNT-0001', 'fonts.title=wenkai');
    assert.deepEqual([t.mode, t.style, t.from, t.overrides], ['fast', 'STY-0001', 'content', { fonts: { title: 'wenkai' } }]);
    assert.deepEqual(readJson('operations/styles/STY-0001.json'), { name: '三分钟讲清获客的主题', base: 'knowledge', overrides: { fonts: { title: 'wenkai' } } });
    assert.equal(readJson('data/media/CNT-0001/edit/props.json').style, 'STY-0001', 'props 的 style 跟着改（vc-studio new 按它取主题）');
    assert.equal(existsSync(join(ws, 'data/media/CNT-0001/studio')), false, '没建 studio/');
    assert.equal(vcOk(ws, 'content', 'show', 'CNT-0001').mode, 'expert', '模式没动');
    // IP 的主题改了：没单独设风格的、还没有工程的专家模式视频，props 也跟着改
    vcOk(ws, 'content', 'set', 'CNT-0002', '--mode', 'expert');
    mkdirSync(join(ws, 'data/media/CNT-0002/edit'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0002/edit/props.json'), JSON.stringify({ aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题' }));
    const ipChanged = await ok('set', 'IP-0001', 'colors.accent=#FF7A1A');
    assert.deepEqual(ipChanged.updatedProps, ['data/media/CNT-0002/edit/props.json']);
    // 建工程：假的 vc-studio new（同真的，studio/ 目录在就当已经有工程）看到没有 studio/，正常建；之后主题改在工程里
    assert.match(vc(ws, ['content', 'show', 'CNT-0001']).stdout, /还没有专家工程/);
    const created = spawnSync(join(bin, 'vc-studio'), ['new', 'CNT-0001', '--from', 'props'], { cwd: ws, env: { ...process.env, ...kitEnv, VC_WORKSPACE: ws }, encoding: 'utf8' });
    assert.equal(created.status, 0, created.stderr);
    t = await ok('show', 'CNT-0001');
    assert.deepEqual([t.mode, t.style, t.from, t.file], ['expert', null, 'studio', 'data/media/CNT-0001/studio/theme.json']);
  });

  test('save：把现在的主题存成新的客户模板，目标自己的主题不变', async () => {
    await ok('set', 'CNT-0001', 'fonts.title=wenkai');
    const out = await theme('save', 'CNT-0001', '--name', '王总口播');
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(out.json, { id: 'STY-0002', name: '王总口播', base: 'clean', file: 'operations/styles/STY-0002.json' });
    assert.deepEqual(readJson('operations/styles/STY-0002.json'), { name: '王总口播', base: 'clean', overrides: { fonts: { title: 'wenkai' } } });
    assert.equal(vcOk(ws, 'style', 'show', 'STY-0002').source, '存自 CNT-0001 的主题');
    assert.equal((await ok('show', 'CNT-0001')).style, 'STY-0001');
    // 别的视频直接用
    vcOk(ws, 'content', 'set', 'CNT-0002', '--style', 'STY-0002');
    assert.equal((await ok('show', 'CNT-0002')).name, '王总口播');
    assert.equal((await theme('save', 'CNT-0001')).stderr, '缺少 --name\n');
  });

  test('fonts：字体库加预览图 data/media/_styles/fonts.jpg；预览图没出成只提醒', async () => {
    let out = await theme('fonts');
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.json.preview, 'data/media/_styles/fonts.jpg');
    assert.ok(existsSync(join(ws, 'data/media/_styles/fonts.jpg')));
    assert.deepEqual(out.json.fonts[0], { id: 'sans', name: '字体 sans', use: ['title', 'body', 'label'], license: 'OFL-1.1', available: true });
    assert.equal(out.stdout.split('\n')[0], 'sans      字体 sans  title、body、label  OFL-1.1');
    assert.deepEqual(calls().map((c) => c.argv), [['--list-fonts'], ['--font-sheet', '--out', join(ws, 'data/media/_styles/fonts.jpg')]]);
    out = await vcAsync(ws, ['theme', 'fonts'], { env: { ...kitEnv, VC_FAKE_FONTS_MISSING: 'wenkai', VC_FAKE_SHEET_FAIL: '1' } });
    assert.equal(out.code, 0);
    assert.equal(out.json.preview, null);
    assert.match(out.stderr, /^注意：字体预览图没出成：vc-render --font-sheet 失败：.*Chrome 起不来/);
    assert.match(out.stdout, /wenkai .*缺字体文件/);
  });

  test('vc-render --check-style 的报错拆成字段', () => {
    assert.deepEqual(
      parseCheckErrors('vc-render：失败：风格文件 /tmp/x.json 不对：\n  overrides.fonts.title：无效选项（现在是 "x"）\n  overrides：要是一个对象 {…}\n  name：要有名字\n'),
      [
        { field: 'fonts.title', reason: '无效选项（现在是 "x"）' },
        { field: '', reason: '要是一个对象 {…}' },
        { field: 'name', reason: '要有名字' },
      ],
    );
    assert.deepEqual(parseCheckErrors('vc-render：失败：找不到风格文件 /tmp/x.json\n'), [{ field: '', reason: '找不到风格文件 /tmp/x.json' }]);
  });
});

describe('/api/themes、/api/fonts、content.mode', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let r: Started;
  let bin: string;
  beforeEach(async () => {
    env = makeWorkspace();
    bin = join(env.ws, '..', 'bin');
    mkdirSync(bin);
    for (const name of ['vc-render', 'vc-studio']) symlinkSync(join(KIT, name), join(bin, name));
    vcOk(env.ws, 'ip', 'add', '--name', '王总');
    vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客', '--ip', 'IP-0001');
    r = await startRunner(testConfig(env.ws, env.claudeDir, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }), { scanMs: 0 });
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });
  const patch = (target: string, body: unknown) => r.api(`/api/themes/${target}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  test('GET /api/themes/:target 同 vc theme show（带 resolved）；PATCH 改完返回新的；失败 400 带每个字段', async () => {
    let t = await r.json('/api/themes/CNT-0001');
    assert.deepEqual([t.target, t.mode, t.style, t.from, t.base, t.overrides], ['CNT-0001', 'fast', 'clean', 'default', 'clean', {}]);
    assert.equal(t.resolved.colors.accent, '#FFD400');
    // 接口给的值是 JSON：数字、布尔原样；字符串也按 schema 解析
    let res = await patch('CNT-0001', { set: { 'fonts.title': 'wenkai', 'colors.accent': '#FF7A1A', 'captions.fontSize': '72', 'captions.reveal': true } });
    assert.equal(res.status, 200);
    t = await res.json();
    assert.deepEqual([t.style, t.from, t.overrides], ['STY-0001', 'content', { fonts: { title: 'wenkai' }, colors: { accent: '#FF7A1A' }, captions: { fontSize: 72, reveal: true } }]);
    assert.equal(t.resolved.fonts.title, 'wenkai');
    res = await patch('CNT-0001', { reset: ['captions'], set: { 'fonts.body': 'kuaile' } });
    t = await res.json();
    assert.deepEqual(t.overrides, { fonts: { title: 'wenkai', body: 'kuaile' }, colors: { accent: '#FF7A1A' } });
    assert.deepEqual(((await (await patch('CNT-0001', { reset: true })).json()) as any).overrides, {});

    res = await patch('CNT-0001', { set: { 'fonts.title': 'nosuch', 'captions.fontSize': 'big' } });
    assert.equal(res.status, 400);
    const body = (await res.json()) as any;
    assert.deepEqual(body.fields, [{ field: 'captions.fontSize', reason: '要写数字（现在是 "big"）' }]);
    assert.match(body.error, /^主题没改：\n {2}captions\.fontSize：要写数字/);
    res = await patch('CNT-0001', { set: { 'fonts.title': 'nosuch', 'captions.fontSize': 999 } });
    assert.deepEqual(
      ((await res.json()) as any).fields.map((f: any) => f.field),
      ['fonts.title', 'captions.fontSize'],
    );
    for (const [b, why] of [
      [{}, /没有要改的/],
      [{ set: [] }, /set 要是/],
      [{ reset: 'fonts.title' }, /reset 要是字段名列表/],
    ] as [unknown, RegExp][]) {
      res = await patch('CNT-0001', b);
      assert.equal(res.status, 400);
      assert.match(((await res.json()) as any).error, why);
    }
    assert.equal((await r.api('/api/themes/CNT-0404')).status, 404);
    assert.equal((await r.api('/api/themes/STY-0001')).status, 404);
    assert.equal((await r.api('/api/themes/IP-0001')).status, 200);
    assert.equal((await r.api('/api/themes/CNT-0001', { method: 'DELETE' })).status, 405);
    assert.equal((await r.api('/api/themes/CNT-0001', { auth: false })).status, 401);
  });

  test('PATCH 挨着发两次：第二次在第一次建好的专属主题上改，不会建两个', async () => {
    const [a, b] = await Promise.all([patch('IP-0001', { set: { 'fonts.title': 'wenkai' } }), patch('IP-0001', { set: { 'colors.accent': '#3DD6C6' } })]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    const t = await r.json('/api/themes/IP-0001');
    assert.deepEqual([t.style, t.overrides], ['STY-0001', { fonts: { title: 'wenkai' }, colors: { accent: '#3DD6C6' } }]);
    assert.equal((await r.json('/api/styles')).length, 5);
  });

  test('GET /api/fonts：字体库，每项带 preview（还没有预览图就在后台出一张）', async () => {
    let list = await r.json('/api/fonts');
    assert.equal(list.length, 8);
    assert.deepEqual(list[2], { id: 'wenkai', name: '字体 wenkai', use: ['title', 'body', 'label'], license: 'OFL-1.1', available: true });
    const until = Date.now() + 5000;
    while (!existsSync(join(env.ws, 'data/media/_styles/fonts.jpg')) && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
    list = await r.json('/api/fonts');
    assert.ok(list.every((f: any) => f.preview === 'data/media/_styles/fonts.jpg'));
    assert.equal((await r.api('/api/files/data/media/_styles/fonts.jpg')).status, 200);
  });

  test('GET /api/contents、/api/contents/<CNT> 带 mode', async () => {
    assert.equal((await r.json('/api/contents'))[0].mode, 'fast');
    vcOk(env.ws, 'content', 'set', 'CNT-0001', '--mode', 'expert');
    assert.equal((await r.json('/api/contents'))[0].mode, 'expert');
    assert.equal((await r.json('/api/contents/CNT-0001')).mode, 'expert');
  });
});
