// vc-studio open 起的 Studio 的界面改动（studio/ui/）：补丁对得上装好的包、套完还是合法的 JS、界面文字改成了中文、
// 只挂在 open 的打包上（still、render 的 bundle 不带）、样式定义了补丁用到的变量、关掉的快捷键 Remotion 认。
// 真起 Studio 看效果见 studio/README.md“Studio 界面”。
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, test} from 'node:test';
import {KIT_ROOT} from '../studio/project.ts';
import {DISABLED_SHORTCUTS, PATCH_LOADER, THEME_ENTRY, applyStudioUiConfig, isPatchedModule, studioUiWebpack, withThemeEntry} from '../studio/ui/index.ts';
import {studioThemeCss} from '../studio/ui/theme.ts';
import {kitWebpackOverride} from '../studio/webpack.ts';

type Patch = {id: string; file: string; find: string; replace: string; count: number; why: string};
const require = createRequire(import.meta.url);
const {PATCHES, PATCHED_FILES, applyPatches, countOf, moduleKey} = require('../studio/ui/patches.cjs') as {
  PATCHES: Patch[];
  PATCHED_FILES: string[];
  applyPatches: (source: string, file: string, onMiss?: (patch: Patch, found: number) => void) => string;
  countOf: (source: string, find: string) => number;
  moduleKey: (resourcePath: string) => string;
};
const patchLoader = require('../studio/ui/patch-loader.cjs') as (this: {resourcePath: string}, source: string) => string;
const kitRequire = createRequire(path.join(KIT_ROOT, 'package.json'));
const NODE_MODULES = path.join(KIT_ROOT, 'node_modules');
const MAIN = '@remotion/studio/dist/esm/index-kewagct1.mjs';
const SHARED = '@remotion/studio/dist/esm/index-kwxewaaz.mjs';
const COLORS = '@remotion/studio/dist/esm/index-ts7drhwc.mjs';
const sources = new Map<string, string>();
const source = (file: string) => sources.get(file) ?? (sources.set(file, readFileSync(path.join(NODE_MODULES, file), 'utf8')), sources.get(file)!);
const patched = (file: string) => applyPatches(source(file), file);

let tmp = '';
before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'vc-studio-ui-'));
});
after(async () => {
  await rm(tmp, {recursive: true, force: true});
});

describe('Studio 界面补丁', () => {
  test('每条补丁的原文在装好的包里刚好出现 count 次（升级 Remotion 后照新版改）', () => {
    const version = (kitRequire('@remotion/studio/package.json') as {version: string}).version;
    const bad = PATCHES.map((p) => ({id: p.id, file: p.file, found: countOf(source(p.file), p.find), want: p.count})).filter((r) => r.found !== r.want);
    assert.deepEqual(bad, [], `@remotion/studio ${version}`);
    assert.equal(new Set(PATCHES.map((p) => p.id)).size, PATCHES.length, '补丁 id 不能重复');
    for (const p of PATCHES) assert.ok(p.why.trim(), `${p.id} 要写为什么改`);
  });

  test('依次套完还是每条都对得上（补丁之间不互相改到），套完的模块还是合法的 ES 模块', async () => {
    for (const file of PATCHED_FILES) {
      const out = applyPatches(source(file), file, (p, found) => assert.fail(`${p.id} 没套上（${found}）`));
      assert.notEqual(out, source(file));
      const copy = path.join(tmp, file.replaceAll('/', '__'));
      await writeFile(copy, out);
      execFileSync(process.execPath, ['--check', copy], {stdio: 'pipe'});
    }
  });

  test('清掉的入口：菜单、设置、Render、Jobs、Actions、文档／编程助手入口', () => {
    const main = patched(MAIN);
    assert.ok(!main.includes('children: structure.map((s) => {'), '顶栏菜单');
    for (const name of ['SettingsButton', 'RenderButton', 'SidebarRenderButton', 'RendersTab', 'CompositionActions', 'AgentPrompt', 'InspectorOpenInEditor', 'OpenIssueButton', 'SequenceWrapAction', 'SequencePrecomposeAction']) {
      assert.ok(main.includes(`var ${name} = () => null;`), name);
    }
    assert.ok(!main.includes('      window.remotion_projectName,\n      /* @__PURE__ */ jsx49(Spacing'), '顶栏中间的项目名');
    assert.ok(main.includes('__vcFilterMenu(await getItems(event))'), '右键菜单过滤');
    const shared = patched(SHARED);
    assert.ok(shared.includes('var CodingAgentButton = () => null;'));
    assert.ok(shared.includes('const values = __vcVisibleMenu(__vcAllValues);'), '下拉菜单过滤');
    // 字体都换成了变量，没漏写死的
    for (const [file, text] of [[MAIN, main], [SHARED, shared]] as const) {
      assert.ok(!/fontFamily: "(sans-serif|monospace|Arial[^"]*|SF Pro[^"]*)"/.test(text), `${file} 还有写死的字体`);
    }
  });

  test('菜单过滤：拿掉出片、文档、编程助手、新建合成，收掉多余的分隔线；全拿掉时下拉照原样', () => {
    const main = patched(MAIN);
    const start = main.indexOf('var __vcHiddenMenuIds');
    const end = main.indexOf('var resolveContextMenuItems');
    const helpers = main.slice(start, end);
    const {filter, visible} = new Function(`${helpers}\nreturn {filter: __vcFilterMenu, visible: __vcVisibleMenu};`)() as {
      filter: (items: unknown) => {id?: string; type: string}[];
      visible: (items: unknown[]) => unknown[];
    };
    const item = (id: string, label = id) => ({type: 'item', id, label, subMenu: null});
    const divider = (id: string) => ({type: 'divider', id});
    const items = [
      item('open-in-new-window', 'Open in new window'),
      divider('d1'),
      item('copy-id', 'Copy ID'),
      item('x', 'Copy context for agents'),
      divider('d2'),
      item('render', 'Render...'),
      divider('d3'),
      item('open-blur-docs', 'Open effect docs'),
      item('open-in-coding-agent-claude', 'Claude Code'),
      {...item('open-in', 'Open in...'), subMenu: {items: [item('open-in-coding-agent-codex'), item('copy-path', 'Copy path')]}},
      divider('d4'),
    ];
    // 两组之间的分隔线留一道，开头、结尾、连着的收掉
    assert.deepEqual(
      filter(items).map((i) => i.id),
      ['copy-id', 'd2', 'open-in'],
    );
    assert.deepEqual((filter(items)[2] as unknown as {subMenu: {items: {id: string}[]}}).subMenu.items.map((i) => i.id), ['copy-path']);
    assert.equal(filter(false), false, 'getItems 回 false 时照旧');
    const keep = [item('a'), item('b')];
    assert.equal(visible(keep), keep, '没拿掉东西时原样返回（下拉的预选序号不变）');
    const onlyHidden = [item('render', 'Render...')];
    assert.equal(visible(onlyHidden), onlyHidden, '全拿掉了就照原样，MenuContent 不接受空列表');
  });

  test('界面文字改成中文：属性名、分区、右栏标题、播放条、右键菜单、空状态', () => {
    const core = patched('remotion/dist/esm/index.mjs');
    const fieldNames: [string, string][] = [['Offset', '偏移'], ['Scale', '缩放'], ['Rotation', '旋转'], ['Opacity', '不透明度'], ['Transform origin', '变换中心'], ['Playback rate', '播放速度']];
    for (const [en, zh] of fieldNames) {
      assert.ok(core.includes(`description: "${zh}"`) && !core.includes(`description: "${en}"`), en);
    }
    assert.ok(patched('remotion/dist/esm/no-react.mjs').includes('description: "偏移"'));
    assert.ok(patched('@remotion/media/dist/esm/index.mjs').includes('description: "音量"'));
    const shared = patched('@remotion/studio-shared/dist/esm/index.mjs');
    for (const zh of ['属性', '位置和变换', '背景', '裁切', '布局']) assert.ok(shared.includes(`label: "${zh}" }`), zh);
    const main = patched(MAIN);
    for (const text of ['return "元件";', 'label: "基本信息"', 'return "适应窗口";', 'label: "复制一份"', 'label: "在这里切开"', 'label: isProgrammaticallyDuplicated ? "全部删除" : "删除"', 'label: "关闭其他"', '"这里还没有素材。要用新的图片、视频，跟数字员工说。"']) {
      assert.ok(main.includes(text), text);
    }
    // 拿来比较的字符串没动：复制画面的菜单项 id 还是按英文认，裁切提示的原因、字体来源照旧
    assert.ok(main.includes('id: copyImageLabel === "Copy image" ? "copy-image" : "copy-frame"'));
    assert.ok(main.includes('state.limitReason === "Source start"'));
    assert.ok(main.includes('option.source === "Google Fonts"'));
    // 元件名、源码位置、单位不翻
    assert.ok(main.includes('`${roundedZoom}px/帧`') || main.includes('(${roundedZoom}px/帧)'));
    for (const p of PATCHES.filter((x) => x.id.startsWith('zh-'))) {
      assert.match(p.replace, /[\u4e00-\u9fff]/, `${p.id} 换成的文字要有中文`);
      assert.doesNotMatch(p.replace, /<[A-Z][A-Za-z]*>|\.tsx:\d/, `${p.id} 不改元件名、源码位置`);
    }
  });

  test('loader：按 node_modules 下的路径认文件；对不上的跳过，写一行 stderr，原文照旧', () => {
    const file = COLORS;
    const resourcePath = path.join(NODE_MODULES, file);
    assert.equal(moduleKey(resourcePath), file);
    assert.equal(moduleKey('/ws/data/media/CNT-0001/studio/node_modules/remotion/dist/esm/index.mjs'), 'remotion/dist/esm/index.mjs');
    const out = patchLoader.call({resourcePath}, source(file));
    assert.ok(out.includes('"linear-gradient(to right, #fff, transparent)"'));
    const writes: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => (writes.push(String(chunk)), true)) as typeof process.stderr.write;
    try {
      const untouched = 'var COLOR_PICKER_SATURATION_VALUE_GRADIENT = "changed upstream";';
      assert.equal(patchLoader.call({resourcePath}, untouched), untouched);
    } finally {
      process.stderr.write = write;
    }
    assert.match(writes.join(''), /color-picker-white 没套上/);
    assert.equal(patchLoader.call({resourcePath: '/x/other.mjs'}, 'const a = 1;'), 'const a = 1;');
  });
});

describe('只在 open 起的 Studio 里', () => {
  const base = () => ({
    entry: ['/n/fast-refresh/runtime.js', '/n/setup-environment.js', '/n/bundler/dist/setup-studio.js', '/p/src/index.ts', '/n/renderEntry.js'],
    module: {rules: [{test: /\.tsx?$/}]},
  });

  test('open：加样式入口（Studio 起界面之前）和补丁 loader（只认 @remotion/studio 的 ESM 块）', () => {
    const config = studioUiWebpack(kitWebpackOverride('/p', {tags: true})(base())) as unknown as {
      entry: string[];
      module: {rules: {test: RegExp | ((resource: string) => boolean); enforce?: string; use?: {loader: string; options: {version: string}}[]}[]};
    };
    assert.deepEqual(config.entry, ['/n/fast-refresh/runtime.js', '/n/setup-environment.js', THEME_ENTRY, '/n/bundler/dist/setup-studio.js', '/p/src/index.ts', '/n/renderEntry.js']);
    const rule = config.module.rules.find((r) => (r as {use?: {loader: string}[]}).use?.[0]?.loader === PATCH_LOADER);
    assert.ok(rule);
    assert.equal(rule.enforce, 'pre');
    assert.match(rule.use![0]!.options.version, /^[0-9a-f]{12}$/);
    for (const file of PATCHED_FILES) assert.ok(isPatchedModule(path.join(NODE_MODULES, file)), file);
    assert.ok(!isPatchedModule(path.join(NODE_MODULES, '@remotion/studio/dist/helpers/colors.js')));
    assert.ok(!isPatchedModule(path.join(NODE_MODULES, '@remotion/studio/dist/esm/index-tav23230.mjs')), '代码改写用的块不碰');
    assert.ok(!isPatchedModule('/p/src/scenes/Main.tsx'));
    assert.deepEqual(withThemeEntry(withThemeEntry(['/a.js'])), [THEME_ENTRY, '/a.js'], '只加一次；找不到 setup-studio 就放最前');
    assert.deepEqual(withThemeEntry({main: '/a.js'}), {main: '/a.js'}, '不认识的 entry 形状不动');
  });

  test('still、render 的打包（tags: false）不带样式入口和补丁', () => {
    const config = kitWebpackOverride('/p', {tags: false})(base()) as unknown as {entry: string[]; module: {rules: {use?: {loader: string}[]}[]}};
    assert.ok(!config.entry.includes(THEME_ENTRY));
    assert.ok(!config.module.rules.some((r) => r.use?.some((u) => u.loader === PATCH_LOADER)));
    // 出帧、出片 bundle 的指纹只看工程、底座源码和桥接，界面文件改了不用重新打包
    assert.doesNotMatch(readFileSync(path.join(KIT_ROOT, 'studio', 'bundle.ts'), 'utf8'), /studio['"], ['"]ui|studio\/ui/);
  });

  test('关掉的快捷键 Remotion 认；问 AI 关掉', () => {
    const {validateStudioKeyboardShortcuts} = kitRequire('@remotion/studio-shared') as {validateStudioKeyboardShortcuts: (v: unknown) => string | null};
    assert.equal(validateStudioKeyboardShortcuts({...DISABLED_SHORTCUTS}), null);
    const calls: unknown[] = [];
    applyStudioUiConfig({setAskAIEnabled: (v) => calls.push(['askAI', v]), setKeyboardShortcuts: (v) => calls.push(['shortcuts', v])});
    assert.deepEqual(calls, [
      ['askAI', false],
      ['shortcuts', {render: null, newComposition: null, quickSwitcher: null, showKeyboardShortcuts: null, askAI: null}],
    ]);
  });
});

describe('Studio 配色', () => {
  const css = studioThemeCss();

  test('补丁里用到的 --vc-studio-* 变量都有定义', () => {
    const used = new Set(PATCHES.flatMap((p) => [...p.replace.matchAll(/var\((--vc-studio-[a-z-]+)/g)].map((m) => m[1]!)));
    assert.ok(used.size >= 6);
    for (const name of used) assert.match(css, new RegExp(`${name}:`), name);
  });

  test('强调色是信号橙，不留 Studio 的蓝；界面字用中文黑体栈', () => {
    assert.match(css, /--remotion-studio-blue: #ff7a1a;/);
    assert.match(css, /--remotion-studio-timeline-playhead-color: #ff7a1a;/);
    assert.doesNotMatch(css, /#0b84f3|#0b84ff|rgba\(0, 155, 255/i);
    assert.match(css, /--vc-studio-sans: 'PingFang SC'/);
  });

  test('只挑 Studio 的类名，不给 html、body 设字体（画面也渲染在这个页面里）', () => {
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/:root \{[\s\S]*?\n\}/, '').match(/^[^{}\n][^{}]*(?=\{)/gm) ?? [];
    assert.ok(selectors.length > 0);
    for (const selector of selectors) {
      for (const part of selector.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean)) {
        assert.match(part, /^html \.(css-reset|__remotion|remotion-)/, part);
      }
    }
  });
});
