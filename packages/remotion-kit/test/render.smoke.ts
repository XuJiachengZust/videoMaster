// 渲染冒烟测试（较慢，npm run test:render）：造素材，四种风格各渲一段竖屏小样（带 highlights、inserts、cards、outro），
// 再渲横屏、showcase（版式、标注、进度标签、关系图、顶部大字、配乐和音效）、仿 CNT-0005（艺术字、头像版式里的原文摘录卡）、
// 两种新片型（quote-cards、data-cards，带配音和字幕）、--still、字体样张和风格预览图，真的跑 bin/vc-render，
// 用 ffprobe 核对成片规格、时长和封面，用 ffmpeg 量音效、配乐和配音有没有混进去，再查用量记录和出错时的退出码。
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {after, before, describe, test} from 'node:test';
import {STYLE_SAMPLES, makeFixtures} from './fixtures.ts';

const BIN = fileURLToPath(new URL('../bin/vc-render', import.meta.url));

type Run = {code: number | null; stdout: string; stderr: string};

const vcRender = (args: string[], env: Record<string, string>): Promise<Run> =>
  new Promise((resolve, reject) => {
    const child = spawn(BIN, args, {env: {...process.env, ...env}});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({code, stdout, stderr}));
  });

const probe = async (file: string) => {
  const {stdout} = await promisify(execFile)('ffprobe', [
    '-v', 'error', '-show_entries',
    'stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt,color_range,nb_frames:format=duration',
    '-of', 'json', file,
  ]);
  const json = JSON.parse(stdout) as {streams: Record<string, string | number>[]; format: {duration: string}};
  return {
    video: json.streams.find((s) => s.codec_type === 'video')!,
    audio: json.streams.find((s) => s.codec_type === 'audio'),
    duration: Number(json.format.duration),
  };
};

const lastJson = (stdout: string) => JSON.parse(stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;

describe('vc-render', () => {
  let root = '';
  let workspace = '';
  let dirs: {portrait: string; landscape: string; showcase: string; templates: string; cnt0005: string};

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'vc-render-smoke-'));
    workspace = path.join(root, 'ws');
    await mkdir(path.join(workspace, '.video-core'), {recursive: true});
    dirs = await makeFixtures(path.join(root, 'fx'));
  });
  after(() => rm(root, {recursive: true, force: true}));

  const cases = [
    ...STYLE_SAMPLES.map((style) => ({
      name: `竖屏 ${style}：全屏插图、画中画视频、字卡、弹出大字、片尾`,
      key: 'portrait' as const,
      props: `props-${style}.json`,
      label: style,
      frames: 15 * 30 + 60,
    })),
    {name: '横屏：模糊铺底、画中画竖图、全屏插视频、深色品牌色', key: 'landscape' as const, props: 'props.json', label: 'landscape', frames: 8 * 30 + 45},
  ];

  for (const c of cases) {
    test(c.name, async () => {
      const out = path.join(root, 'final', `成片-${c.label}.mp4`);
      const cover = path.join(root, 'final', `封面-${c.label}.jpg`);
      const started = Date.now();
      const run = await vcRender(
        ['--props', path.join(dirs[c.key], c.props), '--assets', dirs[c.key], '--out', out, '--cover', cover],
        {VC_WORKSPACE: workspace},
      );
      assert.equal(run.code, 0, run.stderr);
      const result = lastJson(run.stdout);
      assert.deepEqual(result, {out, durationMs: Math.round((c.frames / 30) * 1000), frames: c.frames, cover});
      process.stderr.write(`  ${c.label}：${c.frames} 帧，渲染 ${((Date.now() - started) / 1000).toFixed(1)} 秒\n`);

      const media = await probe(out);
      assert.equal(media.video.codec_name, 'h264');
      assert.equal(media.video.width, 1080);
      assert.equal(media.video.height, 1920);
      assert.equal(media.video.r_frame_rate, '30/1');
      assert.equal(media.video.pix_fmt, 'yuv420p');
      assert.equal(media.video.color_range, 'tv');
      assert.equal(Number(media.video.nb_frames), c.frames);
      assert.equal(media.audio?.codec_name, 'aac');
      assert.ok(Math.abs(media.duration - c.frames / 30) < 0.1, `时长 ${media.duration}`);

      const still = await probe(cover);
      assert.equal(still.video.codec_name, 'mjpeg');
      assert.equal(still.video.width, 1080);
      assert.equal(still.video.height, 1920);

      // 渲染中的临时文件改名成正式文件后不留残余
      const left = (await readdir(path.dirname(out))).filter((name) => name.includes('.rendering-'));
      assert.deepEqual(left, []);
    });
  }

  // 高频（音效）或配乐那个音的平均音量，dB
  const loudness = async (file: string, startS: number, seconds: number, filter: string) => {
    const {stderr} = await promisify(execFile)('ffmpeg', ['-hide_banner', '-ss', String(startS), '-t', String(seconds), '-i', file, '-af', `${filter},volumedetect`, '-f', 'null', '-']);
    return Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)?.[1]);
  };

  test('showcase：版式、标注、进度标签、关系图、顶部大字、配乐和音效', async () => {
    const out = path.join(root, 'final', '成片-showcase.mp4');
    const run = await vcRender(['--props', path.join(dirs.showcase, 'props.json'), '--assets', dirs.showcase, '--out', out], {
      VC_WORKSPACE: path.join(dirs.showcase, 'ws'),
    });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastJson(run.stdout), {out, durationMs: 15000, frames: 450});
    const media = await probe(out);
    assert.equal(Number(media.video.nb_frames), 450);
    assert.equal(media.audio?.codec_name, 'aac');
    // 0.3 秒点名的 whoosh、8.2 秒盖章：高频比粗剪片原声响得多；2 秒处配乐（277Hz）比原声响
    const aRoll = path.join(dirs.showcase, 'cut', 'a-roll.mp4');
    for (const at of [0.25, 8.15]) {
      const mixed = await loudness(out, at, 0.4, 'highpass=f=1500');
      const plain = await loudness(aRoll, at, 0.4, 'highpass=f=1500');
      assert.ok(mixed - plain > 10, `${at} 秒的音效：${mixed} dB，原声 ${plain} dB`);
    }
    assert.ok((await loudness(out, 2, 1, 'bandpass=f=277:w=20')) - (await loudness(aRoll, 2, 1, 'bandpass=f=277:w=20')) > 1.5);
  });

  // 新片型和仿 CNT-0005 的不记用量（VC_WORKSPACE 指到没有 .video-core 的目录），免得影响下面的用量计数
  const noUsage = () => ({VC_WORKSPACE: path.join(root, 'no-usage')});

  for (const c of [
    {name: 'quote-cards（知识卡片）：文字摘录和截图、圈划高亮、盖章、配音和字幕、片尾、封面', props: 'quote-knowledge.json', label: 'quote'},
    {name: 'data-cards（商务稳重）：大数字滚动、涨跌、对比条、配音和字幕、片尾、封面', props: 'data-business.json', label: 'data'},
  ]) {
    test(c.name, async () => {
      const out = path.join(root, 'final', `成片-${c.label}.mp4`);
      const cover = path.join(root, 'final', `封面-${c.label}.jpg`);
      const run = await vcRender(['--props', path.join(dirs.templates, c.props), '--assets', dirs.templates, '--out', out, '--cover', cover], noUsage());
      assert.equal(run.code, 0, run.stderr);
      // 配音 9 秒 + 片尾 1 秒
      assert.deepEqual(lastJson(run.stdout), {out, durationMs: 10000, frames: 300, cover});
      assert.doesNotMatch(run.stderr, /字体文件缺失/);
      const media = await probe(out);
      assert.equal(media.video.width, 1080);
      assert.equal(media.video.height, 1920);
      assert.equal(Number(media.video.nb_frames), 300);
      assert.equal(media.audio?.codec_name, 'aac');
      // 配音（196Hz）混进去了
      assert.ok((await loudness(out, 2, 2, 'bandpass=f=196:w=20')) > -40);
      assert.equal((await probe(cover)).video.height, 1920);
    });
  }

  test('仿 CNT-0005：艺术字标题、头像版式里的原文摘录卡（框、荧光笔、盖章），只靠风格和 props', async () => {
    const env = {VC_WORKSPACE: path.join(dirs.cnt0005, 'ws')};
    const out = path.join(root, 'final', '成片-cnt0005.mp4');
    const cover = path.join(root, 'final', '封面-cnt0005.jpg');
    const run = await vcRender(['--props', path.join(dirs.cnt0005, 'props.json'), '--assets', dirs.cnt0005, '--out', out, '--cover', cover], env);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastJson(run.stdout), {out, durationMs: 16500, frames: 495, cover});
    assert.equal(Number((await probe(out)).video.nb_frames), 495);
  });

  test('--still：某一刻的一帧（jpg、png），超过片长取最后一帧', async () => {
    const env = {VC_WORKSPACE: path.join(dirs.cnt0005, 'ws')};
    const png = path.join(root, 'stills', 'cnt0005-9300.png');
    const run = await vcRender(['--still', '--props', path.join(dirs.cnt0005, 'props.json'), '--assets', dirs.cnt0005, '--at-ms', '9300', '--out', png], env);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastJson(run.stdout), {out: png, atMs: 9300, frame: 279});
    const still = await probe(png);
    assert.equal(still.video.codec_name, 'png');
    assert.equal(still.video.width, 1080);
    const jpg = path.join(root, 'stills', 'data-end.jpg');
    const end = await vcRender(['--still', '--props', path.join(dirs.templates, 'data-clean.json'), '--assets', dirs.templates, '--at-ms', '999999', '--out', jpg], noUsage());
    assert.equal(end.code, 0, end.stderr);
    assert.deepEqual(lastJson(end.stdout), {out: jpg, atMs: 9967, frame: 299});
  });

  test('--font-sheet：字体样张', async () => {
    const out = path.join(root, 'stills', 'fonts.jpg');
    const run = await vcRender(['--font-sheet', '--out', out], {});
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastJson(run.stdout), {out, missing: []});
    const still = await probe(out);
    assert.equal(still.video.width, 1080);
    assert.equal(still.video.height, 1920);
  });

  test('风格预览图：头像版式、上下分屏版式', async () => {
    for (const layout of ['avatar', 'split']) {
      const out = path.join(root, 'previews', `showcase-${layout}.jpg`);
      const run = await vcRender(['--preview', '--style', 'STY-0001', '--layout', layout, '--out', out], {VC_WORKSPACE: path.join(dirs.showcase, 'ws')});
      assert.equal(run.code, 0, run.stderr);
      assert.equal(lastJson(run.stdout).layout, layout);
      assert.equal((await probe(out)).video.height, 1920);
    }
  });

  test('风格预览图：示意底图、客户模板加视频帧', async () => {
    const sample = await vcRender(['--preview', '--style', 'knowledge', '--out', path.join(root, 'previews', 'knowledge.jpg')], {
      VC_WORKSPACE: workspace,
    });
    assert.equal(sample.code, 0, sample.stderr);
    assert.deepEqual(lastJson(sample.stdout), {out: path.join(root, 'previews', 'knowledge.jpg'), style: 'knowledge', name: '知识卡片'});

    await mkdir(path.join(workspace, 'operations', 'styles'), {recursive: true});
    await writeFile(
      path.join(workspace, 'operations', 'styles', 'STY-0001.json'),
      JSON.stringify({name: '财税干货', base: 'knowledge', overrides: {colors: {accent: '#0F766E'}, cards: {bullet: 'check'}}}),
    );
    const out = path.join(root, 'previews', 'STY-0001.jpg');
    const framed = await vcRender(
      ['--preview', '--style', 'STY-0001', '--out', out, '--frame', path.join(dirs.landscape, 'cut', 'a-roll.mp4'), '--at-ms', '2000'],
      {VC_WORKSPACE: workspace},
    );
    assert.equal(framed.code, 0, framed.stderr);
    assert.equal(lastJson(framed.stdout).name, '财税干货');
    for (const file of [path.join(root, 'previews', 'knowledge.jpg'), out]) {
      const still = await probe(file);
      assert.equal(still.video.width, 1080);
      assert.equal(still.video.height, 1920);
    }
  });

  test('读不到的客户模板：退出码 1，指出 style', async () => {
    const props = path.join(root, 'sty-props.json');
    await writeFile(props, JSON.stringify({aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题', style: 'STY-0404'}));
    const run = await vcRender(['--props', props, '--assets', dirs.portrait, '--out', path.join(root, 'x.mp4')], {VC_WORKSPACE: workspace});
    assert.equal(run.code, 1);
    assert.match(run.stderr, /style：找不到风格文件 .*STY-0404\.json/);
  });

  test('每次渲染成片记一行用量，预览图不记', async () => {
    const lines = (await readFile(path.join(workspace, '.video-core', 'usage.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, cases.length);
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(first.kind, 'render');
    assert.equal(first.seconds, 17);
    assert.ok(typeof first.durationMs === 'number' && first.durationMs > 0);
    assert.match(String(first.ts), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);
    assert.equal((JSON.parse(lines.at(-1)!) as Record<string, unknown>).seconds, 9.5);
  });

  test('素材缺了：退出码 1，stderr 说清楚，stdout 没有 JSON', async () => {
    const props = path.join(root, 'bad-props.json');
    await writeFile(props, JSON.stringify({aRoll: 'cut/没有.mp4', captions: 'cut/captions.json', title: '标题'}));
    const run = await vcRender(['--props', props, '--assets', dirs.portrait, '--out', path.join(root, 'x.mp4')], {
      VC_WORKSPACE: workspace,
    });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /aRoll：找不到文件 .*没有\.mp4/);
    assert.equal(run.stdout, '');
  });

  test('参数不对：退出码 2', async () => {
    const run = await vcRender(['--props', 'p.json'], {});
    assert.equal(run.code, 2);
    assert.match(run.stderr, /缺少参数/);
  });
});
