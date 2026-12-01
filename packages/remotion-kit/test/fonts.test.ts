// 字体库：fonts.json 和 src/font-catalog.ts 一致、授权文本齐、风格 schema 认字体库编号、CSS font-family、
// 下载脚本从 npm 包里取文件、--list-fonts。
import assert from 'node:assert/strict';
import {execFile, spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile, mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {gunzipSync} from 'node:zlib';
import {describe, test} from 'node:test';
import {listFonts, missingFonts, readFontRecords} from '../cli/fonts.ts';
import {extractFromTar} from '../scripts/fetch-fonts.ts';
import {FONT_CATALOG, FONT_IDS, LABEL_FONT_IDS, fontFamilyOf, isFontId} from '../src/font-catalog.ts';
import {kitFontIds} from '../src/fonts.ts';
import {styleFontIds} from '../src/look.ts';
import {BUILTIN_STYLE_IDS, builtinStyle, parseStyleFile, styleJsonSchema} from '../src/style.ts';

const PKG = fileURLToPath(new URL('..', import.meta.url));

describe('字体库登记', () => {
  test('fonts.json 和 font-catalog.ts 一一对上（顺序、名字、family、文件、用途）', async () => {
    const records = await readFontRecords();
    assert.deepEqual(
      records.map((r) => r.id),
      [...FONT_IDS],
    );
    for (const record of records) {
      const info = FONT_CATALOG[record.id as keyof typeof FONT_CATALOG];
      assert.equal(record.name, info.name, record.id);
      assert.equal(record.family, info.family, record.id);
      assert.equal(record.file, info.file, record.id);
      assert.equal(record.use, info.use, record.id);
    }
  });

  test('每款都是 OFL，有 sha256、大小、国内镜像或 GitHub 来源和授权文本', async () => {
    for (const record of await readFontRecords()) {
      assert.equal(record.license, 'OFL-1.1');
      assert.match(record.sha256, /^[0-9a-f]{64}$/);
      assert.ok(Number.isInteger(record.bytes) && record.bytes > 100_000, record.id);
      assert.match(record.source, /^https:\/\/(registry\.npmmirror\.com|github\.com|raw\.githubusercontent\.com)\//);
      assert.match(record.file, /\.(woff2|ttf|otf)$/);
      const license = await readFile(path.join(PKG, 'fonts', 'licenses', `${record.id}.txt`), 'utf8');
      assert.match(license, /Open Font License/, record.id);
    }
  });

  test('fonts/files/ 不进 Git，授权文本进', async () => {
    const rules = (await readFile(path.join(PKG, '.gitignore'), 'utf8')).split('\n').filter((line) => line && !line.startsWith('#'));
    assert.ok(rules.includes('fonts/files/*'));
    assert.ok(!rules.some((line) => line.includes('licenses') || line === 'fonts/' || line === 'fonts'));
  });
});

describe('fontFamilyOf', () => {
  test('字体库的字体在前，后面是退回的系统字体', () => {
    assert.match(fontFamilyOf('kuaile'), /^"ZCOOL KuaiLe", "PingFang SC".*sans-serif$/);
    assert.match(fontFamilyOf('serif'), /^"Source Han Serif SC", "Songti SC".*serif$/);
    assert.match(fontFamilyOf('mashan'), /^"Ma Shan Zheng", "Kaiti SC"/);
  });

  test('mono 是系统等宽字体；认不出的按黑体', () => {
    assert.match(fontFamilyOf('mono'), /Menlo.*monospace$/);
    assert.equal(fontFamilyOf('nope'), fontFamilyOf('sans'));
  });

  test('kitFontIds 只留字体库编号，按字体库顺序去重', () => {
    assert.deepEqual(kitFontIds(['mono', 'kuaile', undefined, 'sans', 'kuaile', null]), ['sans', 'kuaile']);
    assert.equal(isFontId('mono'), false);
    assert.deepEqual([...LABEL_FONT_IDS].at(-1), 'mono');
  });
});

describe('风格的字体', () => {
  test('title、body 可以写字体库任一编号，label 还可以写 mono', () => {
    for (const id of FONT_IDS) {
      const result = parseStyleFile({name: '换字体', base: 'clean', overrides: {fonts: {title: id, body: id, label: id}}});
      assert.equal(result.ok, true, id);
    }
    assert.equal(parseStyleFile({name: 'x', base: 'clean', overrides: {fonts: {label: 'mono'}}}).ok, true);
    const bad = parseStyleFile({name: 'x', base: 'clean', overrides: {fonts: {title: 'mono'}}});
    assert.equal(bad.ok, false);
    assert.match((bad as {errors: string[]}).errors.join('\n'), /overrides\.fonts\.title/);
  });

  test('老的风格文件（sans、serif）照样能用', () => {
    const result = parseStyleFile({name: '老模板', base: 'business', overrides: {fonts: {title: 'serif', body: 'sans', label: 'serif'}}});
    assert.equal(result.ok, true);
  });

  test('schema 说明里列出字体库', () => {
    const schema = JSON.stringify(styleJsonSchema());
    assert.match(schema, /kuaile 站酷快乐体/);
    assert.match(schema, /mono 等宽/);
  });

  test('styleFontIds 只列实际用到的（原文摘录卡另加 quote.font）', () => {
    const style = builtinStyle('business');
    assert.deepEqual(styleFontIds(style), ['serif', 'sans', 'serif']);
    assert.deepEqual(styleFontIds({...style, quote: {...style.quote, font: 'wenkai'}}, {quote: true}), ['serif', 'sans', 'serif', 'wenkai']);
    for (const id of BUILTIN_STYLE_IDS) assert.ok(FONT_IDS.includes(builtinStyle(id).quote.font));
  });
});

describe('下载脚本和文件检查', () => {
  test('extractFromTar 从 npm 包（tgz）里取出一个文件', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vc-fonts-'));
    try {
      await mkdir(path.join(dir, 'package', '400Regular'), {recursive: true});
      await writeFile(path.join(dir, 'package', 'README.md'), '说明');
      await writeFile(path.join(dir, 'package', '400Regular', 'A.ttf'), Buffer.alloc(1500, 7));
      await promisify(execFile)('tar', ['-czf', path.join(dir, 'p.tgz'), '-C', dir, 'package']);
      const tar = gunzipSync(await readFile(path.join(dir, 'p.tgz')));
      const file = extractFromTar(tar, 'package/400Regular/A.ttf');
      assert.equal(file?.length, 1500);
      assert.equal(file?.[0], 7);
      assert.equal(extractFromTar(tar, 'package/没有.ttf'), null);
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  });

  test('--list-fonts：[{id, name, use, license, available}]', async () => {
    const run = spawnSync(path.join(PKG, 'bin', 'vc-render'), ['--list-fonts'], {encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    const list = JSON.parse(run.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>[];
    assert.deepEqual(
      list.map((f) => f.id),
      [...FONT_IDS],
    );
    for (const font of list) {
      assert.deepEqual(Object.keys(font).sort(), ['available', 'id', 'license', 'name', 'use']);
      assert.equal(typeof font.available, 'boolean');
    }
    assert.deepEqual(await listFonts(), list);
  });

  test('missingFonts 只看字体库编号（mono 不算）', async () => {
    const all = await listFonts();
    const missing = await missingFonts(['mono', 'sans', 'kuaile']);
    assert.deepEqual(
      missing.map((r) => r.id),
      all.filter((f) => ['sans', 'kuaile'].includes(f.id) && !f.available).map((f) => f.id),
    );
  });
});
