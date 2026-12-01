// 风格：内置风格合法且互相不同、风格文件校验和深合并、STY-XXXX 读取、--check-style／--print-style／--print-style-schema。
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, describe, test} from 'node:test';
import {StyleError, resolveStyle} from '../cli/styles.ts';
import {
  BUILTIN_STYLE_IDS,
  builtinStyle,
  deepMerge,
  parseStyleFile,
  styleFieldPaths,
  styleJsonSchema,
  styleSchema,
} from '../src/style.ts';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const BIN = path.join(PKG, 'bin', 'vc-render');

const run = (args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(BIN, args, {env: {...process.env, ...env}, encoding: 'utf8'});
  return {code: r.status, stdout: r.stdout, stderr: r.stderr};
};

describe('内置风格', () => {
  test('四种都符合 schema', () => {
    for (const id of BUILTIN_STYLE_IDS) {
      const result = styleSchema.safeParse(builtinStyle(id));
      assert.equal(result.success, true, `${id}：${JSON.stringify(result.error?.issues.slice(0, 3))}`);
    }
  });

  test('四种在字幕、标题条、强调大字、字卡上各不相同', () => {
    const styles = BUILTIN_STYLE_IDS.map(builtinStyle);
    const distinct = (pick: (s: ReturnType<typeof builtinStyle>) => unknown) => new Set(styles.map((s) => JSON.stringify(pick(s)))).size;
    assert.equal(distinct((s) => s.name), 4);
    assert.equal(distinct((s) => s.colors.accent), 4);
    assert.equal(distinct((s) => [s.captions.background.type, s.captions.stroke.width, s.captions.fontWeight]), 4);
    assert.equal(distinct((s) => [s.title.bar.style, s.title.background.type]), 4);
    assert.equal(distinct((s) => [s.pop.look, s.pop.background]), 4);
    assert.equal(distinct((s) => [s.cards.background, s.cards.header, s.cards.bullet]), 4);
    assert.equal(distinct((s) => s.inserts.transition.type), 4);
  });

  test('风格特征', () => {
    const k = builtinStyle('knowledge');
    assert.equal(k.cards.header, 'band');
    assert.equal(k.captions.background.type, 'box');
    assert.equal(k.title.bar.style, 'tab');
    const v = builtinStyle('variety');
    assert.equal(v.pop.look, 'flower');
    assert.ok(v.motion.shake > 0 && v.motion.punchZoom > 0 && v.motion.intensity > 1);
    assert.ok(v.captions.outline.width > 0);
    const b = builtinStyle('business');
    assert.equal(b.captions.background.type, 'bar');
    assert.equal(b.fonts.title, 'serif');
    assert.ok(b.captions.fontWeight <= 500);
    assert.equal(b.motion.shake, 0);
    assert.ok(['fade', 'rise'].includes(b.pop.enter.type));
  });

  test('新加的版式、声音、调色不改变已有成片：自动音效关着，调色原样，强调大字不叠排，字幕整页出', () => {
    for (const id of BUILTIN_STYLE_IDS) {
      const s = builtinStyle(id);
      assert.ok(Object.values(s.audio.sfx).every((v) => v === 'none'), id);
      assert.deepEqual(s.grade, {brightness: 1, contrast: 1, saturation: 1, vignette: 0, tint: 'transparent', tintOpacity: 0}, id);
      assert.equal(s.pop.placement, 'free', id);
      assert.equal(s.captions.reveal.type, 'page', id);
      assert.equal(s.inserts.pip.frame, 'border', id);
    }
  });

  test('版式、标注、声音的取值范围', () => {
    const result = parseStyleFile({
      name: '坏的',
      base: 'clean',
      overrides: {
        stage: {avatar: {size: 1000, shape: 'star'}, background: {type: 'stripes'}},
        audio: {sfx: {pop: 'boom'}},
        fonts: {label: 'comic'},
        grade: {brightness: 3},
      },
    });
    assert.equal(result.ok, false);
    const text = result.ok ? '' : result.errors.join('\n');
    assert.match(text, /^overrides\.stage\.avatar\.size：数值过大.*（现在是 1000）$/m);
    assert.match(text, /^overrides\.stage\.avatar\.shape：/m);
    assert.match(text, /^overrides\.stage\.background\.type：/m);
    assert.match(text, /^overrides\.audio\.sfx\.pop：.*（现在是 "boom"）$/m);
    assert.match(text, /^overrides\.fonts\.label：/m);
    assert.match(text, /^overrides\.grade\.brightness：数值过大/m);
  });

  test('拿到的是副本，改了不影响下次', () => {
    builtinStyle('clean').captions.fontSize = 40;
    assert.equal(builtinStyle('clean').captions.fontSize, 76);
  });
});

describe('风格文件', () => {
  test('deepMerge：对象逐层合并，数组和标量直接替换，不碰原型', () => {
    assert.deepEqual(deepMerge({a: {b: 1, c: 2}, d: [1, 2]}, {a: {c: 3}, d: [9]}), {a: {b: 1, c: 3}, d: [9]});
    const merged = deepMerge({}, JSON.parse('{"__proto__": {"polluted": true}}')) as Record<string, unknown>;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(merged.polluted, undefined);
  });

  test('overrides 合并到 base 上，name 用文件里的', () => {
    const result = parseStyleFile({
      name: '财税干货（仿某对标号）',
      base: 'knowledge',
      overrides: {colors: {accent: '#0F766E'}, captions: {fontSize: 64, background: {opacity: 0.9}}},
    });
    assert.ok(result.ok);
    const base = builtinStyle('knowledge');
    assert.equal(result.spec.name, '财税干货（仿某对标号）');
    assert.equal(result.spec.colors.accent, '#0F766E');
    assert.equal(result.spec.colors.accent2, base.colors.accent2);
    assert.equal(result.spec.captions.fontSize, 64);
    assert.equal(result.spec.captions.background.opacity, 0.9);
    assert.equal(result.spec.captions.background.type, 'box');
    assert.deepEqual(result.spec.cards, base.cards);
  });

  test('没有 overrides 也行；名字可以是任意中文', () => {
    const result = parseStyleFile({name: '王总·制造业观察（2026 版）', base: 'business'});
    assert.ok(result.ok);
    assert.equal(result.spec.name, '王总·制造业观察（2026 版）');
  });

  test('报错指出字段、原因和现在的值', () => {
    const result = parseStyleFile({
      name: '坏的',
      base: 'knowledge',
      overrides: {caption: {color: 'red'}, captions: {color: 'red-ish', y: 1700, foo: 1}, pop: {look: 'sticker'}, cards: {fontWeight: 650}},
    });
    assert.equal(result.ok, false);
    const text = result.ok ? '' : result.errors.join('\n');
    assert.match(text, /^overrides\.captions\.color：不是颜色.*（现在是 "red-ish"）$/m);
    assert.match(text, /^overrides\.captions\.y：数值过大.*1480（现在是 1700）$/m);
    assert.match(text, /^overrides\.captions：没有这个字段 "foo"/m);
    assert.match(text, /^overrides：没有这个字段 "caption"/m);
    assert.match(text, /^overrides\.pop\.look：.*（现在是 "sticker"）$/m);
    assert.match(text, /^overrides\.cards：没有这个字段 "fontWeight"/m);
  });

  test('文件本身不对', () => {
    const result = parseStyleFile({name: '', base: 'fancy', overrides: 3, extra: 1});
    assert.equal(result.ok, false);
    const text = result.ok ? '' : result.errors.join('\n');
    assert.match(text, /^name：/m);
    assert.match(text, /^base：要是内置风格之一：clean、knowledge、variety、business（现在是 "fancy"）$/m);
    assert.match(text, /^overrides：要是一个对象/m);
    assert.match(text, /没有这个字段 "extra"/);
  });
});

describe('STY-XXXX 读取', () => {
  let ws = '';
  before(async () => {
    ws = await mkdtemp(path.join(os.tmpdir(), 'vc-style-ws-'));
    await mkdir(path.join(ws, 'operations', 'styles'), {recursive: true});
    await writeFile(
      path.join(ws, 'operations', 'styles', 'STY-0001.json'),
      JSON.stringify({name: '我的模板', base: 'variety', overrides: {colors: {accent: '#00A86B'}, motion: {shake: 0}}}),
    );
    await writeFile(path.join(ws, 'operations', 'styles', 'STY-0002.json'), '{"name": "坏', 'utf8');
    await writeFile(
      path.join(ws, 'operations', 'styles', 'STY-0003.json'),
      JSON.stringify({name: '字段错', base: 'clean', overrides: {captions: {fontSize: 10}}}),
    );
  });
  after(() => rm(ws, {recursive: true, force: true}));

  test('内置编号和缺省', async () => {
    assert.equal((await resolveStyle(undefined, ws)).id, 'clean');
    const k = await resolveStyle('knowledge', ws);
    assert.equal(k.kind, 'builtin');
    assert.equal(k.name, '知识卡片');
  });

  test('从 operations/styles/ 读并合并', async () => {
    const style = await resolveStyle('STY-0001', ws);
    assert.equal(style.kind, 'custom');
    assert.equal(style.id, 'STY-0001');
    assert.equal(style.base, 'variety');
    assert.equal(style.file, path.join(ws, 'operations', 'styles', 'STY-0001.json'));
    assert.equal(style.spec.colors.accent, '#00A86B');
    assert.equal(style.spec.motion.shake, 0);
    assert.equal(style.spec.pop.look, 'flower');
  });

  test('读不到、不是 JSON、字段不对、编号不对', async () => {
    await assert.rejects(resolveStyle('STY-0009', ws), (e: Error) => e instanceof StyleError && /找不到风格文件 .*STY-0009\.json/.test(e.message));
    await assert.rejects(resolveStyle('STY-0002', ws), /不是合法 JSON/);
    await assert.rejects(resolveStyle('STY-0003', ws), /overrides\.captions\.fontSize：数值过小.*（现在是 10）/);
    await assert.rejects(resolveStyle('fancy', ws), /风格编号不对：fancy/);
  });

  test('VC_WORKSPACE 决定去哪读', async () => {
    const saved = process.env.VC_WORKSPACE;
    process.env.VC_WORKSPACE = ws;
    try {
      assert.equal((await resolveStyle('STY-0001')).spec.colors.accent, '#00A86B');
    } finally {
      if (saved === undefined) delete process.env.VC_WORKSPACE;
      else process.env.VC_WORKSPACE = saved;
    }
  });

  describe('命令行', () => {
    test('--check-style：通过退出码 0，不过退出码 1、stderr 逐条说明', () => {
      const ok = run(['--check-style', path.join(ws, 'operations', 'styles', 'STY-0001.json')]);
      assert.equal(ok.code, 0, ok.stderr);
      assert.deepEqual(JSON.parse(ok.stdout.trim().split('\n').at(-1)!), {ok: true, name: '我的模板', base: 'variety'});
      const bad = run(['--check-style', path.join(ws, 'operations', 'styles', 'STY-0003.json')]);
      assert.equal(bad.code, 1);
      assert.match(bad.stderr, /overrides\.captions\.fontSize：数值过小/);
      assert.equal(bad.stdout, '');
      const missing = run(['--check-style', path.join(ws, 'nope.json')]);
      assert.equal(missing.code, 1);
      assert.match(missing.stderr, /找不到风格文件/);
    });

    test('--print-style：内置和 STY-XXXX 都输出完整风格', () => {
      const clean = run(['--print-style', 'clean']);
      assert.equal(clean.code, 0, clean.stderr);
      const out = JSON.parse(clean.stdout.trim().split('\n').at(-1)!);
      assert.equal(out.id, 'clean');
      assert.equal(out.kind, 'builtin');
      assert.deepEqual(out.style, builtinStyle('clean'));
      const custom = run(['--print-style', 'STY-0001'], {VC_WORKSPACE: ws});
      assert.equal(custom.code, 0, custom.stderr);
      const sty = JSON.parse(custom.stdout.trim().split('\n').at(-1)!);
      assert.equal(sty.base, 'variety');
      assert.equal(sty.style.colors.accent, '#00A86B');
      assert.equal(run(['--print-style', 'STY-0404'], {VC_WORKSPACE: ws}).code, 1);
    });

    test('--print-style-schema：带说明和取值范围', () => {
      const r = run(['--print-style-schema']);
      assert.equal(r.code, 0, r.stderr);
      const schema = JSON.parse(r.stdout);
      const fontSize = schema.properties.captions.properties.fontSize;
      assert.equal(fontSize.minimum, 40);
      assert.equal(fontSize.maximum, 96);
      assert.match(fontSize.description, /字号/);
      assert.deepEqual(schema.properties.pop.properties.look.enum, ['box', 'flower', 'line']);
      assert.deepEqual(schema, JSON.parse(JSON.stringify(styleJsonSchema())));
    });

    test('--preview 参数检查', () => {
      assert.equal(run(['--preview', '--style', 'clean', '--out', 'x.jpg', '--at-ms', '100']).code, 2);
      assert.equal(run(['--preview', '--out', 'x.jpg']).code, 2);
      assert.equal(run(['--preview', '--style', 'clean', '--out', 'x.png']).code, 2);
      assert.equal(run(['--props', 'p.json', '--assets', '.', '--out', 'o.mp4', '--style', 'clean']).code, 2);
      assert.equal(run(['--check-style', 'a.json', '--print-style', 'clean']).code, 2);
    });
  });
});

describe('README', () => {
  test('写到了风格的每个字段', async () => {
    const readme = await readFile(path.join(PKG, 'README.md'), 'utf8');
    // 入场动画、描边这类通用写法只写到上一级（如 captions.enter），子字段在“通用写法”里统一说明
    const documented = (field: string) => {
      const parent = field.split('.').slice(0, -1).join('.');
      const shared = ['enter', 'stroke', 'outline', 'border'].includes(parent.split('.').at(-1) ?? '');
      return readme.includes(`\`${field}\``) || (shared && readme.includes(`\`${parent}\``));
    };
    const missing = styleFieldPaths().filter((field) => !documented(field));
    assert.deepEqual(missing, []);
  });
});
