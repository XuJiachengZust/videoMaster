// vc cut（口播粗剪）：test_talking_cut.py 的用例搬过来，外加命令行这一层（最后一行 JSON、退出码）。
// 要真出片的用例用 ffmpeg 现生成测试视频，本机没有 ffmpeg 就跳过。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { captions } from '../src/tools/cut/captions.ts';
import { run } from '../src/tools/cut/cli.ts';
import { Exit, realDeps, segmentsOf, type Deps } from '../src/tools/cut/common.ts';
import { plan, planCut } from '../src/tools/cut/plan.ts';
import { jsonLoads, type PyVal } from '../src/tools/cut/py.ts';
import { render, verify } from '../src/tools/cut/render.ts';
import { CUTS, gap, HAS_FFMPEG, makeVideo, probeMedia, psnr, pyJson, tmp, word, WORDS } from './parity/cut/fixtures.ts';

const py = (v: unknown): PyVal => jsonLoads(pyJson(v));
const deps = (cwd: string): Deps => realDeps(cwd, process.env);

function io(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, env: process.env, out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) }, stdout: () => out.join(''), stderr: () => err.join('') };
}

const lastJson = (stdout: string) => JSON.parse(stdout.trim().split('\n').at(-1)!);

const seg = (i: number, start: number, end: number, timeline: number, rate = 1) => ({
  id: `a-roll-${String(i).padStart(4, '0')}`,
  source: 'input/source.mp4',
  sourceStart: start,
  sourceEnd: end,
  timelineStart: timeline,
  trackId: 'a-roll',
  playbackRate: rate,
});

let root = '';
let job = '';
const write = (name: string, data: unknown) => writeFileSync(join(job, name), pyJson(data));
const read = (name: string) => JSON.parse(readFileSync(join(job, name), 'utf8'));

function useJob(name = 'CNT-0001-take') {
  beforeEach(() => {
    root = tmp();
    job = join(root, name);
    mkdirSync(job, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
}

describe('captions', () => {
  useJob();
  beforeEach(() => {
    // 保留 0–2、3–5、6–7 秒；2–3、5–6 秒被剪掉
    write('edit-list.json', { duration: 5.0, segments: [seg(3, 6.0, 7.0, 4.0), seg(1, 0.0, 2.0, 0.0), seg(2, 3.0, 5.0, 2.0)] });
    write('cut-selection.json', { cutWordIds: ['g-1', 'w-3'] });
    write('transcript.json', {
      schemaVersion: 1,
      cues: [
        {
          id: 'cue-0001',
          words: [
            { id: 'g-1', text: '', start: 0.0, end: 0.2, isGap: true },
            word('w-1', '你', 0.2, 0.5),
            word('w-2', '好', 0.5, 0.8, { punctuation: '，' }),
            word('w-3', '删', 1.0, 1.3), // 账本里删了
            word('w-4', '跨', 1.8, 3.4), // 跨段：和第二段重叠更多
            word('w-5', '无', 2.2, 2.8), // 整个落在剪掉的 2–3 秒里
            { id: 'g-6', text: '', start: 5.0, end: 6.0, isGap: true }, // 没删的停顿也不出字幕
            word('w-blank', ' ', 5.2, 5.3),
          ],
        },
        { id: 'cue-0002', words: [word('w-7', '世', 6.5, 6.9, { punctuation: '。' })] },
        { id: 'cue-0003', words: [word('w-8', '界', 4.0, 4.2)] }, // 顺序在后，时间在前
      ],
    });
  });

  test('没删的词换算到粗剪时间线', () => {
    const r = captions(deps(root), job, null);
    const out = join(job, 'captions.json');
    assert.ok(r.message.includes(out));
    const caps = JSON.parse(readFileSync(out, 'utf8')) as { text: string; startMs: number; endMs: number; timestampMs: number; confidence: null }[];
    assert.deepEqual(caps.map((c) => c.text), ['你', '好，', '跨', '界', '世。']);
    const by = Object.fromEntries(caps.map((c) => [c.text, c]));
    assert.deepEqual([by['你'].startMs, by['你'].endMs], [200, 500]);
    assert.deepEqual([by['好，'].startMs, by['好，'].endMs], [500, 800]);
    // 1.8–3.4 和第一段重叠 0.2 秒、第二段 0.4 秒：归第二段，起点裁到 3.0 → 粗剪 2.0
    assert.deepEqual([by['跨'].startMs, by['跨'].endMs], [2000, 2400]);
    assert.deepEqual([by['界'].startMs, by['界'].endMs], [3000, 3200]);
    assert.deepEqual([by['世。'].startMs, by['世。'].endMs], [4500, 4900]);
    assert.equal(by['世。'].timestampMs, 4700);
    assert.ok(caps.every((c) => c.confidence === null));
    assert.deepEqual(caps.map((c) => c.startMs), [...caps.map((c) => c.startMs)].sort((a, b) => a - b));
    // 和 Python 一样：indent=1，末尾不带换行
    assert.ok(readFileSync(out, 'utf8').startsWith('[\n {\n  "text": "你",'));
    assert.ok(readFileSync(out, 'utf8').endsWith('\n]'));
  });

  test('指定输出路径', () => {
    const out = join(root, 'sub', 'caps.json');
    mkdirSync(join(root, 'sub'));
    captions(deps(root), job, out);
    assert.ok(existsSync(out));
    assert.ok(!existsSync(join(job, 'captions.json')));
  });

  test('命令行：打印的文字、最后一行 JSON', async () => {
    const t = io(root);
    assert.equal(await run(['captions', 'CNT-0001-take'], t.io), 0);
    const lines = t.stdout().trim().split('\n');
    assert.equal(lines[0], 'CNT-0001-take/captions.json：5 个词，粗剪片 5.00 秒');
    assert.deepEqual(lastJson(t.stdout()), { out: 'CNT-0001-take/captions.json', words: 5, duration: 5 });
  });
});

// 保留：第二遍前留 0.12 秒静音；长停顿压到 0.3 秒（前后各 0.15）；口吃处直接接上；呼吸和短停顿留着；
// 最后一个词后留 0.12 秒；片尾杂音和静音去掉
const KEEPS = [
  [1.88, 3.05],
  [4.35, 4.9],
  [5.1, 6.82],
];

describe('planCut', () => {
  const planOf = (words: unknown = WORDS, cuts: unknown = CUTS, duration = 10.0) => planCut(py(words), py(cuts), duration);

  test('录废的一遍、长停顿、口吃、片头片尾', () => {
    const r = planOf();
    assert.deepEqual(r.keeps, KEEPS);
    assert.deepEqual(r.removed, [
      [0.0, 1.88],
      [3.05, 4.35],
      [4.9, 5.1],
      [6.82, 10.0],
    ]);
    assert.deepEqual(r.cutWordIds, ['g-000001', 'w-000002', 'w-000003', 'g-000004', 'g-000008', 'g-000009', 'w-000011', 'g-000017', 'g-000018', 'g-000019']);
    assert.equal(r.text, '我们今天聊剪辑， ‖ 我觉得很重要。');
    const st = r.stats;
    assert.deepEqual([st.duration, st.segments, st.cutWords, st.pauses], [3.44, 3n, 3n, 1n]);
    assert.deepEqual([st.cutSeconds, st.pauseSeconds, st.edgeSeconds], [0.8, 1.3, 4.46]);
    assert.ok(Math.abs(st.cutSeconds + st.pauseSeconds + st.edgeSeconds - st.removedSeconds) < 0.0005);
    assert.deepEqual([st.keptSounds, st.keptSoundSeconds], [1n, 0.3]);
  });

  test('cutSpans 和逐个列编号效果一样', () => {
    assert.deepEqual(planOf(WORDS, { ...CUTS, cutWordIds: ['w-000002', 'w-000003', 'w-000011'], cutSpans: [] }).keeps, KEEPS);
  });

  test('只给 cutWordIds 时用缺省参数', () => {
    const r = planOf(WORDS, { cutWordIds: [] });
    // 默认停顿最长 300 毫秒、首尾 120 毫秒；第一遍没删，片头从它前面 0.12 秒开始
    assert.equal(r.keeps[0][0], 0.48);
    assert.equal(r.stats.cutWords, 0n);
    assert.ok(r.text.includes('我们今天我们今天聊简机，我我觉得很重要。'));
  });

  test('只超出一点的停顿不剪', () => {
    const words = [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.65), word('w-3', '乙', 0.65, 1.0)];
    // 0.35 秒只比 0.3 秒多 0.05，省不到两帧，不剪；0.4 秒就剪
    assert.deepEqual(planOf(words, { cutWordIds: [] }, 1.0).keeps, [[0.0, 1.0]]);
    words[1].end = words[2].start = 0.7;
    assert.deepEqual(planOf(words, { cutWordIds: [] }, 1.0).keeps, [
      [0.0, 0.45],
      [0.55, 1.0],
    ]);
  });

  test('挨着删掉内容的没转出字的声音一起去掉', () => {
    const words = [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.5), word('w-3', '错', 0.8, 1.0), word('w-4', '乙', 1.0, 1.3)];
    const r = planOf(words, { cutWordIds: ['w-3'], edgePadMs: 100 }, 1.3);
    assert.deepEqual(r.keeps, [
      [0.0, 0.4],
      [1.0, 1.3],
    ]);
    assert.equal(r.text, '甲 ‖ 乙');
  });

  test('直接删停顿项、参数写 0', () => {
    const words = [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.5), word('w-3', '乙', 0.5, 0.8)];
    assert.deepEqual(planOf(words, { cutWordIds: ['g-2'] }, 0.8).keeps, [
      [0.0, 0.3],
      [0.5, 0.8],
    ]);
    words[1].end = words[2].start = 1.5;
    words[2].end = 1.8;
    assert.deepEqual(planOf(words, { cutWordIds: [], maxPauseMs: 0 }, 1.8).keeps, [
      [0.0, 0.3],
      [1.5, 1.8],
    ]);
  });

  test('tighten 为 false 时只删指定的', () => {
    const r = planOf(WORDS, { cutWordIds: ['w-000011'], tighten: false });
    // 片头静音、长停顿、片尾杂音都留着，只有口吃那个词去掉
    assert.deepEqual(r.keeps, [
      [0.0, 4.9],
      [5.1, 10.0],
    ]);
    assert.equal(r.stats.removedSeconds, 0.2);
  });

  test('写错的 cuts.json 直接报错', () => {
    const cases: [unknown, string][] = [
      [{ cutWordIds: ['w-999'] }, 'w-999'],
      [{ cutWordIds: [], cutSpans: [{ from: 'w-000005', to: 'w-000002' }] }, '后面'],
      [{ cutSpans: [{ from: 'g-000001', to: 'g-000019' }] }, '一个词都不剩'],
      [{ cutWordIds: [], maxPauseMs: -1 }, 'maxPauseMs'],
      [{ cutWordIds: [], edgePadMs: '120' }, 'edgePadMs'],
      [{ cutWordIds: [], tighten: 'no' }, 'tighten'],
      [{ cutWordIds: [], corrections: [{ wordId: 'g-000001', text: '字' }] }, '停顿项'],
      [{ cutWordIds: [], corrections: [{ wordId: 'w-000005' }] }, 'text'],
    ];
    for (const [cuts, hint] of cases) {
      assert.throws(() => planOf(WORDS, cuts), (err: unknown) => err instanceof Exit && err.message.includes(hint), hint);
    }
  });
});

describe('plan 建任务目录', () => {
  let video = '';
  let wordsPath = '';
  let cutsPath = '';
  beforeEach(() => {
    root = tmp();
    job = join(root, 'data/media/CNT-0001/edit/cut');
    video = join(root, 'data/media/CNT-0001/uploads/20261027-口播.mp4');
    mkdirSync(join(root, 'data/media/CNT-0001/uploads'), { recursive: true });
    writeFileSync(video, 'not really a video');
    wordsPath = `${video}.work/words.json`;
    mkdirSync(`${video}.work`);
    writeFileSync(wordsPath, pyJson(WORDS));
    cutsPath = join(root, 'cuts.json');
    writeFileSync(cutsPath, pyJson(CUTS));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('写出的任务目录 captions 直接能读', async () => {
    const r = await plan(deps(root), job, video, wordsPath, cutsPath, 10.0);
    assert.ok(r.message.includes('原片 10.00 秒 → 粗剪 3.44 秒，3 段'));
    assert.ok(r.message.includes('我们今天聊剪辑， ‖ 我觉得很重要。'));

    const project = read('project.json');
    assert.equal(project.inputVideo, '../../uploads/20261027-口播.mp4');
    assert.equal(project.artifacts.words, '../../uploads/20261027-口播.mp4.work/words.json');
    assert.deepEqual(read('cuts.json'), CUTS); // 删词决定复制进任务目录

    const edit = read('edit-list.json');
    assert.equal(edit.duration, 3.44);
    assert.deepEqual(
      edit.segments.map((s: { sourceStart: number; sourceEnd: number; timelineStart: number }) => [s.sourceStart, s.sourceEnd, s.timelineStart]),
      [
        [1.88, 3.05, 0.0],
        [4.35, 4.9, 1.17],
        [5.1, 6.82, 1.72],
      ],
    );
    assert.ok(edit.segments.every((s: { source: string; playbackRate: number }) => s.source === project.inputVideo && s.playbackRate === 1));
    assert.equal(segmentsOf(deps(root), job).segs.length, 3);
    // 数字的写法和 Python 一样：0.0 不写成 0，int 不带小数点
    const raw = readFileSync(join(job, 'edit-list.json'), 'utf8');
    assert.ok(raw.includes('"timelineStart": 0.0,') && raw.includes('"playbackRate": 1\n') && raw.endsWith('}\n'));

    const selection = read('cut-selection.json');
    assert.ok(selection.cutWordIds.includes('w-000011'));
    assert.deepEqual(selection.cutRanges[0], { start: 0.0, end: 1.88 });
    assert.deepEqual(selection.params, { maxPauseMs: 300, edgePadMs: 120, tighten: true });

    const transcript = read('transcript.json');
    const flat = transcript.cues.flatMap((c: { words: { id: string }[] }) => c.words);
    assert.deepEqual(flat.map((w: { id: string }) => w.id), WORDS.map((w) => w.id)); // 一个不少，顺序不变
    const fixed = flat.find((w: { id: string }) => w.id === 'w-000010');
    assert.deepEqual([fixed.text, fixed.punctuation, fixed.start, fixed.end], ['剪辑', '，', 4.5, 4.9]);
    // 停顿后的词另起一条，句末标点后断开
    assert.deepEqual(
      transcript.cues.map((c: { words: { id: string }[] }) => c.words.map((w) => w.id.slice(-2))),
      [['01'], ['02', '03', '04'], ['05', '06', '07', '08', '09'], ['10', '11', '12', '13', '14', '15'], ['16'], ['17', '18', '19']],
    );
    assert.equal(transcript.cues[4].start, 6.3);

    captions(deps(root), job, null);
    const caps = read('captions.json');
    assert.deepEqual(caps.map((c: { text: string }) => c.text), ['我们', '今天', '聊', '剪辑，', '我', '觉得', '很', '重要。']);
    assert.deepEqual(
      caps.map((c: { startMs: number; endMs: number }) => [c.startMs, c.endMs]),
      [
        [120, 420],
        [420, 720],
        [720, 1020],
        [1320, 1720],
        [1720, 1920],
        [1920, 2220],
        [2520, 2720],
        [2920, 3320],
      ],
    );
    assert.ok(caps.at(-1).endMs <= Math.round(edit.duration * 1000));
  });

  test('重跑：createdAt 不变，上一次的产物标为过期', async () => {
    await plan(deps(root), job, video, wordsPath, cutsPath, 10.0);
    const created = read('project.json').createdAt;
    assert.match(created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);
    captions(deps(root), job, null);
    writeFileSync(cutsPath, pyJson({ ...CUTS, maxPauseMs: 1000 }));
    const r = await plan(deps(root), job, video, wordsPath, cutsPath, 10.0);
    assert.ok(r.message.includes('captions.json 是上一次的'));
    assert.deepEqual(r.stale, ['captions.json']);
    assert.equal(read('project.json').createdAt, created);
    assert.equal(read('cut-selection.json').params.maxPauseMs, 1000);
  });

  test('缺输入', async () => {
    await assert.rejects(plan(deps(root), job, video, wordsPath, null, 10.0), (err: unknown) => err instanceof Exit && err.message.includes('cutWordIds'));
    await assert.rejects(plan(deps(root), job, join(root, '没有.mp4'), wordsPath, cutsPath, 10.0), (err: unknown) => err instanceof Exit && err.message.includes('找不到原片'));
  });
});

describe('edit-list 出错', () => {
  useJob();
  test('没有保留片段', () => {
    write('edit-list.json', { segments: [] });
    assert.throws(() => segmentsOf(deps(root), job), Exit);
  });
  test('有变速片段', () => {
    write('edit-list.json', { segments: [seg(1, 0.0, 1.0, 0.0), seg(2, 2.0, 3.0, 1.0, 2)] });
    assert.throws(() => segmentsOf(deps(root), job), /变速/);
  });
  test('没有 edit-list.json', () => {
    assert.throws(() => segmentsOf(deps(root), job), /读不了 .*edit-list\.json：\[Errno 2\] No such file or directory/);
  });
});

describe('命令行', () => {
  useJob();
  test('参数不对退出码 2，用法和 argparse 一样', async () => {
    const t = io(root);
    assert.equal(await run(['plan'], t.io), 2);
    assert.equal(t.stderr(), 'usage: vc cut plan [-h] --video VIDEO --words WORDS [--cuts CUTS] job\nvc cut plan: error: the following arguments are required: job, --video, --words\n');
    assert.equal(t.stdout(), '');
    const h = io(root);
    assert.equal(await run(['render', '--help'], h.io), 0);
    assert.ok(h.stdout().startsWith('usage: vc cut render [-h] --out OUT [--fps FPS] job\n'));
  });

  test('sys.exit 式的失败：stderr 一行，退出码 1，没有 JSON', async () => {
    const t = io(root);
    assert.equal(await run(['plan', 'CNT-0001-take', '--video', 'nope.mp4', '--words', 'w.json'], t.io), 1);
    assert.equal(t.stderr(), '找不到原片 nope.mp4\n');
    assert.equal(t.stdout(), '');
  });

  test('原版会抛异常的输入：打最后一行，退出码 1', async () => {
    writeFileSync(join(root, 'v.mp4'), 'x');
    writeFileSync(join(root, 'w.json'), '[{"id": "w-1", "text": "甲", "end": 1.0}]');
    writeFileSync(join(root, 'c.json'), '{"cutWordIds": []}');
    const t = io(root);
    const env = { ...process.env };
    const code = await run(['plan', 'job', '--video', 'v.mp4', '--words', 'w.json', '--cuts', 'c.json'], t.io, { ...deps(root), env, which: () => '/bin/ffprobe', exec: async () => ({ code: 0, stdout: '{"streams": [{"codec_type": "video", "duration": "2.0"}, {"codec_type": "audio", "duration": "2.0"}]}', stderr: '' }) });
    assert.equal(code, 1);
    assert.equal(t.stderr(), "KeyError: 'start'\n");
  });

  test('plan 的最后一行 JSON', async () => {
    writeFileSync(join(root, 'v.mp4'), 'x');
    writeFileSync(join(root, 'words.json'), pyJson(WORDS));
    writeFileSync(join(root, 'cuts.json'), pyJson(CUTS));
    const t = io(root);
    const fake: Deps = {
      ...deps(root),
      which: () => '/bin/ffprobe',
      exec: async () => ({ code: 0, stdout: '{"streams": [{"codec_type": "video", "duration": "10.000000"}, {"codec_type": "audio", "duration": "10.005000"}]}', stderr: '' }),
    };
    assert.equal(await run(['plan', 'edit/cut', '--video', 'v.mp4', '--words', 'words.json', '--cuts', 'cuts.json'], t.io, fake), 0);
    const lines = t.stdout().trim().split('\n');
    assert.equal(lines[0], 'edit/cut：原片 10.00 秒 → 粗剪 3.44 秒，3 段');
    assert.equal(lines[4], '我们今天聊剪辑， ‖ 我觉得很重要。');
    assert.deepEqual(lastJson(t.stdout()), {
      job: 'edit/cut',
      editList: 'edit/cut/edit-list.json',
      sourceDuration: 10,
      duration: 3.44,
      segments: 3,
      cutWords: 3,
      cutSeconds: 0.8,
      pauses: 1,
      pauseSeconds: 1.3,
      edgeSeconds: 4.46,
      removedSeconds: 6.56,
      keptSounds: 1,
      keptSoundSeconds: 0.3,
      stale: [],
    });
  });
});

describe('render（真出片）', { skip: HAS_FFMPEG ? false : '本机没有 ffmpeg／ffprobe' }, () => {
  const SEGMENTS: [number, number][] = [
    [0.5, 1.3],
    [2.0, 2.4],
    [4.1, 5.9],
  ];
  let total = 0;
  let source = '';
  useJob();
  beforeEach(() => {
    source = join(job, 'input/source.mp4');
    mkdirSync(join(job, 'input'));
    makeVideo(source, 6);
    write('project.json', { inputVideo: 'input/source.mp4' });
    let timeline = 0;
    const segs = SEGMENTS.map(([s, e], i) => {
      const x = seg(i + 1, s, e, Math.round(timeline * 1e6) / 1e6);
      timeline += e - s;
      return x;
    });
    total = timeline;
    write('edit-list.json', { duration: timeline, segments: segs });
  });

  test('出片和计划一致，画面对得上', async () => {
    const out = join(root, 'out', '粗剪.mp4');
    const r = await render(deps(root), job, out, null);
    assert.ok(r.message.includes('画面声音时长一致'));
    const m = probeMedia(out);
    assert.ok(Math.abs(m.frames - Math.round(total * 30)) <= 1);
    assert.ok(Math.abs(m.video - total) <= 1.5 / 30);
    assert.ok(Math.abs(m.audio - total) <= 0.05);
    // 第三段中间：粗剪 1.2 + 0.9 = 2.1 秒，对应原片 4.1 + 0.9 = 5.0 秒
    const match = psnr(out, 2.1, source, 5.0);
    const later = psnr(out, 2.1, source, 5.3);
    assert.ok(match > later + 5, `${match} ${later}`);
  });

  test('plan 建的任务目录直接给 render 和 captions 用', async () => {
    const src = join(root, 'uploads/口播.mp4');
    mkdirSync(join(root, 'uploads'));
    makeVideo(src, 10, '180x320');
    writeFileSync(join(root, 'words.json'), pyJson(WORDS));
    writeFileSync(join(root, 'cuts.json'), pyJson(CUTS));
    const t = io(root);
    assert.equal(await run(['plan', 'edit/cut', '--video', 'uploads/口播.mp4', '--words', 'words.json', '--cuts', 'cuts.json'], t.io), 0, t.stderr());
    assert.ok(t.stdout().includes('粗剪 3.44 秒，3 段'));
    const r = io(root);
    assert.equal(await run(['render', 'edit/cut', '--out', 'edit/cut/a-roll.mp4'], r.io), 0, r.stderr());
    assert.ok(r.stdout().includes('画面声音时长一致'));
    const info = lastJson(r.stdout());
    assert.equal(info.out, 'edit/cut/a-roll.mp4');
    assert.equal(info.segments, 3);
    const m = probeMedia(join(root, 'edit/cut/a-roll.mp4'));
    assert.ok(Math.abs(m.video - 3.44) <= 1.5 / 30);
    assert.ok(Math.abs(m.audio - 3.44) <= 0.05);
    // 第三段中间：粗剪 1.72 + 0.86 = 2.58 秒，对应原片 5.1 + 0.86 = 5.96 秒
    const out = join(root, 'edit/cut/a-roll.mp4');
    assert.ok(psnr(out, 2.58, src, 5.96) > psnr(out, 2.58, src, 6.26) + 5);
    const c = io(root);
    assert.equal(await run(['captions', 'edit/cut'], c.io), 0);
    assert.equal(JSON.parse(readFileSync(join(root, 'edit/cut/captions.json'), 'utf8')).length, 8);
  });

  test('核对：和计划对不上就报错', async () => {
    const out = join(root, '粗剪.mp4');
    await render(deps(root), job, out, null);
    await assert.rejects(verify(deps(root), out, total + 1.0, 30n, BigInt(Math.round((total + 1.0) * 30)), 3), (err: unknown) => err instanceof Exit && err.message.includes('对不上'));
  });
});
