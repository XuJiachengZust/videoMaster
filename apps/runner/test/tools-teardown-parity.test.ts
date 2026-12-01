// vc teardown 和 teardown.py 在命令行层面的对比：同一批 ffmpeg 现做的素材、同一个假 whisper-cli、同一个工作区，
// 各跑一遍，比退出码、stdout（Node 多出的最后一行 JSON 去掉）、stderr、输出目录里的文件清单和每个文件的字节
// （evidence.json／evidence.md 里的生成时间、transcript.args 里的输出目录先换成占位）。没有 python3 或 ffmpeg 时跳过。
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pyLoads, seEncode } from '../src/tools/teardown/py.ts';
import { FFMPEG, FFPROBE, makeBin, makeMedia, PYTHON, runNode, runPython, tmpDir, TEARDOWN_PY, type Media, type RunResult } from './parity/teardown/fixtures.ts';

const skip = !PYTHON || !FFMPEG || !FFPROBE ? '没有 python3 或 ffmpeg' : false;

const tok = (text: string, from: number, to: number, p: number | null = 0.9, dtw = -1) => ({ text, offsets: { from, to }, p, t_dtw: dtw });
/** test_teardown.py 的 WHISPER（“术”被切成两半，按 surrogateescape 写成原始字节）。 */
function whisperBytes(): Buffer {
  const half = (b: Buffer) => String.fromCharCode(...[...b].map((x) => 0xdc00 + x));
  const shu = Buffer.from('术');
  const data = {
    transcription: [
      { tokens: [tok('[_BEG_]', 0, 0), tok('有', 0, 200), tok('技', 200, 400, 0.9, 30), tok(half(shu.subarray(0, 2)), 400, 500, 0.5), tok(half(shu.subarray(2)), 500, 600, 0.8), tok(',', 600, 900), tok(' Chat', 900, 1000), tok('GPT', 1000, 1200), tok('3', 1200, 1300), tok('.', 1300, 1350), tok('5', 1350, 1500), tok('[_TT_75]', 1500, 1500)] },
      { tokens: [tok('[_BEG_]', 1500, 1500), tok('你是', 1500, 1800), tok('吗?', 1800, 2000), tok('。', 2000, 2100), tok(' ', 2100, 2100), tok('AI', 2100, 2300), tok('.', 2300, 2400)] },
    ],
  };
  return Buffer.from(seEncode(JSON.stringify(data)));
}
const DTW = { transcription: [{ tokens: [tok('[_BEG_]', 0, 0), tok('AI', 120, 300, 0.95, 72), tok('时', 450, 450, 0.8, 96), tok('代', 510, 600, 1, 110), tok(',', 600, 800, 0.9, 130), tok('最', 900, 1050, 0.7, 164), tok('该', 1050, 1150, null, 184), tok('。', 1150, 1300, 0.9, 200), tok('好', 2600, 2800, 0.9, 300)] }] };

type Scenario = {
  name: string;
  /** OUT 换成这次的输出目录。 */
  args: string[];
  env?: Record<string, string>;
  /** 不放假的 whisper-cli。 */
  noWhisper?: boolean;
  /** 跑之前在输出目录里放东西。 */
  prep?: (out: string) => void;
  /** 期望的退出码（顺带确认场景确实走到了要测的分支）。 */
  code: number;
};

describe('vc teardown 和 teardown.py 跑同一批素材', { skip }, () => {
  let root: string;
  let ws: string;
  let script: string;
  let media: Media;
  let pathWith: string;
  let pathWithout: string;
  const payloads: Record<string, string> = {};

  before(() => {
    root = tmpDir('vc-teardown-parity-');
    ws = join(root, 'ws');
    // Python 版拷进工作区：它按脚本位置找 data/media/whisper-models/，和 Node 版按工作区找的一样
    script = join(ws, '.agents/skills/video-teardown/scripts/teardown.py');
    mkdirSync(join(ws, '.agents/skills/video-teardown/scripts'), { recursive: true });
    copyFileSync(TEARDOWN_PY, script);
    mkdirSync(join(ws, '.video-core'), { recursive: true });
    mkdirSync(join(ws, 'data/media/whisper-models'), { recursive: true });
    writeFileSync(join(ws, 'data/media/whisper-models/ggml-large-v3-turbo-q5_0.bin'), 'x');
    writeFileSync(join(ws, 'data/media/whisper-models/ggml-tiny.bin'), 'x');
    mkdirSync(join(ws, 'models'));
    for (const m of ['ggml-fake.bin', 'ggml-small.bin', 'ggml-large-v3.bin']) writeFileSync(join(ws, 'models', m), 'x');
    media = makeMedia(join(ws, 'media'));
    mkdirSync(join(ws, 'media/deep'));
    symlinkSync(join(ws, 'media/deep'), join(ws, 'alias'));
    pathWith = makeBin(join(root, 'bin'), true);
    pathWithout = makeBin(join(root, 'bin-nowhisper'), false);
    const put = (name: string, data: Buffer) => {
      payloads[name] = join(root, `${name}.json`);
      writeFileSync(payloads[name], data);
    };
    put('whisper', whisperBytes());
    put('dtw', Buffer.from(JSON.stringify(DTW, null, 2)));
    // golden 里的随机 whisper 输出：挑几份能读的
    const golden = pyLoads(readFileSync(new URL('./parity/golden/teardown-words.json', import.meta.url), 'utf8')) as { cases: { name: string; whisper: string; load?: string }[] };
    for (const c of golden.cases.filter((x) => x.name.startsWith('random-') && !x.load).slice(0, 8)) put(c.name, Buffer.from(seEncode(c.whisper)));
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  const model = (name: string) => join(ws, 'models', name);
  const scenarios = (): Scenario[] => [
    { name: 'land-full', args: [media.land, '--out', 'OUT'], env: { TEARDOWN_WHISPER_MODEL: model('ggml-fake.bin'), FAKE_WHISPER_JSON: payloads.whisper }, code: 0 },
    { name: 'port-dtw-sheets', args: [media.port, '--out', 'OUT', '--start', '0.5', '--end', '4.5', '--interval', '0.5', '--cols', '3', '--rows', '2', '--width', '120'], env: { FAKE_WHISPER_JSON: payloads.dtw }, code: 0 },
    { name: 'land-no-transcribe-threshold', args: [media.land, '--out', 'OUT', '--no-transcribe', '--threshold', '0.05'], code: 0 },
    ...Object.keys(payloads)
      .filter((k) => k.startsWith('random-'))
      .map((k): Scenario => ({ name: `voice-${k}`, args: [media.voice, '--out', 'OUT', '--transcribe-only', '--start', '1', '--model', 'models/ggml-small.bin'], env: { FAKE_WHISPER_JSON: payloads[k] }, code: 0 })),
    { name: 'voice-silence-db-empty-prompt', args: [media.voice, '--out', 'OUT', '--transcribe-only', '--silence-db', '-30', '--prompt', '', '--lang', 'en'], env: { TEARDOWN_WHISPER_MODEL: model('ggml-fake.bin'), FAKE_WHISPER_JSON: payloads.whisper }, code: 0 },
    { name: 'voice-missing-model', args: [media.voice, '--out', 'OUT', '--transcribe-only'], env: { TEARDOWN_WHISPER_MODEL: join(ws, 'none.bin'), FAKE_WHISPER_JSON: payloads.whisper }, prep: (out) => (mkdirSync(out, { recursive: true }), writeFileSync(join(out, 'words.json'), '[]')), code: 3 },
    { name: 'voice-missing-whisper', args: [media.voice, '--out', 'OUT', '--transcribe-only'], noWhisper: true, code: 3 },
    { name: 'voice-full-mode', args: [media.voice, '--out', 'OUT'], code: 1 },
    { name: 'mute-full', args: [media.mute, '--out', 'OUT'], env: { FAKE_WHISPER_JSON: payloads.whisper }, code: 0 },
    { name: 'mute-transcribe-only', args: [media.mute, '--out', 'OUT', '--transcribe-only'], code: 1 },
    { name: 'voice-dtw-fallback', args: [media.voice, '--out', 'OUT', '--transcribe-only', '--model', model('ggml-large-v3.bin')], env: { FAKE_WHISPER_JSON: payloads.dtw, FAKE_WHISPER_DTW_FAIL: '1' }, code: 0 },
    { name: 'land-whisper-fails', args: [media.land, '--out', 'OUT'], env: { FAKE_WHISPER_JSON: payloads.whisper, FAKE_WHISPER_FAIL: '1' }, code: 0 },
    { name: 'voice-whisper-fails', args: [media.voice, '--out', 'OUT', '--transcribe-only'], env: { FAKE_WHISPER_JSON: payloads.whisper, FAKE_WHISPER_FAIL: '1' }, code: 1 },
    { name: 'land-frames-exist', args: [media.land, '--out', 'OUT', '--no-transcribe'], prep: (out) => (mkdirSync(join(out, 'frames'), { recursive: true }), writeFileSync(join(out, 'frames/old.jpg'), 'x')), code: 1 },
    {
      name: 'land-force-keeps-old-words',
      args: [media.land, '--out', 'OUT', '--no-transcribe', '--force', '--cols', '2', '--rows', '1'],
      prep: (out) => {
        mkdirSync(join(out, 'frames'), { recursive: true });
        mkdirSync(join(out, 'sheets'), { recursive: true });
        writeFileSync(join(out, 'frames/old.jpg'), 'x');
        writeFileSync(join(out, 'sheets/sheet-09.jpg'), 'x');
        writeFileSync(join(out, 'words.json'), '[]');
      },
      code: 0,
    },
    { name: 'end-before-start', args: [media.land, '--out', 'OUT', '--start', '3', '--end', '2'], code: 1 },
    { name: 'missing-file', args: ['media/nope.mp4', '--out', 'OUT'], code: 1 },
    { name: 'weird-args', args: ['--start=-1', '--end', '1e1', '--out=OUT', '--interval', '0', '--width', '0', '--ro', '2', 'alias/../land.mp4', '--no-trans'], code: 0 },
    { name: 'tilde-out-relative-video', args: ['media/port.mp4', '--out', '~/HOMEOUT', '--transcribe-only'], env: { FAKE_WHISPER_JSON: payloads.dtw }, code: 0 },
    { name: 'args-missing', args: [], code: 2 },
    { name: 'args-ambiguous', args: ['--t', '1', media.land, '--out', 'OUT'], code: 2 },
    { name: 'args-bad-float', args: ['--start', 'abc', media.land, '--out', 'OUT'], code: 2 },
    { name: 'args-sci-negative', args: ['--silence-db', '-3e1', media.land, '--out', 'OUT'], code: 2 },
    { name: 'args-mutex', args: ['--no-transcribe', '--transcribe-only', media.land, '--out', 'OUT'], code: 2 },
    { name: 'args-unknown', args: ['--foo=3', media.land, '--out', 'OUT', 'extra'], code: 2 },
    { name: 'args-bad-int', args: ['--width', '1.5', media.land, '--out', 'OUT'], code: 2 },
    { name: 'args-help', args: ['-h'], code: 0 },
  ];

  /** 输出目录里的文件（相对路径，排好序）。 */
  function tree(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else out.push(relative(dir, p));
      }
    };
    try {
      walk(dir);
    } catch {
      return [];
    }
    return out.sort();
  }

  const normText = (s: string, out: string) =>
    s.replaceAll(out, '<OUT>').replace(/^usage: teardown\.py /gm, 'usage: vc teardown ').replace(/^teardown\.py: error: /gm, 'vc teardown: error: ');

  function compareRuns(sc: Scenario, py: RunResult, nd: RunResult, pyOut: string, ndOut: string) {
    const at = sc.name;
    assert.equal(py.code, sc.code, `${at}：Python 退出码 ${py.code}，stderr：${py.stderr}`);
    assert.equal(nd.code, py.code, `${at}：退出码不同，Node stderr：${nd.stderr}`);
    let stdout = nd.stdout;
    if (nd.code === 0 && !sc.args.includes('-h')) {
      // Node 多一行 JSON
      const lines = stdout.split('\n');
      assert.equal(lines.pop(), '');
      const summary = JSON.parse(lines.pop()!);
      assert.equal(summary.out, ndOut, at);
      stdout = lines.length ? `${lines.join('\n')}\n` : '';
    }
    assert.equal(normText(stdout, ndOut), normText(py.stdout, pyOut), `${at}：stdout`);
    assert.equal(normText(nd.stderr, ndOut), normText(py.stderr, pyOut), `${at}：stderr`);
    const files = tree(pyOut);
    assert.deepEqual(tree(ndOut), files, `${at}：文件清单`);
    for (const f of files) {
      const a = readFileSync(join(pyOut, f));
      const b = readFileSync(join(ndOut, f));
      if (f === 'evidence.json') {
        const strip = (buf: Buffer) => buf.toString('utf8').replace(/"generated_at": "[^"]*"/, '"generated_at": "-"');
        assert.equal(strip(b), strip(a), `${at}：${f}`);
      } else if (f === 'evidence.md') {
        const strip = (buf: Buffer) => buf.toString('utf8').replace(/^生成 [^，]*，/m, '生成 -，');
        assert.equal(strip(b), strip(a), `${at}：${f}`);
      } else if (f.endsWith('.args')) {
        assert.equal(b.toString('utf8').replaceAll(ndOut, '<OUT>'), a.toString('utf8').replaceAll(pyOut, '<OUT>'), `${at}：${f}`);
      } else assert.ok(a.equals(b), `${at}：${f} 字节不同`);
    }
    return files;
  }

  test('各场景退出码、输出文字和产物逐字节一致', { timeout: 600_000 }, async () => {
    const seen = new Set<string>();
    for (const sc of scenarios()) {
      const runs: [RunResult, string][] = [];
      for (const side of ['py', 'node'] as const) {
        const outName = `${sc.name}-${side}`;
        const out = join(ws, 'out', outName);
        const home = join(ws, 'home');
        mkdirSync(home, { recursive: true });
        const outArg = sc.args.some((a) => a.includes('HOMEOUT')) ? join(home, outName) : out;
        sc.prep?.(outArg);
        const args = sc.args.map((a) => a.replace('HOMEOUT', outName).replace(/^OUT$/, out).replace(/^--out=OUT$/, `--out=${out}`));
        const env: NodeJS.ProcessEnv = { PATH: sc.noWhisper ? pathWithout : pathWith, HOME: home, LANG: 'en_US.UTF-8', ...sc.env };
        const r = side === 'py' ? await runPython(script, args, ws, env) : await runNode(args, ws, env);
        runs.push([r, outArg]);
      }
      const files = compareRuns(sc, runs[0][0], runs[1][0], runs[0][1], runs[1][1]);
      for (const f of files) seen.add(f.replace(/^(frames|sheets)\/.*/, '$1/*'));
    }
    // 产物都比到了
    for (const f of ['evidence.json', 'evidence.md', 'frames/*', 'sheets/*', 'transcript.json', 'transcript.srt', 'transcript.args', 'words.json']) assert.ok(seen.has(f), f);
  });
});
