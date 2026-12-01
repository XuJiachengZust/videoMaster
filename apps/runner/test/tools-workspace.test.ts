// vc workspace init|upgrade：从模板建工作区、按模板升级（改写自旧本机插件 test_vc.py 的 InitUpgradeTest、ManifestTest）。
// 旧插件 vc.py 已经拿掉，它建的工作区清单格式不变，照样能升级。
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { pluginVersion, templateDir } from '../src/tools/workspace.ts';
import { main } from '../src/vc/main.ts';

const REPO = new URL('../../../', import.meta.url).pathname;
const TEMPLATE = join(REPO, 'template');

async function vc(args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }) {
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    cwd: opts.cwd,
    env: { ...process.env, VC_WORKSPACE: '', VC_TEMPLATE_DIR: '', ...opts.env },
    out: (t) => (stdout += t),
    err: (t) => (stderr += t),
  });
  const last = stdout.trim().split('\n').at(-1) ?? '';
  let json: any = null;
  try {
    json = JSON.parse(last);
  } catch {
    json = null;
  }
  return { code, stdout, stderr, json };
}

async function vcOk(args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }) {
  const r = await vc(args, opts);
  assert.equal(r.code, 0, `vc ${args.join(' ')}：${r.stderr}`);
  return r;
}

const read = (p: string) => readFileSync(p, 'utf8');

describe('vc workspace', () => {
  let temp: string;
  let ws: string;
  beforeEach(async () => {
    temp = realpathSync(mkdtempSync(join(tmpdir(), 'vc-ws-')));
    ws = join(temp, 'ws');
    await vcOk(['workspace', 'init', ws], { cwd: temp });
  });
  afterEach(() => rmSync(temp, { recursive: true, force: true }));

  test('init 建出干净的工作区：清单、Skill 链接、.video-core/、workspaceId，不建 git 仓库；非空目录不让建', async () => {
    const manifest = JSON.parse(read(join(ws, 'video-core.json')));
    assert.deepEqual(Object.keys(manifest), ['plugin', 'plugin_version', 'workspaceId', 'created', 'updated', 'files']);
    assert.equal(manifest.plugin, 'video-core');
    assert.equal(manifest.plugin_version, pluginVersion(TEMPLATE));
    assert.match(manifest.workspaceId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.match(manifest.created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);
    assert.ok('AGENTS.md' in manifest.files);
    assert.ok(!('operations/index.md' in manifest.files));
    assert.ok(statSync(join(ws, 'operations/index.md')).isFile());
    assert.ok(statSync(join(ws, '.video-core')).isDirectory());
    assert.ok(!existsSync(join(ws, '.git')), '不建 git 仓库');
    const link = join(ws, '.claude/skills/short-video-sop');
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.ok(statSync(join(link, 'SKILL.md')).isFile());
    assert.equal(manifest.files['.claude/skills/short-video-sop'], 'link:../../.agents/skills/short-video-sop');
    // 档案改为客户库加决策页：没有 ops.py、governance、approvals 和主卡模板，也没有 Stop hook；
    // 桌面版不依赖 Python 和 git：Python 工具改成 vc 子命令，趋势研究、HyperFrames、media-use 不带；
    // AI 实测类三个 Skill、video-brief（并进 video-topic）、独立的 remotion-* 子 Skill 和 fde 过程复盘也不带
    for (const gone of [
      'scripts/ops.py',
      'tests/test_ops.py',
      'governance',
      'templates/approvals.md',
      'templates/content.md',
      'scripts/doctor.py',
      'scripts/radar.py',
      'config/radar.json',
      'tests',
      '.agents/skills/video-teardown/scripts',
      '.agents/skills/video-edit/scripts',
      '.agents/skills/social-trend-radar',
      '.claude/skills/social-trend-radar',
      '.agents/skills/hyperframes',
      '.claude/skills/hyperframes',
      '.agents/skills/media-use',
      '.agents/skills/video-brief',
      '.claude/skills/video-brief',
      '.agents/skills/video-storyboard',
      '.agents/skills/video-production-plan',
      '.agents/skills/video-ai-test-design',
      '.claude/skills/video-ai-test-design',
      '.agents/skills/remotion-markup',
      '.claude/skills/remotion-markup',
      '.agents/skills/remotion-captions',
      '.agents/skills/short-video-sop/references/case-cnt-0001.md',
      // Studio 桥接搬进了 Remotion 底座（packages/remotion-kit/studio/bridge.ts）
      'scripts/remotion/vc-studio-bridge.ts',
    ]) {
      assert.ok(!lstatSync(join(ws, gone), { throwIfNoEntry: false }), gone);
    }
    for (const kept of ['.agents/skills/remotion-best-practices/remotion-markup/REFERENCE.md', '.agents/skills/video-edit/references/remotion-project.md']) {
      assert.ok(statSync(join(ws, kept)).isFile(), kept);
    }
    for (const kept of ['templates/ip.md', 'templates/brief.md', 'templates/script.md', 'templates/final.md']) {
      assert.ok(statSync(join(ws, kept)).isFile(), kept);
    }
    assert.ok(!read(join(ws, 'README.md')).includes('ops:begin'));
    const settings = JSON.parse(read(join(ws, '.claude/settings.json')));
    // 不配 Stop hook；只有压缩上下文后补状态的 SessionStart hook（docs/mvp.md“会话压缩”）
    assert.deepEqual(Object.keys(settings.hooks ?? {}), ['SessionStart']);
    assert.deepEqual(settings.hooks.SessionStart, [{ matcher: 'compact', hooks: [{ type: 'command', command: 'vc context --hook' }] }]);
    assert.equal(settings.autoCompactWindow, 200000);
    const allow: string[] = settings.permissions.allow;
    assert.ok(allow.includes('Bash(vc:*)'));
    // 不放行 python3 和 git：工作区工具都是 vc 子命令，不做本地提交
    assert.deepEqual(allow.filter((r) => /^Bash\((python|git)\b/.test(r)), []);
    // 复制的文件保留可执行位
    for (const [rel] of Object.entries(manifest.files)) {
      const src = join(TEMPLATE, rel);
      if (!lstatSync(src, { throwIfNoEntry: false })?.isFile()) continue;
      assert.equal(statSync(join(ws, rel)).mode & 0o777, statSync(src).mode & 0o777, rel);
    }
    const again = await vc(['workspace', 'init', ws], { cwd: temp });
    assert.equal(again.code, 1);
    assert.match(again.stderr, /不是空目录/);
    assert.equal(again.stdout, '');
    // 只有 .DS_Store 的目录算空
    const empty = join(temp, 'empty');
    mkdirSync(empty);
    writeFileSync(join(empty, '.DS_Store'), '');
    await vcOk(['workspace', 'init', 'empty'], { cwd: temp });
    assert.ok(existsSync(join(empty, 'AGENTS.md')));
  });

  test('upgrade 保留用户改过的文件和工作区自己的文件；--force 覆盖；删掉模板里去掉的', async () => {
    const template = join(temp, 'template');
    cpSync(TEMPLATE, template, { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(template, 'templates/brief.md'), '新版选题说明\n');
    writeFileSync(join(template, 'AGENTS.md'), '新版约定\n');
    writeFileSync(join(template, 'templates/new.md'), '新模板\n');
    unlinkSync(join(template, 'templates/final.md'));
    writeFileSync(join(template, 'operations/index.md'), '插件不该写这里\n');
    writeFileSync(join(ws, 'AGENTS.md'), '我改过的约定\n');
    writeFileSync(join(ws, 'operations/index.md'), '我的运营入口\n');
    const before = JSON.parse(read(join(ws, 'video-core.json')));
    const env = { VC_TEMPLATE_DIR: template };
    const r = await vcOk(['workspace', 'upgrade', ws], { cwd: temp, env });
    assert.equal(read(join(ws, 'templates/brief.md')), '新版选题说明\n');
    assert.equal(read(join(ws, 'AGENTS.md')), '我改过的约定\n');
    assert.ok(statSync(join(ws, 'templates/new.md')).isFile());
    assert.ok(!existsSync(join(ws, 'templates/final.md')));
    assert.equal(read(join(ws, 'operations/index.md')), '我的运营入口\n');
    assert.deepEqual([r.json.added, r.json.updated, r.json.removed, r.json.skipped], [['templates/new.md'], ['templates/brief.md'], ['templates/final.md'], ['AGENTS.md']]);
    assert.equal(r.json.workspaceId, before.workspaceId);
    assert.equal(r.json.pluginVersion, 'unknown', '复制出来的模板旁边没有 package.json');
    assert.equal(r.json.previousVersion, before.plugin_version);
    assert.match(r.stdout, /^工作区 .* 已按插件 unknown 更新。\n新增 1：templates\/new.md\n更新 1：templates\/brief.md\n删除 1：templates\/final.md\n跳过（你改过） 1：AGENTS.md\n跳过的文件保留了你的改动；要用插件版本覆盖，加 --force。\n\{/);
    const after = JSON.parse(read(join(ws, 'video-core.json')));
    assert.equal(after.created, before.created);
    assert.equal(after.workspaceId, before.workspaceId);
    // 跳过的文件在清单里记的还是原来的指纹，下次升级还认得出“你改过”
    assert.equal(after.files['AGENTS.md'], before.files['AGENTS.md']);
    // 不给目录：从当前目录往上找 video-core.json
    const sub = join(ws, 'data/media');
    mkdirSync(sub, { recursive: true });
    const again = await vcOk(['workspace', 'upgrade'], { cwd: sub, env });
    assert.deepEqual(again.json.skipped, ['AGENTS.md']);
    assert.equal(read(join(ws, 'AGENTS.md')), '我改过的约定\n');
    const forced = await vcOk(['workspace', 'upgrade', ws, '--force'], { cwd: temp, env });
    assert.deepEqual(forced.json.updated, ['AGENTS.md']);
    assert.equal(read(join(ws, 'AGENTS.md')), '新版约定\n');
    // VC_WORKSPACE 也认
    const viaEnv = await vcOk(['workspace', 'upgrade'], { cwd: temp, env: { ...env, VC_WORKSPACE: ws } });
    assert.deepEqual([viaEnv.json.added, viaEnv.json.updated, viaEnv.json.removed, viaEnv.json.skipped], [[], [], [], []]);
  });

  test('upgrade 拿掉整个 Skill：文件、链接和变空的目录都清掉；客户自己放进去的文件留着', async () => {
    const template = join(temp, 'template');
    cpSync(TEMPLATE, template, { recursive: true, verbatimSymlinks: true });
    for (const name of ['video-teardown', 'video-template']) {
      rmSync(join(template, '.agents/skills', name), { recursive: true, force: true });
      rmSync(join(template, '.claude/skills', name), { force: true });
    }
    writeFileSync(join(ws, '.agents/skills/video-template/我的笔记.md'), '客户自己记的\n');
    writeFileSync(join(ws, '.agents/skills/video-teardown/.DS_Store'), '');
    await vcOk(['workspace', 'upgrade', ws], { cwd: temp, env: { VC_TEMPLATE_DIR: template } });
    assert.ok(!existsSync(join(ws, '.agents/skills/video-teardown')), '整个 Skill 目录（连同子目录、.DS_Store）清掉');
    assert.ok(!existsSync(join(ws, '.claude/skills/video-teardown')));
    assert.deepEqual(readdirSync(join(ws, '.agents/skills/video-template')), ['我的笔记.md']);
    assert.ok(existsSync(join(ws, '.agents/skills/video-edit/SKILL.md')), '别的 Skill 不动');
  });

  test('Skill 链接按 .agents/skills 推出来：丢了符号链接的模板副本也能升级和新建', async () => {
    // Codex 安装插件时丢掉符号链接：拿这样的副本升级，不能把工作区的 .claude/skills 链接删掉
    const template = join(temp, 'template');
    cpSync(TEMPLATE, template, { recursive: true, verbatimSymlinks: true });
    for (const name of readdirSync(join(template, '.claude/skills'))) unlinkSync(join(template, '.claude/skills', name));
    unlinkSync(join(ws, '.claude/skills/video-edit'));
    const env = { VC_TEMPLATE_DIR: template };
    const r = await vcOk(['workspace', 'upgrade', ws], { cwd: temp, env });
    assert.deepEqual(r.json.added, ['.claude/skills/video-edit']);
    const fresh = join(temp, 'fresh');
    await vcOk(['workspace', 'init', fresh], { cwd: temp, env });
    for (const w of [ws, fresh]) {
      for (const name of ['short-video-sop', 'video-edit']) {
        const link = join(w, '.claude/skills', name);
        assert.ok(lstatSync(link).isSymbolicLink(), link);
        assert.equal(readlinkSync(link), `../../.agents/skills/${name}`);
        assert.ok(statSync(join(link, 'SKILL.md')).isFile());
      }
    }
  });

  test('出错：不是工作区、模板目录不对、参数不对', async () => {
    let r = await vc(['workspace', 'upgrade', temp], { cwd: temp });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /不是 video-core 工作区（没有 video-core.json）。新建用：vc workspace init/);
    r = await vc(['workspace', 'upgrade'], { cwd: temp });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /不在 video-core 工作区里/);
    r = await vc(['workspace', 'init', join(temp, 'x')], { cwd: temp, env: { VC_TEMPLATE_DIR: join(temp, 'nope') } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /找不到模板目录/);
    assert.ok(!existsSync(join(temp, 'x')));
    assert.equal((await vc(['workspace'], { cwd: temp })).code, 2);
    assert.equal((await vc(['workspace', 'init'], { cwd: temp })).code, 2);
    assert.equal((await vc(['workspace', 'upgrade', ws, '--bogus'], { cwd: temp })).code, 2);
    // 不需要已有工作区（找工作区之前就分派）
    assert.equal(templateDir({}), TEMPLATE.replace(/\/$/, ''));
    assert.equal(templateDir({ VC_TEMPLATE_DIR: 'tpl' }, '/a'), '/a/tpl');
  });
});

describe('模板版本', () => {
  test('模板版本取仓库根目录 package.json 的 version；读不到是 unknown', () => {
    const pkg = JSON.parse(read(join(REPO, 'package.json')));
    assert.equal(pluginVersion(TEMPLATE), pkg.version);
    assert.equal(pluginVersion(join(REPO, 'nope/template')), 'unknown');
  });
});
