// vc-studio（专家工程）的纯逻辑：场景代码生成、品牌色并进主题、桥接认选中、规矩检查、版本、老工程主题、元件 schema、
// --from props 展开（要 ffmpeg 造素材，没有就跳过）。真起 Studio、出帧比对、出片、点选在 test/studio.smoke.ts。
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, test} from 'node:test';
import {COMMON_PROPS, ELEMENT_CATALOG, FONT_IDS} from '../elements/catalog.ts';
import {builtinStyle, parseStyleFile} from '../src/style.ts';
import {familyToFontId, readLegacyTheme} from '../studio/adopt.ts';
import {describeSelection, parseSelection, tagAt} from '../studio/bridge.ts';
import {checkFile, reportProblems, runCheck} from '../studio/check.ts';
import {attribute, literal, printCall} from '../studio/codegen.ts';
import {elementDocs, formatElementDocs} from '../studio/elements.ts';
import {TEXT_COLOR_FIELDS, expandProps, foldBrand, readProps} from '../studio/expand.ts';
import {compileForNode} from '../studio/kit-modules.ts';
import {BRIDGE_IMPORT, KIT_ROOT, ensureBridgeImport, ensureLinks, indexSource, projectPaths, type ProjectJson} from '../studio/project.ts';
import {listVersions, parseVersion, restore, snapshot} from '../studio/versions.ts';
import {kitWebpackOverride} from '../studio/webpack.ts';
import {makeFixtures} from './fixtures.ts';

const require = (await import('node:module')).createRequire(import.meta.url);
const tagLoader = require('../studio/tag-loader.cjs') as (this: {getOptions: () => {root: string}; resourcePath: string}, source: string) => string;

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], {stdio: 'ignore'});
    execFileSync('ffprobe', ['-version'], {stdio: 'ignore'});
    return true;
  } catch {
    return false;
  }
})();

let tmp = '';
before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'vc-studio-test-'));
});
after(async () => {
  await rm(tmp, {recursive: true, force: true});
});

const project = (from: ProjectJson['from'] = 'props'): ProjectJson => ({kit: '0.1.0', remotion: '4.0.539', from, composition: 'Main', createdAt: ''});

// 建一个最小的工作区和工程目录，返回 Paths
const makeProject = async (name: string, files: Record<string, string>) => {
  const ws = path.join(tmp, name);
  const p = projectPaths('CNT-0001', ws);
  await mkdir(path.join(p.content, 'edit', 'cut'), {recursive: true});
  await writeFile(path.join(p.content, 'edit', 'cut', 'a-roll.mp4'), 'x');
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(p.project, rel);
    await mkdir(path.dirname(full), {recursive: true});
    await writeFile(full, text);
  }
  return p;
};

describe('场景代码生成', () => {
  test('字面量：字符串单引号、对象键不加引号、数字最多三位小数', () => {
    assert.equal(literal({startMs: 3600, mode: 'avatar', 'x-y': 1, skip: undefined}), "{startMs: 3600, mode: 'avatar', 'x-y': 1}");
    assert.equal(literal(["它's", 1 / 3, null, true]), "['它\\'s', 0.333, null, true]");
  });

  test('JSX 属性：普通字符串写成 name="…"，带引号、花括号的写成表达式', () => {
    assert.equal(attribute('name', '字卡：开头定生死'), 'name="字卡：开头定生死"');
    assert.equal(attribute('text', '他说"好"'), `text={'他说"好"'}`);
    assert.equal(attribute('from', 120), 'from={120}');
    assert.equal(attribute('area', {top: 628, bottom: 1160.8}), 'area={{top: 628, bottom: 1160.8}}');
  });

  test('一个元件一处调用，太长就一行一个属性', () => {
    assert.equal(printCall({tag: 'Pop', props: [['from', 1], ['text', '开头三秒'], ['y', undefined]]}, '  '), '  <Pop from={1} text="开头三秒" />');
    const long = printCall({tag: 'Card', comment: '字卡', props: [['name', '字卡'], ['items', Array.from({length: 8}, (_, i) => `第 ${i} 条要点写得长一点`)]]}, '');
    assert.match(long, /^\{\/\* 字卡 \*\/\}\n<Card\n  name="字卡"\n  items=\{\[/);
  });
});

describe('品牌色并进主题', () => {
  const clean = builtinStyle('clean');
  const file = {name: '简洁口播', base: 'clean', overrides: {}};

  test('品牌色换掉强调色', () => {
    const theme = foldBrand(file, clean, '#ff7a1a');
    assert.deepEqual(theme.overrides, {colors: {accent: '#FF7A1A'}});
    assert.ok(parseStyleFile(theme).ok);
  });

  test('品牌色太深时，引用 accent 的字色改回风格原来的强调色（和快速模式的 accentText 一样）', () => {
    const theme = foldBrand(file, clean, '#1E3A8A');
    const overrides = theme.overrides as Record<string, Record<string, unknown>>;
    assert.equal(overrides.colors!.accent, '#1E3A8A');
    assert.equal(overrides.captions!.highlightColor, '#FFD23F');
    assert.equal(overrides.cards!.numberColor, '#FFD23F');
    // 不是字色的 accent（字卡符号色、底色）照旧跟品牌色
    assert.equal(overrides.cards!.bulletColor, undefined);
    for (const field of TEXT_COLOR_FIELDS) assert.match(field, /Color$|\.color$/);
  });

  test('没有品牌色时原样', () => {
    assert.equal(foldBrand(file, clean, undefined), file);
  });
});

describe('桥接认选中', () => {
  const tags = {'src/scenes/Main.tsx': {'16': 'Card', '40': 'Captions'}};
  const kinds = {'<Card>': '字卡', '<Captions>': '字幕'};

  test('“名字 in 文件:行”拆开；行号往上两行内找元件名', () => {
    assert.deepEqual(parseSelection('字卡：开头定生死 in src/scenes/Main.tsx:16'), {name: '字卡：开头定生死', source: 'src/scenes/Main.tsx:16'});
    assert.equal(tagAt(tags, 'src/scenes/Main.tsx:17'), 'Card');
    assert.equal(tagAt(tags, './src/scenes/Main.tsx:42'), 'Captions');
    assert.equal(tagAt(tags, 'src/scenes/Main.tsx:30'), null);
  });

  test('选中信息：元件名、实例名、标签、源码位置、帧、合成', () => {
    const selection = describeSelection(
      {
        currentFrame: 210,
        currentSelection: '字卡：开头定生死 in src/scenes/Main.tsx:16',
        currentContent: {type: 'composition', compositionId: 'Main'},
        selectedSequence: {sequenceId: 's1', name: '字卡：开头定生死', startFrame: 198, durationInFrames: 63},
      },
      tags,
      kinds,
    );
    assert.deepEqual(selection, {
      frame: 210,
      composition: 'Main',
      element: '<Card>',
      name: '字卡：开头定生死',
      label: '<Card> 字卡：开头定生死',
      source: 'src/scenes/Main.tsx:16',
      sequenceId: 's1',
      from: 198,
      durationInFrames: 63,
      box: null,
    });
  });

  test('没写 name 时用中文名拼标签；没选中是 null', () => {
    const selection = describeSelection(
      {currentFrame: 3, currentSelection: '<Card> in src/scenes/Main.tsx:16', selectedSequence: {sequenceId: 's', name: '<Card>'}},
      tags,
      kinds,
    );
    assert.equal(selection?.label, '<Card> 字卡');
    assert.equal(describeSelection({currentFrame: 1, currentSelection: null}, tags, kinds), null);
  });

  test('tag-loader 记下每行开头的元件名，只在文件末尾追加', () => {
    const source = "export const Main = () => (\n  <Canvas>\n    <Card\n      name=\"a\" />\n    <Interactive.Div />\n  </Canvas>\n);";
    const out = tagLoader.call({getOptions: () => ({root: '/p'}), resourcePath: '/p/src/scenes/Main.tsx'}, source);
    assert.ok(out.startsWith(source));
    assert.match(out, /__vcSourceTags \|\| \{\}\)\["src\/scenes\/Main\.tsx"\] = \{"2":"Canvas","3":"Card","5":"Interactive\.Div"\}/);
  });
});

describe('规矩检查', () => {
  test('场景里写死颜色、字体名、字号，用常量、算式、div、联网、找不到的素材、底座没有的包，都报“文件:行 问题”', async () => {
    const p = await makeProject('check-bad', {
      'src/scenes/Main.tsx': [
        "import lodash from 'lodash';",
        "import {Canvas, Card, Pop} from '@vc/kit/elements';",
        'const START = 120;',
        'export const Main = () => (',
        '  <Canvas>',
        "    <Card from={START + 6} title=\"标题\" style={{color: '#FF0000', fontSize: 104, fontFamily: 'wenkai'}} />",
        "    <Pop text=\"大字\" style={{color: 'red', fontFamily: 'PingFang SC'}} />",
        "    <div style={{backgroundColor: '#123456', fontSize: 40}}>https://example.com/a.png</div>",
        '    <Card title="截图.png" image="../edit/cut/没有.png" />',
        '  </Canvas>',
        ');',
      ].join('\n'),
    });
    const problems = await checkFile(p, path.join(p.src, 'scenes', 'Main.tsx'), project());
    const lines = problems.map((x) => `${x.line} ${x.message}`);
    const has = (line: number, text: string) => assert.ok(lines.some((l) => l.startsWith(`${line} `) && l.includes(text)), `缺 ${line} ${text}：\n${lines.join('\n')}`);
    has(1, '底座里没有这个包：lodash');
    has(6, '场景里的值写具体值');
    has(7, '颜色写 #RRGGBB');
    has(7, '字体只用字体库编号');
    has(8, '不写 <div>');
    has(8, '写死了颜色 #123456');
    has(8, '写死了字号');
    has(8, '不联网取资源');
    // 调用处 style 里的 #FF0000、104、wenkai 是覆盖主题，允许；name、title 里的 .png 不当素材查
    assert.ok(!lines.some((l) => l.startsWith('6 ') && /颜色|字号|字体/.test(l)), lines.join('\n'));
    assert.ok(!problems.some((x) => x.message.includes('截图.png')));
    assert.ok(problems.some((x) => x.message.includes('没有.png')));
  });

  test('本片元件：不用 withSchema、不从主题取样子、写死样式、schema 缺 default 或中文说明', async () => {
    const p = await makeProject('check-element', {
      'src/elements/Badge.tsx': [
        "import {AbsoluteFill, Interactive} from 'remotion';",
        "const Inner = () => <AbsoluteFill style={{color: '#FFFFFF', fontFamily: '\"PingFang SC\", sans-serif', fontSize: 64}}>徽章</AbsoluteFill>;",
        "export const Badge = Interactive.withSchema({Component: Inner, componentName: '<Badge>', wrapInSequence: true, schema: {text: {type: 'string', description: 'Text'}}});",
      ].join('\n'),
    });
    const messages = (await checkFile(p, path.join(p.src, 'elements', 'Badge.tsx'), project())).map((x) => x.message);
    for (const text of ['写死了颜色 #FFFFFF', '字体只用字体库编号', '写死了字号', '要有 default', '要有中文 description', '从主题取：useTheme()']) {
      assert.ok(messages.some((m) => m.includes(text)), `缺 ${text}：\n${messages.join('\n')}`);
    }
  });

  test('生成的场景守规矩；老工程搬来时就有的文件，写死的样式只当提示', async () => {
    const p = await makeProject('check-good', {
      'src/scenes/Main.tsx': [
        "import {ARoll, Canvas, Card} from '@vc/kit/elements';",
        'export const Main = () => (',
        '  <Canvas>',
        '    {/* 口播 */}',
        '    <ARoll name="口播" from={0} durationInFrames={90} src="../edit/cut/a-roll.mp4" layouts={[{startMs: 0, endMs: 1000, mode: \'avatar\'}]} />',
        "    <Card name=\"字卡\" from={3} durationInFrames={30} items={['一', {text: '二', mark: 'check', atMs: -0}]} style={{fontFamily: 'theme', color: 'accent'}} />",
        '  </Canvas>',
        ');',
      ].join('\n'),
      'src/Old.tsx': "export const C = {ink: '#0F172A'}; export const FONT = '\"Noto Sans SC\", sans-serif';",
    });
    assert.deepEqual(await runCheck(p, project(), () => {}, {bundle: false}), []);
    const legacy = await checkFile(p, path.join(p.src, 'Old.tsx'), {...project('adopt'), legacy: ['src/Old.tsx']});
    assert.ok(legacy.length >= 1 && legacy.every((x) => x.hint));
    const out: string[] = [];
    reportProblems([...legacy, ...legacy, ...legacy], (line) => out.push(line), 2);
    assert.match(out.at(-1)!, /^另有 \d+ 处提示没列出/);
  });
});

describe('工程的固定文件和版本', () => {
  test('node_modules 是指向底座的链接，tsconfig 指到本机底座，入口最前面是桥接', async () => {
    const p = await makeProject('links', {'src/index.ts': "import {registerRoot} from 'remotion';\n"});
    assert.deepEqual(await ensureLinks(p.project), ['node_modules', 'tsconfig.json', 'package.json']);
    assert.deepEqual(await ensureLinks(p.project), []);
    const tsconfig = JSON.parse(await readFile(path.join(p.project, 'tsconfig.json'), 'utf8')) as {compilerOptions: {jsx: string; paths: Record<string, string[]>}};
    assert.equal(tsconfig.compilerOptions.jsx, 'react-jsx');
    assert.deepEqual(tsconfig.compilerOptions.paths['@vc/kit/*'], [`${KIT_ROOT}/*`]);
    assert.equal(await ensureBridgeImport(p.src), true);
    assert.equal((await readFile(path.join(p.src, 'index.ts'), 'utf8')).split('\n')[0], BRIDGE_IMPORT);
    assert.equal(await ensureBridgeImport(p.src), false);
    assert.match(indexSource(), new RegExp(`^// .*\\n${BRIDGE_IMPORT.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\n`));
  });

  test('真目录的 node_modules（老工程装过的）不碰，报错叫先 adopt', async () => {
    const p = await makeProject('real-modules', {'node_modules/x/package.json': '{}'});
    await assert.rejects(ensureLinks(p.project), /先 vc-studio adopt/);
  });

  test('有改动才存一版；restore 先存现在的再拷回去', async () => {
    const p = await makeProject('versions', {'src/index.ts': 'a', 'src/scenes/Main.tsx': 'v1', 'theme.json': '{}'});
    assert.deepEqual(await snapshot(p), {version: 1, changed: true});
    assert.deepEqual(await snapshot(p), {version: 1, changed: false});
    await writeFile(path.join(p.src, 'scenes', 'Main.tsx'), 'v2');
    await writeFile(path.join(p.src, 'scenes', 'New.tsx'), 'n');
    assert.deepEqual(await snapshot(p), {version: 2, changed: true});
    const versions = await listVersions(p);
    assert.deepEqual(versions.map((v) => [v.version, v.files]), [
      [1, ['src/index.ts', 'src/scenes/Main.tsx', 'theme.json']],
      [2, ['src/scenes/Main.tsx', 'src/scenes/New.tsx']],
    ]);
    assert.match(versions[0]!.at, /\+08:00$/);
    await writeFile(path.join(p.src, 'scenes', 'Main.tsx'), 'v3');
    assert.deepEqual(await restore(p, parseVersion('v001')), {version: 1, saved: 3});
    assert.equal(await readFile(path.join(p.src, 'scenes', 'Main.tsx'), 'utf8'), 'v1');
    await assert.rejects(readFile(path.join(p.src, 'scenes', 'New.tsx')));
    assert.equal(parseVersion('003'), 3);
    assert.throws(() => parseVersion('abc'), /版本号不对/);
  });
});

describe('老工程', () => {
  test('theme.ts 里认出强调色和字体', () => {
    const theme = readLegacyTheme(
      [
        '// 配色照 STY-0004 薄荷清新',
        "export const DISPLAY = '\"ZCOOL KuaiLe\", \"Noto Sans SC\", sans-serif';",
        "export const TEXT = '\"Noto Sans SC\", sans-serif';",
        "export const C = {\n  mint: '#2DB46E', // 主色\n  dark: '#1F4D3A',\n  orange: '#FFA94D',\n};",
      ].join('\n'),
    );
    assert.equal(theme.accent, '#2DB46E');
    assert.equal(theme.accent2, '#FFA94D');
    assert.equal(theme.title, 'kuaile');
    assert.equal(theme.body, 'sans');
    assert.equal(theme.styleRef, 'STY-0004');
    assert.equal(familyToFontId('"LXGW WenKai", serif'), 'wenkai');
    assert.equal(familyToFontId('Menlo, monospace'), null);
  });
});

describe('元件', () => {
  test('每个元件都登记了，schema 每个字段有 default 和中文说明', async () => {
    const mod = await compileForNode<{ELEMENT_SCHEMAS: Record<string, Record<string, {default?: unknown; description?: string}>>}>(
      'elements',
      "import './elements/index.ts';\nexport {ELEMENT_SCHEMAS} from './elements/runtime.tsx';\n",
      ['src', 'elements'],
    );
    assert.deepEqual(Object.keys(mod.ELEMENT_SCHEMAS).sort(), ELEMENT_CATALOG.map((e) => e.name).sort());
    for (const [name, schema] of Object.entries(mod.ELEMENT_SCHEMAS)) {
      for (const [key, field] of Object.entries(schema)) {
        assert.ok('default' in field, `${name}.${key} 缺 default`);
        assert.match(field.description ?? '', /[一-鿿]/, `${name}.${key} 缺中文说明`);
      }
    }
    for (const entry of ELEMENT_CATALOG) for (const prop of entry.props ?? []) assert.match(prop.description, /[一-鿿]/);
    assert.equal(FONT_IDS.length, 8);
  });

  test('vc-studio elements 的清单：名字、中文名、用途、属性', async () => {
    const docs = await elementDocs();
    const card = docs.find((d) => d.name === 'Card')!;
    assert.equal(card.tag, '<Card>');
    assert.equal(card.kind, '字卡');
    assert.ok(card.props.some((p) => p.name === 'title' && p.editable && p.default === '标题'));
    assert.ok(card.props.some((p) => p.name === 'items' && !p.editable));
    assert.ok(COMMON_PROPS.every((c) => card.props.some((p) => p.name === c.name)));
    const text = formatElementDocs(docs);
    assert.match(text, /<Card> 字卡：/);
    assert.match(text, /style\.fontFamily: 'theme' \| 'sans'/);
  });

  test('webpack 改动：@vc/kit 指到底座，Studio 里挂 tag-loader、资源不带 [path]', () => {
    const config = kitWebpackOverride('/ws/data/media/CNT-0001/studio', {tags: true})({resolve: {alias: {react: 'r'}}, module: {rules: [1]}, output: {path: '/o'}}) as unknown as {
      resolve: {alias: Record<string, string>};
      module: {rules: {include?: string[]}[]};
      output: {assetModuleFilename: string; path: string};
    };
    assert.equal(config.resolve.alias['@vc/kit'], KIT_ROOT);
    assert.equal(config.resolve.alias.react, 'r');
    assert.deepEqual(config.module.rules.at(-1)!.include, ['/ws/data/media/CNT-0001/studio/src']);
    assert.ok(!config.output.assetModuleFilename.includes('[path]'));
    const plain = kitWebpackOverride('/x', {tags: false})({module: {rules: []}}) as unknown as {module: {rules: unknown[]}; output?: unknown};
    assert.equal(plain.module.rules.length, 0);
    assert.equal(plain.output, undefined);
  });
});

describe('--from props 展开', {skip: hasFfmpeg ? false : '没有 ffmpeg、ffprobe'}, () => {
  test('口播包装的 props 展开成元件调用，时间、让位位置写具体值，主题取风格并进品牌色', async () => {
    const dirs = await makeFixtures(path.join(tmp, 'fixtures'));
    const ws = path.join(tmp, 'expand-ws');
    const p = projectPaths('CNT-0002', ws);
    await mkdir(path.join(ws, 'operations', 'styles'), {recursive: true});
    await mkdir(p.project, {recursive: true});
    execFileSync('cp', ['-R', dirs.showcase, path.join(p.content, 'edit')]);
    execFileSync('cp', [path.join(dirs.showcase, 'ws', 'operations', 'styles', 'STY-0001.json'), path.join(ws, 'operations', 'styles')]);
    const props = await readProps(path.join(p.content, 'edit', 'props.json'));
    const expansion = await expandProps({props, editDir: path.join(p.content, 'edit'), projectDir: p.project, workspace: ws});
    assert.equal(expansion.theme.name, '暗调科技口播（测试）');
    assert.equal(expansion.durationInFrames, 450);
    const main = expansion.scenes['Main.tsx']!;
    assert.match(main, /<ARoll\n\s+name="口播"\n\s+from=\{0\}\n\s+durationInFrames=\{450\}\n\s+src="\.\.\/edit\/cut\/a-roll\.mp4"/);
    assert.match(main, /layouts=\{\[\{startMs: 3600, endMs: 9000, mode: 'avatar'\}/);
    assert.match(main, /<Insert[\s\S]*?mode="pip"[\s\S]*?annotations=\{\[\{type: 'box', x: 0\.04, y: 0\.05, w: 0\.62, h: 0\.1, atMs: 400\}[\s\S]*?stage="avatar"/);
    assert.match(main, /<Card[\s\S]*?items=\{\['需求说明', \{text: '权限开通', mark: 'lock'\}/);
    assert.match(main, /<Pop name="强调大字：一百条" from=\{129\} durationInFrames=\{27\} text="一百条" kicker="近期新闻" \/>/);
    assert.match(main, /<TitleBar[^>]*hideDuring=\{\[\{from: 270, to: 360\}\]\}/);
    assert.match(main, /<Sfx name="音效：stamp" from=\{168\}/);
    assert.match(expansion.root, /<Composition id="Main" component=\{Main\} durationInFrames=\{450\} fps=\{30\} width=\{1080\} height=\{1920\} \/>/);
    // 展开的场景守规矩
    await mkdir(path.join(p.src, 'scenes'), {recursive: true});
    await writeFile(path.join(p.src, 'scenes', 'Main.tsx'), main);
    await writeFile(path.join(p.src, 'scenes', 'Cover.tsx'), expansion.scenes['Cover.tsx']!);
    assert.deepEqual(await runCheck(p, project(), () => {}, {bundle: false}), []);
    await assert.rejects(
      (async () => {
        await writeFile(path.join(tmp, 'qc.json'), JSON.stringify({template: 'quote-cards'}));
        await readProps(path.join(tmp, 'qc.json'));
      })(),
      /还不能展开成专家工程/,
    );
  });
});

// 防止有人把工程的 node_modules 链到别处后忘了：链接目标就是底座的 node_modules
test('底座的 node_modules 在', async () => {
  const link = path.join(tmp, 'nm-link');
  await symlink(path.join(KIT_ROOT, 'node_modules'), link);
  assert.ok((await readFile(path.join(link, 'remotion', 'package.json'), 'utf8')).includes('"name": "remotion"'));
});
