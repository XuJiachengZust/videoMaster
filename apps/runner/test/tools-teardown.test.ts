// vc teardown（src/tools/teardown/）：test_teardown.py 的用例照搬（逐词、停顿、DTW 预设、分句、--transcribe-only），
// 外加 Node 版自己的约定（最后一行 JSON、参数错误、路径解析）。和 Python 版逐项对比的在 tools-teardown-golden／-parity。
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { clauses, dtwPreset, SKIPPED, WORD_MIN, words } from '../src/tools/teardown/core.ts';
import { pyResolve, seDecode, seEncode, type PyDict, type PyValue } from '../src/tools/teardown/py.ts';
import { FFMPEG, FFPROBE, makeBin, makeMedia, runNode, tmpDir, type Media } from './parity/teardown/fixtures.ts';

/** whisper.cpp 把半个字的 token 原样写成字节，读进来是 surrogateescape 的孤立代理项。 */
const raw = (b: Uint8Array) => seDecode(b);
const SHU = Buffer.from('术');

function tok(text: string, start: number, end: number, p = 0.9, dtw = -1): PyDict {
  return { text, offsets: { from: start, to: end }, p, t_dtw: dtw };
}

// “技术”的“术”被切成两半；Chat+GPT、3+.+5 要拼回；“吗?”带标点；第二段开头是特殊 token
const WHISPER: PyValue = {
  transcription: [
    { tokens: [tok('[_BEG_]', 0, 0), tok('有', 0, 200), tok('技', 200, 400, 0.9, 30), tok(raw(SHU.subarray(0, 2)), 400, 500, 0.5), tok(raw(SHU.subarray(2)), 500, 600, 0.8), tok(',', 600, 900), tok(' Chat', 900, 1000), tok('GPT', 1000, 1200), tok('3', 1200, 1300), tok('.', 1300, 1350), tok('5', 1350, 1500), tok('[_TT_75]', 1500, 1500)] },
    { tokens: [tok('[_BEG_]', 1500, 1500), tok('你是', 1500, 1800), tok('吗?', 1800, 2000), tok('。', 2000, 2100), tok(' ', 2100, 2100), tok('AI', 2100, 2300), tok('.', 2300, 2400)] },
  ],
};

// 真实片段的样子（CNT-0017 实测）：开头 0–0.5 静音，“时”的偏移是零长度，DTW 比起音晚约 0.15 秒，
// 1.32–1.487 的短静音让出两侧后不到 0.1 秒，2.0–2.6 一段停顿，4.0 到片尾静音
const DTW_DATA: PyValue = {
  transcription: [{ tokens: [tok('[_BEG_]', 0, 0), tok('AI', 120, 300, 0.9, 72), tok('时', 450, 450, 0.9, 96), tok('代', 510, 600, 0.9, 110), tok(',', 600, 800, 0.9, 130), tok('最', 900, 1050, 0.9, 164), tok('该', 1050, 1150, 0.9, 184), tok('。', 1150, 1300, 0.9, 200), tok('好', 2600, 2800, 0.9, 300)] }],
};
const DTW_SILENCE: [number, number][] = [[0.0, 0.5], [1.32, 1.487], [2.0, 2.6], [4.0, 6.5]];

const spans = (entries: PyDict[]) => entries.map((e) => [e.text, e.start, e.end]);
const data = (texts: [string, number, number, number?][]): PyValue => ({ transcription: [{ tokens: texts.map(([t, a, b, d]) => tok(t, a, b, 0.9, d ?? -1)) }] });

describe('words：逐词和停顿（test_teardown.py WordsTest）', () => {
  test('token 拼成词，标点记到前一个词', () => {
    const entries = words(WHISPER, 10.0);
    assert.deepEqual(entries.map((w) => [w.text, w.punctuation]), [['有', undefined], ['技', undefined], ['术', ','], ['ChatGPT3.5', undefined], ['你是', undefined], ['吗', '?。'], ['AI', '.']]);
    assert.deepEqual(entries.map((w) => w.id), Array.from({ length: 7 }, (_, i) => `w-${String(i + 1).padStart(6, '0')}`));
    assert.equal(entries[2].confidence, 0.5); // 半个字拼起来取较低的概率
    // 没有静音信息：不出停顿项，词首尾相接铺满整段，没有零长度
    assert.deepEqual([entries[0].start, entries[entries.length - 1].end], [10.0, 12.4]);
    for (let i = 0; i + 1 < entries.length; i++) assert.equal(entries[i].end, entries[i + 1].start);
    assert.ok(entries.every((w) => (w.end as number) - (w.start as number) >= WORD_MIN - 1e-9));
  });

  test('DTW 词铺满说话区段，停顿只来自静音', () => {
    const entries = words(DTW_DATA, 0, 6.5, DTW_SILENCE);
    assert.deepEqual(spans(entries), [
      ['', 0.0, 0.46], ['AI', 0.46, 0.84], ['时', 0.84, 0.98], ['代', 0.98, 1.52], ['最', 1.52, 1.72],
      ['该', 1.72, 2.04], ['', 2.04, 2.56], ['好', 2.56, 4.04], ['', 4.04, 5.04], ['', 5.04, 6.04], ['', 6.04, 6.5],
    ]);
    assert.deepEqual(entries.map((e) => e.id), ['g-000001', 'w-000002', 'w-000003', 'w-000004', 'w-000005', 'w-000006', 'g-000007', 'w-000008', 'g-000009', 'g-000010', 'g-000011']);
    assert.equal(entries[3].punctuation, ',');
    assert.equal(entries[5].punctuation, '。');
    assert.deepEqual(entries.filter((e) => !e.isGap).map((e) => e.timestampMs), [720n, 960n, 1100n, 1640n, 1840n, 3000n]);
    assert.deepEqual(entries[0], { id: 'g-000001', text: '', start: 0.0, end: 0.46, isGap: true, startMs: 0n, endMs: 460n, timestampMs: null, confidence: null });
  });

  test('锚点落在静音里归下一段，锚点不倒退', () => {
    const entries = words(data([['甲', 0, 100, 20], ['乙', 100, 200, 150], ['丙', 200, 300, 140]]), 0, 3.0, [[1.0, 2.0]]);
    assert.deepEqual(spans(entries), [['甲', 0.0, 1.04], ['', 1.04, 1.96], ['乙', 1.96, 2.0], ['丙', 2.0, 3.0]]);
  });

  test('没分到词的说话区段不出任何项', () => {
    const entries = words(data([['甲', 0, 0, 120], ['乙', 0, 0, 150]]), 0, 3.0, [[0.5, 1.0], [2.0, 2.5]]);
    assert.deepEqual(spans(entries), [['', 0.54, 0.96], ['甲', 0.96, 1.38], ['乙', 1.38, 2.04], ['', 2.04, 2.46]]);
  });

  test('区段太短就平分，不出零长度', () => {
    const entries = words(data([...'一二三四五'].map((c): [string, number, number, number] => [c, 0, 0, 100])), 0, 3.0, [[0.0, 1.0], [1.1, 3.0]]);
    const ws = entries.filter((e) => !e.isGap);
    assert.deepEqual([ws[0].start, ws[ws.length - 1].end], [0.96, 1.14]);
    assert.ok(ws.every((w) => (w.end as number) > (w.start as number)));
    for (let i = 0; i + 1 < entries.length; i++) assert.ok((entries[i].end as number) <= (entries[i + 1].start as number));
  });

  test('整段静音或没有 DTW 时什么都不丢', () => {
    const d = data([['好', 2500, 2700], ['的', 2700, 2800]]);
    // 整段都检测成静音却有字：不出停顿项，词铺满整段
    assert.deepEqual(spans(words(d, 0, 4.0, [[0.0, 4.0]])), [['好', 0.0, 2.7], ['的', 2.7, 4.0]]);
    // 没有 DTW 时锚点用偏移，分界不提前
    assert.deepEqual(spans(words(d, 0, 4.0, [[0.0, 2.4]])), [['', 0.0, 1.0], ['', 1.0, 2.0], ['', 2.0, 2.36], ['好', 2.36, 2.7], ['的', 2.7, 4.0]]);
    assert.deepEqual(words({ transcription: [] }, 0, 5, [[0, 5]]), []);
  });

  test('DTW 预设按模型文件名认', () => {
    assert.equal(dtwPreset('/m/ggml-large-v3-turbo-q5_0.bin'), 'large.v3.turbo');
    assert.equal(dtwPreset('ggml-large-v3.bin'), 'large.v3');
    assert.equal(dtwPreset('ggml-medium.en-q8_0.bin'), 'medium.en');
    assert.equal(dtwPreset('ggml-small.bin'), 'small');
    assert.equal(dtwPreset('ggml-fake.bin'), null);
  });

  test('结尾没拼完的半个字记成替换字符', () => {
    const d: PyValue = { transcription: [{ tokens: [tok('好', 0, 100), tok(raw(SHU.subarray(0, 2)), 100, 200)] }] };
    assert.deepEqual(words(d, 0).map((w) => w.text), ['好', '\ufffd']);
  });

  test('分句仍按标点断开', () => {
    assert.equal(clauses(WHISPER, 0)[0].text, '有技术,');
  });

  test('surrogateescape：坏字节读成孤立代理项，写回原样', () => {
    const b = Buffer.from([0xe6, 0x9c, 0x41, 0xff, ...Buffer.from('术')]);
    assert.equal(seDecode(b), '\udce6\udc9cA\udcff术');
    assert.deepEqual(Buffer.from(seEncode(seDecode(b))), b);
    assert.throws(() => seEncode('\ud800'), /UnicodeEncodeError/);
  });
});

describe('pyResolve：和 Path.resolve() 一样先解符号链接再处理 ..', () => {
  let root: string;
  before(() => {
    root = tmpDir('vc-teardown-resolve-');
    mkdirSync(join(root, 'a/b'), { recursive: true });
    symlinkSync(join(root, 'a/b'), join(root, 'link'));
    writeFileSync(join(root, 'a/x.mp4'), '');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test('link/../x.mp4 是 a/x.mp4；不存在的部分照抄', () => {
    assert.equal(pyResolve('link/../x.mp4', root), join(root, 'a/x.mp4'));
    assert.equal(pyResolve(`${root}/link/./c/../d`, '/'), join(root, 'a/b/d'));
    assert.equal(pyResolve('nope/../y', root), join(root, 'y'));
    assert.equal(pyResolve('.', root), root);
  });
});

describe('vc teardown 命令（--transcribe-only 照搬 TranscribeOnlyTest）', { skip: !FFMPEG || !FFPROBE ? '没有 ffmpeg' : false }, () => {
  let root: string;
  let media: Media;
  let path: string;
  let pathNoWhisper: string;
  let payload: string;
  let model: string;
  let env: NodeJS.ProcessEnv;

  before(() => {
    root = tmpDir('vc-teardown-');
    media = makeMedia(join(root, 'media'));
    path = makeBin(join(root, 'bin'), true);
    pathNoWhisper = makeBin(join(root, 'bin2'), false);
    payload = join(root, 'whisper.json');
    writeFileSync(payload, seEncode(JSON.stringify(WHISPER)));
    model = join(root, 'ggml-fake.bin');
    writeFileSync(model, 'x');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  let dir: string;
  beforeEach(() => {
    dir = realpathSync(tmpDir('vc-teardown-out-'));
    env = { PATH: path, HOME: dir, TEARDOWN_WHISPER_MODEL: model, FAKE_WHISPER_JSON: payload };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const lastJson = (stdout: string) => JSON.parse(stdout.trimEnd().split('\n').at(-1)!);

  test('音频文件只出 words.json，不抽帧', async () => {
    const out = join(dir, 'out');
    const r = await runNode([media.voice, '--out', out, '--transcribe-only', '--start', '1'], dir, env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /停顿项来自音频静音检测/);
    assert.doesNotMatch(readFileSync(join(out, 'transcript.args'), 'utf8'), /-dtw/); // 认不出的模型不用 DTW
    const entries = JSON.parse(readFileSync(join(out, 'words.json'), 'utf8'));
    assert.deepEqual(new Set(Object.keys(entries[0])), new Set(['id', 'text', 'start', 'end', 'startMs', 'endMs', 'timestampMs', 'confidence']));
    assert.deepEqual([entries[0].id, entries[0].text, entries[0].start], ['w-000001', '有', 1.0]);
    // 停顿只来自 1.5–2.2 秒的静音（换算回原片时间、两侧各让 0.04 秒）
    const gaps = entries.filter((e: { isGap?: boolean }) => e.isGap);
    assert.equal(gaps.length, 1);
    assert.ok(Math.abs(gaps[0].start - 1.54) <= 0.03 && Math.abs(gaps[0].end - 2.16) <= 0.03, JSON.stringify(gaps[0]));
    assert.equal(entries.at(-1).end, 3.0);
    for (let i = 0; i + 1 < entries.length; i++) assert.ok(entries[i].end <= entries[i + 1].start && entries[i].end > entries[i].start);
    assert.ok(existsSync(join(out, 'transcript.srt')));
    assert.ok(!existsSync(join(out, 'frames')));
    assert.ok(!existsSync(join(out, 'audio-16k.wav')));
    // 最后一行 JSON
    assert.deepEqual(lastJson(r.stdout), { mode: 'transcribe-only', out, words: 'words.json', transcript: 'transcript.srt', clauses: 4, transcriptNote: lastJson(r.stdout).transcriptNote });
  });

  test('认得的模型带 DTW 跑 whisper', async () => {
    const known = join(dir, 'ggml-large-v3-turbo-q5_0.bin');
    writeFileSync(known, 'x');
    const out = join(dir, 'dtw');
    const r = await runNode([media.voice, '--out', out, '--transcribe-only'], dir, { ...env, TEARDOWN_WHISPER_MODEL: known });
    assert.equal(r.code, 0, r.stderr);
    assert.match(readFileSync(join(out, 'transcript.args'), 'utf8'), /-nfa -dtw large\.v3\.turbo/);
    assert.match(r.stdout, /词时间用 DTW/);
  });

  test('没有模型：退出码 3，清掉上次的 words.json', async () => {
    const out = join(dir, 'out');
    mkdirSync(out);
    writeFileSync(join(out, 'words.json'), '[]');
    const r = await runNode([media.voice, '--out', out, '--transcribe-only'], dir, { ...env, TEARDOWN_WHISPER_MODEL: join(dir, 'none.bin') });
    assert.equal(r.code, SKIPPED);
    assert.match(r.stderr, /未找到 whisper 模型/);
    assert.equal(r.stdout, '');
    assert.ok(!existsSync(join(out, 'words.json')));
  });

  test('没有 whisper-cli：退出码 3', async () => {
    const r = await runNode([media.voice, '--out', join(dir, 'o'), '--transcribe-only'], dir, { ...env, PATH: pathNoWhisper });
    assert.deepEqual([r.code, r.stderr], [SKIPPED, '未找到 whisper-cli，跳过转写\n']);
  });

  test('完整模式要有视频流', async () => {
    const r = await runNode([media.voice, '--out', join(dir, 'full')], dir, env);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--transcribe-only/);
  });

  test('完整模式：产物和最后一行 JSON', async () => {
    const out = join(dir, 'full');
    const r = await runNode([media.land, '--out', out], dir, env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^\[1\/4\] 检测切镜（00:00\.0–00:05\.5）…\n\[2\/4\] 抽取 \d+ 帧/);
    const summary = lastJson(r.stdout);
    const frames = readdirSync(join(out, 'frames'));
    assert.equal(summary.frames, frames.length);
    assert.ok(frames.some((f) => f.endsWith('_cut.jpg')));
    assert.deepEqual(summary.sheets, readdirSync(join(out, 'sheets')).map((f) => `sheets/${f}`));
    assert.deepEqual([summary.mode, summary.evidence, summary.evidenceJson, summary.cuts, summary.transcript, summary.words, summary.clauses], ['full', 'evidence.md', 'evidence.json', 2, 'transcript.srt', 'words.json', 4]);
    const info = JSON.parse(readFileSync(join(out, 'evidence.json'), 'utf8'));
    assert.equal(info.transcript_note, summary.transcriptNote);
    assert.match(info.generated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.match(readFileSync(join(out, 'evidence.md'), 'utf8'), /^# 拆解证据：land\.mp4\n/);
    // 再跑一遍不加 --force：拒绝覆盖
    const again = await runNode([media.land, '--out', out, '--no-transcribe'], dir, env);
    assert.deepEqual([again.code, again.stderr], [1, `${join(out, 'frames')} 已有内容；换一个 --out，或加 --force 覆盖 frames/ 和 sheets/\n`]);
  });

  test('参数：-h 打印帮助；出错打印用法、退出码 2；缺 ffmpeg 退出码 1', async () => {
    let r = await runNode(['-h'], dir, env);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^usage: vc teardown \[-h\] --out OUT/);
    r = await runNode([], dir, env);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /vc teardown: error: the following arguments are required: video, --out\n$/);
    r = await runNode([media.land, '--out', 'x', '--t', '1'], dir, env);
    assert.match(r.stderr, /ambiguous option: --t could match --threshold, --transcribe-only/);
    r = await runNode([media.land, '--out', 'x'], dir, { ...env, PATH: '/nonexistent' });
    assert.deepEqual([r.code, r.stderr], [1, '缺少 ffmpeg。macOS 可用 brew install ffmpeg whisper-cpp 安装。\n']);
  });
});
