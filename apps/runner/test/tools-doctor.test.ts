// vc doctor：查要用的程序和转写模型（改写自模板测试 test_doctor.py）。用假的 ffmpeg、whisper-cli 等放进 PATH，不依赖本机装了什么。
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { editItems, ffmpegFeatures, findModel, item, project, run, skillVersion, teardownItems, TEARDOWN_FFMPEG, type Checks } from '../src/tools/doctor.ts';
import { main } from '../src/vc/main.ts';

const NODE = process.execPath;

function writeExec(path: string, body: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const ENCODERS = [' V....D libx264              H.264', ' A....D aac                  AAC', ' VFS..D mjpeg                MJPEG', ' A....D pcm_s16le            PCM'];
const FILTERS = ['scale', 'select', 'metadata', 'drawbox', 'xstack', 'silencedetect', 'setpts', 'asplit', 'atrim', 'asetpts', 'concat'];

/** 假的 ffmpeg：-version、-encoders、-filters 各打一份；skip 里的滤镜不列。 */
function fakeFfmpeg(bin: string, opts: { version?: string; skip?: string[] } = {}) {
  const filters = FILTERS.filter((f) => !opts.skip?.includes(f)).map((f) => ` .. ${f.padEnd(17)} V->V       说明`);
  const lines = (xs: string[]) => xs.map((x) => `echo '${x}'`).join('\n');
  writeExec(
    join(bin, 'ffmpeg'),
    `case "$*" in\n*-encoders*)\necho 'Encoders:'\necho ' ------'\n${lines(ENCODERS)} ;;\n*-filters*)\necho 'Filters:'\necho '  T.. = Timeline support'\n${lines(filters)} ;;\n*) echo 'ffmpeg version ${opts.version ?? '7.1'} Copyright (c) 2000-2026 the FFmpeg developers' ;;\nesac`,
  );
  writeExec(join(bin, 'ffprobe'), `echo 'ffprobe version ${opts.version ?? '7.1'} Copyright'`);
}

describe('vc doctor', () => {
  let root: string;
  let bin: string;
  let env: NodeJS.ProcessEnv;
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'vc-doctor-')));
    bin = join(root, 'bin');
    mkdirSync(join(root, '.video-core'), { recursive: true });
    mkdirSync(bin);
    symlinkSync(NODE, join(bin, 'node'));
    fakeFfmpeg(bin);
    writeExec(join(bin, 'whisper-cli'), 'echo whisper');
    writeExec(join(bin, 'vc-render'), 'echo render');
    write('.agents/skills/remotion-best-practices/SKILL.md', '---\nname: remotion-best-practices\nversion: 4.0.534\n---\n');
    env = { PATH: `${bin}:/bin:/usr/bin`, HOME: join(root, 'home'), VC_WORKSPACE: root };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const ctx = () => ({ env, cwd: root });

  async function doctor(args: string[], checks?: Checks) {
    let stdout = '';
    let stderr = '';
    const io = { cwd: root, env, out: (t: string) => (stdout += t), err: (t: string) => (stderr += t) };
    const code = checks ? await run(args, io, checks) : await main(['doctor', ...args], io);
    return { code, stdout, stderr, json: JSON.parse(stdout.trim().split('\n').at(-1) || 'null') };
  }

  test('快速模式不用工程：没有工程只是提醒，不算缺失', () => {
    const items = project(root, 'CNT-0001', ctx());
    assert.deepEqual(items.map((i) => [i.name, i.ok, i.required]), [['CNT-0001 工程', false, false]]);
    assert.match(items[0].hint, /快速模式不用工程/);
    assert.match(items[0].hint, /vc-studio new CNT-0001 --from props/);
  });

  test('专家工程在 studio/，要 PATH 上有 vc-studio；老工程提示 vc-studio adopt，不再叫装依赖', () => {
    const old = 'data/media/CNT-0001/remotion';
    write(`${old}/package.json`, JSON.stringify({ dependencies: { remotion: '4.0.500' } }));
    let items = project(root, 'CNT-0001', ctx());
    assert.deepEqual(items.map((i) => [i.name, i.ok, i.required]), [[`${old} 老工程`, false, false]]);
    assert.match(items[0].hint, /vc-studio adopt CNT-0001/);
    for (const i of items) assert.doesNotMatch(i.hint, /npm ci（|npx remotion browser ensure/);
    // adopt 之后：专家工程；老工程不再用
    write('data/media/CNT-0001/studio/project.json', '{}');
    items = project(root, 'CNT-0001', ctx());
    assert.deepEqual(items.map((i) => [i.name, i.ok, i.required]), [
      ['CNT-0001 专家工程', false, true],
      [`${old} 老工程`, true, false],
    ]);
    assert.match(items[0].hint, /PATH 上没有 vc-studio/);
    writeExec(join(bin, 'vc-studio'), 'echo studio');
    items = project(root, 'CNT-0001', ctx());
    assert.deepEqual([items[0].ok, items[0].detail], [true, 'data/media/CNT-0001/studio/（vc-studio check CNT-0001 查规矩和打包）']);
  });

  test('Remotion Skill 的版本从 SKILL.md 读', () => {
    assert.equal(skillVersion(root, 'remotion-best-practices'), '4.0.534');
    assert.equal(skillVersion(root, 'missing'), null);
  });

  test('剪辑不再查成峰剪辑（口播粗剪只用 vc cut）', () => {
    const names = editItems(root, ctx()).map((i) => i.name);
    assert.ok(!names.includes('口播粗剪'), names.join('、'));
  });

  test('vc-render 是剪辑的必需项；不查 git、Python、Pillow、剪映', () => {
    rmSync(join(bin, 'vc-render'));
    const items = editItems(root, ctx());
    const render = items.find((i) => i.name === 'vc-render')!;
    assert.deepEqual([render.required, render.ok], [true, false]);
    assert.match(render.hint, /快速模式/);
    const all = [...items, ...teardownItems(root, ctx())].map((i) => i.name);
    for (const gone of ['git', 'python3', 'Pillow', '剪映', 'npm', 'npx']) assert.ok(!all.includes(gone), gone);
  });

  test('vc-studio、字体库是可选项：字体看 vc-render --list-fonts 的 available', () => {
    let items = editItems(root, ctx());
    const pick = (name: string) => items.find((i) => i.name === name)!;
    assert.deepEqual([pick('vc-studio').required, pick('vc-studio').ok], [false, false]);
    assert.match(pick('vc-studio').hint, /专家模式/);
    assert.deepEqual([pick('字体库').required, pick('字体库').ok], [false, false]);
    assert.match(pick('字体库').hint, /--list-fonts 没跑成/);
    writeExec(join(bin, 'vc-studio'), 'echo studio');
    writeExec(join(bin, 'vc-render'), `case "$1" in --list-fonts) echo '提示'; echo '[{"id":"sans","available":true},{"id":"wenkai","available":false}]' ;; *) echo render ;; esac`);
    items = editItems(root, ctx());
    assert.equal(pick('vc-studio').ok, true);
    assert.equal(pick('字体库').ok, false);
    assert.match(pick('字体库').hint, /^缺字体文件：wenkai（渲染时退回系统字体/);
    writeExec(join(bin, 'vc-render'), `case "$1" in --list-fonts) echo '[{"id":"sans","available":true},{"id":"wenkai","available":true}]' ;; *) echo render ;; esac`);
    items = editItems(root, ctx());
    assert.deepEqual([pick('字体库').ok, pick('字体库').detail], [true, '2 款都在']);
    rmSync(join(bin, 'vc-render'));
    items = editItems(root, ctx());
    assert.match(pick('字体库').hint, /没有 vc-render/);
  });

  test('ffmpeg 要带拆解、粗剪用的编码器和滤镜', () => {
    assert.equal(ffmpegFeatures(ctx(), true, TEARDOWN_FFMPEG).ok, true);
    fakeFfmpeg(bin, { skip: ['xstack', 'silencedetect'] });
    const it = ffmpegFeatures(ctx(), true, TEARDOWN_FFMPEG);
    assert.deepEqual([it.ok, it.required], [false, true]);
    assert.match(it.hint, /缺 xstack、silencedetect/);
    rmSync(join(bin, 'ffmpeg'));
    assert.match(ffmpegFeatures(ctx(), true, TEARDOWN_FFMPEG).hint, /没有 ffmpeg/);
  });

  test('转写模型：TEARDOWN_WHISPER_MODEL 优先，再找工作区 data/media/whisper-models/ggml-*.bin', async () => {
    assert.equal(findModel(root, env), null);
    write('data/media/whisper-models/ggml-tiny.bin', 'x'.repeat(3 * 2 ** 20));
    write('data/media/whisper-models/ggml-base.bin', 'x');
    write('data/media/whisper-models/other.bin', 'x');
    assert.equal(findModel(root, env), join(root, 'data/media/whisper-models/ggml-base.bin'));
    rmSync(join(root, 'data/media/whisper-models/ggml-base.bin'));
    let model = teardownItems(root, ctx()).find((i) => i.name === 'whisper 模型')!;
    assert.deepEqual([model.ok, model.required, model.detail], [true, false, 'data/media/whisper-models/ggml-tiny.bin（3 MB）']);
    env.TEARDOWN_WHISPER_MODEL = join(root, 'nope.bin');
    model = teardownItems(root, ctx()).find((i) => i.name === 'whisper 模型')!;
    assert.equal(model.ok, false);
    assert.match(model.hint, /nope\.bin/);
  });

  test('命令行：分组、输出格式、最后一行 JSON；缺必需项退出码 1', async () => {
    let r = await doctor([]);
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /^\[teardown\]\n {2}OK {3}ffmpeg {2}ffmpeg version 7\.1 Copyright/);
    assert.match(r.stdout, /\n {2}注意 {2} whisper 模型 {2}没有转写模型：按 video-core 的 README 下载/);
    assert.match(r.stdout, /\n\[edit\]\n {2}OK {3}node {2}v\d+/);
    assert.deepEqual(Object.keys(r.json.groups), ['teardown', 'edit']);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.workspace, root);
    r = await doctor(['teardown']);
    assert.deepEqual(Object.keys(r.json.groups), ['teardown']);
    // 只给内容编号：查剪辑分组和这条内容的工程
    r = await doctor(['cnt-0001']);
    assert.deepEqual(Object.keys(r.json.groups), ['edit']);
    assert.equal(r.json.groups.edit.at(-1).name, 'CNT-0001 工程');
    rmSync(join(bin, 'vc-render'));
    r = await doctor(['edit']);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /\n {2}缺失 {2} vc-render {2}快速模式/);
    assert.ok(r.stdout.includes('\n\n有必需项缺失：先补环境再开工。\n{'));
    assert.equal(r.json.ok, false);
    assert.equal((await doctor(['bogus'])).code, 2);
    assert.equal((await doctor(['edit', 'CNT-0001', 'x'])).code, 2);
    // 不在工作区里：查程序照样能跑，查内容的工程要工作区
    env.VC_WORKSPACE = '';
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'vc-doctor-out-')));
    try {
      let out = '';
      let err = '';
      const io = { cwd: outside, env, out: (t: string) => (out += t), err: (t: string) => (err += t) };
      assert.equal(await main(['doctor', 'teardown'], io), 0);
      assert.equal(JSON.parse(out.trim().split('\n').at(-1)!).workspace, null);
      assert.equal(await main(['doctor', 'edit', 'CNT-0001'], io), 1);
      assert.match(err, /要在工作区里跑/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('退出码跟着必需项走', async () => {
    const fake = (ok: boolean): Checks => ({
      teardown: () => [item(false, 'whisper-cli', false, '', '可选')],
      edit: () => [item(true, 'node', ok, 'v24', '要装')],
    });
    assert.equal((await doctor(['edit'], fake(false))).code, 1);
    assert.equal((await doctor(['edit'], fake(true))).code, 0);
    assert.equal((await doctor(['teardown'], fake(false))).code, 0, '可选项缺了不算');
  });
});
