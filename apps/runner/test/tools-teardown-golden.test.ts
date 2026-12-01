// vc teardown 和 teardown.py 的逐项对比：golden 由 test/parity/teardown/gen_golden.py 拿 Python 版跑出来
// （test:* 是 test_teardown.py 里的几组，random-* 是固定种子随机生成的 whisper 输出），这里只读 golden，不需要 Python。
// 产物按写进文件的那串字节比（sha256），带了紧凑 JSON 的先比紧凑 JSON，对不上时好看差异。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  autoInterval,
  clauses,
  dtwPreset,
  fmt,
  frameName,
  grabCmd,
  markdown,
  parseProbe,
  parseSceneScores,
  parseSilence,
  probeCmd,
  sampleTimes,
  sceneCmd,
  sheetCmd,
  SILENCE_MIN,
  silenceCmd,
  stats,
  textAt,
  words,
  type Info,
  type Seg,
} from '../src/tools/teardown/core.ts';
import {
  expandUser,
  floatDivmod,
  floatRepr,
  formatFixed,
  formatInt,
  isPySpace,
  pathName,
  pathNormalize,
  PyError,
  pyDumps,
  pyFloat,
  pyInt,
  pyLoads,
  pyRound,
  pyRoundInt,
  pyRstrip,
  pySplitlines,
  pyStrip,
  pyStrRepr,
  seDecode,
  seEncode,
  utf8Replace,
  utf8Strict,
  type PyValue,
} from '../src/tools/teardown/py.ts';

const GOLDEN = new URL('./parity/golden/', import.meta.url).pathname;
// golden 用 Python 的 json 写：int 读成 bigint、float 读成 number，和 teardown 里的取值约定一致
type G = any;
const load = (name: string): G => pyLoads(readFileSync(join(GOLDEN, name), 'utf8'));
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const kind = (e: unknown) => (e instanceof PyError ? e.kind : `JS ${e instanceof Error ? e.name : typeof e}: ${String(e)}`);

/** 调 fn，和 Python 的结果比：{error} 比异常类名；{json, sha256} 比紧凑 JSON 和按 indent 写成文件的字节。 */
function check(name: string, fn: () => PyValue, expected: G, indent: number): PyValue | undefined {
  let value: PyValue;
  try {
    value = fn();
  } catch (e) {
    assert.equal(kind(e), expected.error, `${name}：Node 抛了 ${kind(e)}`);
    return undefined;
  }
  assert.equal(expected.error, undefined, `${name}：Python 抛了 ${expected.error}，Node 没抛`);
  if (expected.json !== undefined) assert.equal(pyDumps(value, null), expected.json, name);
  assert.equal(sha256(pyDumps(value, indent)), expected.sha256, `${name}：写成文件的字节不同`);
  return value;
}

describe('teardown golden：words／clauses／stats（whisper 输出）', () => {
  const golden = load('teardown-words.json');
  const cases: G[] = golden.cases;

  test(`覆盖 test_teardown.py 的几组和 300 份随机 whisper 输出（共 ${cases.length} 组）`, () => {
    assert.ok(cases.filter((c) => c.name.startsWith('random-')).length >= 300);
    assert.ok(cases.some((c) => c.name === 'test:dtw'));
  });

  test('逐组对比', () => {
    let compared = 0;
    for (const c of cases) {
      const bytes = seEncode(c.whisper);
      let data: PyValue;
      try {
        data = pyLoads(seDecode(bytes));
      } catch (e) {
        assert.equal(kind(e), c.load, `${c.name}：读 JSON`);
        continue;
      }
      assert.equal(c.load, undefined, `${c.name}：Python 读 JSON 失败，Node 没有`);
      const silences = c.silences === null ? null : c.silences.map((s: G) => [s[0], s[1]]);
      check(`${c.name} words`, () => words(data, c.start, c.end, silences), c.words, 1);
      const segs = check(`${c.name} clauses`, () => clauses(data, c.start) as unknown as PyValue, c.clauses, 2) as unknown as Seg[] | undefined;
      if (c.stats) check(`${c.name} stats`, () => stats(c.start, c.stats.end, c.stats.cuts, segs ?? null), c.stats.result, 2);
      compared++;
    }
    assert.ok(compared > 300);
  });
});

describe('teardown golden：Python 语义', () => {
  const g = load('teardown-py.json');

  test('round、repr、定点格式、fmt、divmod', () => {
    for (const it of g.floats as G[]) {
      const x: number = it.x;
      const at = `x=${it.repr}`;
      assert.equal(floatRepr(x), it.repr, at);
      for (const nd of [1, 2, 3]) assert.equal(floatRepr(pyRound(x, nd)), floatRepr(it[`r${nd}`]), `${at} round ${nd}`);
      if (typeof it.r0 === 'bigint') assert.equal(pyRoundInt(x), it.r0, `${at} round`);
      else assert.throws(() => pyRoundInt(x), (e) => kind(e) === it.r0.error, `${at} round`);
      assert.equal(formatFixed(x, 1), it.f1, at);
      assert.equal(formatFixed(x, 2), it.f2, at);
      assert.equal(formatFixed(x, 3), it.f3, at);
      assert.equal(formatFixed(x, 2, 7), it.f072, at);
      assert.equal(formatFixed(x, 1, 4), it.f041, at);
      if (it.fmt !== undefined) {
        assert.equal(fmt(x), it.fmt, at);
        assert.deepEqual(floatDivmod(x, 60).map(floatRepr), it.divmod.map(floatRepr), at);
      }
    }
  });

  test('str.isspace 和 splitlines 认的字符（全部码点）', () => {
    const spaces: number[] = [];
    const breaks: number[] = [];
    for (let cp = 0; cp < 0x110000; cp++) {
      if (isPySpace(cp)) spaces.push(cp);
      if (pySplitlines(`a${String.fromCodePoint(cp)}b`).length === 2) breaks.push(cp);
    }
    assert.deepEqual(spaces, g.isspace.map(Number));
    assert.deepEqual(breaks, g.linebreaks.map(Number));
  });

  test('utf-8 解码：strict、replace、surrogateescape（及还原）', () => {
    for (const it of g.bytes as G[]) {
      const b = Buffer.from(it.hex, 'hex');
      assert.equal(utf8Strict(b), it.strict, it.hex);
      assert.equal(utf8Replace(b), it.replace, it.hex);
      assert.equal(seDecode(b), it.escape, it.hex);
      assert.deepEqual(Buffer.from(seEncode(it.escape)), b, it.hex);
    }
  });

  test('float()、int()、repr(str)', () => {
    for (const it of g.parse.float as G[]) {
      if (it.error) assert.throws(() => pyFloat(it.s), (e) => kind(e) === it.error, JSON.stringify(it.s));
      else assert.equal(floatRepr(pyFloat(it.s)), it.repr, JSON.stringify(it.s));
    }
    for (const it of g.parse.int as G[]) {
      if (it.error) assert.throws(() => pyInt(it.s), (e) => kind(e) === it.error, JSON.stringify(it.s));
      else assert.equal(pyInt(it.s).toString(), it.value, JSON.stringify(it.s));
    }
    for (const it of g.parse.repr as G[]) assert.equal(pyStrRepr(it.s), it.repr);
  });

  test('strip、rstrip(标点)、splitlines', () => {
    const WORD_PUNCT = '，,。？?！!；;：:…、."\'“”‘’《》「」『』（）()—';
    for (const it of g.strings as G[]) {
      assert.equal(pyStrip(it.s), it.strip, JSON.stringify(it.s));
      assert.equal(pyRstrip(it.s, WORD_PUNCT), it.rstrip_punct, JSON.stringify(it.s));
      assert.equal(pyStrip(it.s, '，,。？?！!；;：:… '), it.strip_clause, JSON.stringify(it.s));
      assert.deepEqual(pySplitlines(`${it.s}\r\n x\r y`), it.lines, JSON.stringify(it.s));
    }
  });

  test('pathlib：str(Path)、name、expanduser', () => {
    for (const it of g.paths as G[]) {
      assert.equal(pathNormalize(it.p), it.str, it.p);
      assert.equal(pathName(it.p), it.name, it.p);
      assert.equal(expandUser(it.p, { HOME: '/home/u' }), it.expanduser, it.p);
    }
  });

  test('dtw_preset', () => {
    for (const it of g.dtw as G[]) assert.equal(dtwPreset(it.model), it.preset, it.model);
  });
});

describe('teardown golden：其余纯函数和外部命令', () => {
  const g = load('teardown-funcs.json');

  test('sample_times', () => {
    for (const it of g.sample_times as G[]) {
      const got = sampleTimes(it.start, it.end, it.interval, it.cuts, it.fps);
      assert.equal(pyDumps(got as unknown as PyValue, null), pyDumps(it.result, null), JSON.stringify([it.start, it.end, it.interval]));
    }
  });

  test('stats、text_at', () => {
    for (const it of g.stats as G[]) {
      assert.equal(pyDumps(stats(it.start, it.end, it.cuts, it.segs), 2), it.result);
      for (const [x, text] of it.text_at as [number, string][]) assert.equal(textAt(it.segs, x), text);
    }
  });

  test('切镜检测：命令和输出解析', () => {
    for (const it of g.scene as G[]) {
      assert.deepEqual(sceneCmd('/v/视频.mp4', it.threshold), it.cmd);
      const { cuts, weak } = parseSceneScores(it.stderr, it.threshold, it.start, it.end);
      assert.equal(pyDumps(cuts as unknown as PyValue, null), pyDumps(it.cuts, null));
      assert.equal(pyDumps(weak as unknown as PyValue, null), pyDumps(it.weak, null));
    }
  });

  test('静音检测：命令和输出解析', () => {
    for (const it of g.silence as G[]) {
      assert.deepEqual(silenceCmd('/w/audio-16k.wav', it.db, SILENCE_MIN), it.cmd);
      const got = it.code === 0n ? parseSilence(it.stderr, it.span) : null;
      assert.equal(pyDumps(got as unknown as PyValue, null), pyDumps(it.result, null));
    }
  });

  test('ffprobe：命令和元数据', () => {
    for (const it of g.probe as G[]) {
      assert.deepEqual(probeCmd('/v/a.mp4'), it.cmd);
      if (it.error) assert.throws(() => parseProbe(it.stdout), (e) => kind(e) === it.error, it.stdout);
      else assert.equal(pyDumps(parseProbe(it.stdout), 2), it.meta);
    }
  });

  test('抽帧命令和文件名、联系表布局、默认采样间隔', () => {
    for (const it of g.commands.grab as G[]) {
      assert.deepEqual(grabCmd('/v/视频.mp4', it.t, '/o/frames/x.jpg', it.width, it.cut), it.cmd);
      assert.equal(frameName(Number(it.i), it.t, it.cut), it.name);
    }
    for (const it of g.commands.sheet as G[]) {
      const paths = Array.from({ length: Number(it.n) }, (_, k) => `/o/frames/${formatInt(k, 4)}.jpg`);
      assert.deepEqual(sheetCmd(paths, '/o/sheets/sheet-01.jpg', it.cols, it.cw, it.ch), it.cmd);
    }
    for (const it of g.commands.interval as G[]) assert.equal(floatRepr(autoInterval(it.span)), floatRepr(it.interval), floatRepr(it.span));
  });

  test('evidence.md 和 evidence.json 的写法', () => {
    for (const it of g.markdown as G[]) {
      const info = pyLoads(it.info) as unknown as Info;
      assert.equal(markdown(info), it.md);
      assert.equal(sha256(pyDumps(info as unknown as PyValue, 2)), it.sha256);
    }
  });
});
