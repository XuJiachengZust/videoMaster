// vc cut 和 talking_cut.py 逐字对比：读 test/parity/golden/cut-*.json（gen_golden.py 用 Python 跑出来的），
// 在临时目录里照样布置文件，跑 Node 版，比打印的文字、退出原因、写出的每个文件、ffmpeg／ffprobe 的命令行。
// 不需要 Python 和 ffmpeg。基准怎么生成见 test/parity/cut/gen_golden.py。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { ArgExit, parseCutArgs } from '../src/tools/cut/args.ts';
import { captions } from '../src/tools/cut/captions.ts';
import { Exit, type Deps } from '../src/tools/cut/common.ts';
import { plan } from '../src/tools/cut/plan.ts';
import {
  decodeUtf8,
  fmtF,
  floatRepr,
  jsonDumps,
  jsonLoads,
  parseFloatStr,
  PyCrash,
  repr,
  roundInt,
  roundTo,
  splitlines,
  strip,
  strRepr,
  sum,
  type PyDict,
  type PyVal,
} from '../src/tools/cut/py.ts';
import { render } from '../src/tools/cut/render.ts';

const GOLDEN = new URL('./parity/golden/', import.meta.url);
const load = (name: string) => jsonLoads(readFileSync(new URL(name, GOLDEN), 'utf8')) as PyDict;
const g = (d: PyVal, k: string): PyVal => (d as PyDict).get(k) as PyVal;
const gs = (d: PyVal, k: string) => g(d, k) as string;
const NOW = new Date('2026-11-03T04:05:06Z'); // +08:00 的 12:05:06，和 gen_golden.py 的一样

type Outcome = { kind: string; message: string };

async function outcome(fn: () => unknown): Promise<Outcome> {
  try {
    const r = (await fn()) as { message: string };
    return { kind: 'ok', message: r.message };
  } catch (err) {
    if (err instanceof Exit) return { kind: 'exit', message: err.message };
    if (err instanceof PyCrash) return { kind: 'crash', message: err.line };
    throw err;
  }
}

function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(root, p)] = readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function expectedFiles(expect: PyVal): Record<string, string> {
  const files = g(expect, 'files') as PyDict;
  return Object.fromEntries([...files.entries()].map(([k, v]) => [k, v as string]));
}

/** 假的 which／exec：照基准里的顺序返回 ffprobe／ffmpeg 的输出，记下命令行。 */
function fakeDeps(cwd: string, have: PyVal, responses: PyVal, calls: string[][]): Deps {
  const queue = [...((responses as PyVal[] | null) ?? [])];
  const tools = (have as string[] | null) ?? ['ffmpeg', 'ffprobe'];
  return {
    cwd,
    env: {},
    which: (name) => (tools.includes(name) ? `/usr/local/bin/${name}` : null),
    exec: async (cmd) => {
      calls.push(cmd);
      const r = queue.shift();
      assert.ok(r, `多调了一次：${cmd.join(' ')}`);
      const touch = g(r, 'touch') as string | undefined;
      if (touch) {
        mkdirSync(dirname(join(cwd, touch)), { recursive: true });
        writeFileSync(join(cwd, touch), 'fake mp4');
      }
      return { code: Number(g(r, 'code')), stdout: gs(r, 'stdout'), stderr: gs(r, 'stderr') };
    },
    now: () => NOW,
  };
}

function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vc-cut-golden-'));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function report(failures: string[], total: number) {
  assert.equal(failures.length, 0, `${failures.length}/${total} 个用例和 Python 不一致：\n${failures.slice(0, 8).join('\n\n')}`);
}

function compare(failures: string[], name: string, what: string, actual: unknown, expected: unknown) {
  try {
    assert.deepEqual(actual, expected);
  } catch (err) {
    failures.push(`[${name}] ${what}\n${(err as Error).message.slice(0, 1500)}`);
  }
}

test('plan 和 talking_cut.py 一致（test_talking_cut.py 的用例 + 随机用例 + 出错的用例）', async () => {
  const data = load('cut-plan.json');
  const cases = g(data, 'cases') as PyDict[];
  const failures: string[] = [];
  for (const c of cases) {
    const name = gs(c, 'name');
    await withTmp(async (dir) => {
      mkdirSync(join(dir, 'uploads'));
      writeFileSync(join(dir, 'uploads/20261027-口播.mp4'), 'not really a video');
      writeFileSync(join(dir, 'words.json'), gs(c, 'wordsText'));
      mkdirSync(join(dir, 'edit/cut'), { recursive: true });
      const cutsArg = g(c, 'cutsArg') as string | null;
      writeFileSync(join(dir, cutsArg ?? 'edit/cut/cuts.json'), gs(c, 'cutsText'));
      const existing = g(c, 'existing') as PyDict | undefined;
      for (const [k, v] of existing ?? []) writeFileSync(join(dir, 'edit/cut', k), v as string);
      const deps = fakeDeps(dir, null, [], []);
      const got = await outcome(() => plan(deps, 'edit/cut', 'uploads/20261027-口播.mp4', 'words.json', cutsArg, g(c, 'duration')));
      const expect = g(c, 'expect');
      compare(failures, name, '结果', got, { kind: gs(expect, 'kind'), message: gs(expect, 'message') });
      compare(failures, name, '任务目录里的文件', tree(join(dir, 'edit/cut')), expectedFiles(expect));
    });
  }
  report(failures, cases.length);
  assert.ok(cases.length >= 300);
});

test('plan 用 ffprobe 读原片时长（media_duration）和 Python 一致', async () => {
  const cases = g(load('cut-plan.json'), 'probeCases') as PyDict[];
  const failures: string[] = [];
  for (const c of cases) {
    const name = gs(c, 'name');
    await withTmp(async (dir) => {
      writeFileSync(join(dir, 'v.mp4'), 'x');
      const base = load('cut-plan.json');
      const first = (g(base, 'cases') as PyDict[])[0];
      writeFileSync(join(dir, 'words.json'), gs(first, 'wordsText'));
      writeFileSync(join(dir, 'cuts.json'), gs(first, 'cutsText'));
      const calls: string[][] = [];
      const deps = fakeDeps(dir, g(c, 'have'), g(c, 'responses'), calls);
      const got = await outcome(() => plan(deps, 'job', 'v.mp4', 'words.json', 'cuts.json'));
      const expect = g(c, 'expect');
      compare(failures, name, '结果', got, { kind: gs(expect, 'kind'), message: gs(expect, 'message') });
      compare(failures, name, '命令行', calls, g(expect, 'calls'));
      let files: Record<string, string> = {};
      try {
        files = tree(join(dir, 'job'));
      } catch {
        files = {};
      }
      compare(failures, name, '文件', files, expectedFiles(expect));
    });
  }
  report(failures, cases.length);
});

test('captions 和 talking_cut.py 一致（成峰剪辑的整数时间、乱序片段、出错的用例）', async () => {
  const cases = g(load('cut-captions.json'), 'cases') as PyDict[];
  const failures: string[] = [];
  for (const c of cases) {
    const name = gs(c, 'name');
    await withTmp(async (dir) => {
      mkdirSync(join(dir, 'job'));
      for (const f of ['edit-list.json', 'cut-selection.json', 'transcript.json']) {
        const text = g(c, f);
        if (typeof text === 'string') writeFileSync(join(dir, 'job', f), text);
      }
      const outArg = (g(c, 'outArg') as string | undefined) ?? null;
      if (outArg) mkdirSync(join(dir, 'sub'));
      const deps = fakeDeps(dir, null, [], []);
      const got = await outcome(() => captions(deps, (g(c, 'jobArg') as string | undefined) ?? 'job', outArg));
      const expect = g(c, 'expect');
      compare(failures, name, '结果', got, { kind: gs(expect, 'kind'), message: gs(expect, 'message') });
      compare(failures, name, '文件', tree(dir), expectedFiles(expect));
    });
  }
  report(failures, cases.length);
});

test('render 的 ffmpeg／ffprobe 命令行和核对结果和 talking_cut.py 一致', async () => {
  const cases = g(load('cut-render.json'), 'cases') as PyDict[];
  const failures: string[] = [];
  for (const c of cases) {
    const name = gs(c, 'name');
    await withTmp(async (dir) => {
      mkdirSync(join(dir, 'job'));
      writeFileSync(join(dir, 'job/project.json'), gs(c, 'project.json'));
      writeFileSync(join(dir, 'job/edit-list.json'), gs(c, 'edit-list.json'));
      const calls: string[][] = [];
      const deps = fakeDeps(dir, g(c, 'have'), g(c, 'responses'), calls);
      const fps = g(c, 'fps') as number | null;
      const got = await outcome(() => render(deps, 'job', gs(c, 'out'), fps));
      const expect = g(c, 'expect');
      compare(failures, name, '结果', got, { kind: gs(expect, 'kind'), message: gs(expect, 'message') });
      compare(failures, name, '命令行', calls, g(expect, 'calls'));
    });
  }
  report(failures, cases.length);
});

test('命令行解析和 argparse 一致（帮助、缺参数、缩写、--x=值、负数、--）', () => {
  const cases = g(load('cut-args.json'), 'cases') as PyDict[];
  const failures: string[] = [];
  for (const c of cases) {
    const argv = g(c, 'argv') as string[];
    const name = JSON.stringify(argv);
    let got: unknown;
    try {
      const parsed = parseCutArgs(argv);
      got = { code: 0n, out: '', err: '', parsed: Object.fromEntries(Object.entries(parsed).sort()) };
    } catch (err) {
      if (!(err instanceof ArgExit)) throw err;
      got = { code: BigInt(err.code), out: err.out, err: err.err, parsed: null };
    }
    const parsed = g(c, 'parsed') as PyDict | null;
    const want = {
      code: g(c, 'code'),
      out: gs(c, 'out'),
      err: gs(c, 'err'),
      parsed: parsed ? Object.fromEntries([...parsed.entries()].sort()) : null,
    };
    compare(failures, name, '解析', got, want);
  }
  report(failures, cases.length);
});

test('数字格式、sum、json.loads、UTF-8 解码、repr、float() 和 Python 一致', () => {
  const py = g(load('cut-py.json'), 'cases') as PyDict;
  const failures: string[] = [];
  const fromBits = (hex: string) => Buffer.from(hex, 'hex').readDoubleLE(0);
  for (const n of g(py, 'nums') as PyDict[]) {
    const x = fromBits(gs(n, 'bits'));
    compare(failures, gs(n, 'repr'), 'repr/格式', {
      repr: floatRepr(x),
      f2: fmtF(x, 2),
      f3: fmtF(x, 3),
      f6: fmtF(x, 6),
      r3: floatRepr(roundTo(x, 3)),
      r0: roundInt(x).toString(),
      r3p: floatRepr(roundTo(x + 0, 3)),
    }, { repr: gs(n, 'repr'), f2: gs(n, 'f2'), f3: gs(n, 'f3'), f6: gs(n, 'f6'), r3: gs(n, 'r3'), r0: gs(n, 'r0'), r3p: gs(n, 'r3p') });
  }
  for (const s of g(py, 'sums') as PyDict[]) {
    const items = (g(s, 'items') as PyDict[]).map((it) => (it.has('int') ? BigInt(gs(it, 'int')) : fromBits(gs(it, 'bits'))));
    compare(failures, gs(s, 'sum'), 'sum', repr(sum(items)), gs(s, 'sum'));
  }
  for (const j of g(py, 'json') as PyDict[]) {
    const doc = gs(j, 'doc');
    let got: string;
    try {
      got = 'ok ' + jsonDumps(jsonLoads(doc), null, true);
    } catch (err) {
      got = 'error ' + (err as Error).message;
    }
    const want = j.has('ok') ? 'ok ' + gs(j, 'ok') : 'error ' + gs(j, 'error');
    compare(failures, JSON.stringify(doc), 'json.loads', got, want);
  }
  for (const u of g(py, 'utf8') as PyDict[]) {
    let got: string;
    try {
      got = 'ok ' + decodeUtf8(Buffer.from(gs(u, 'hex'), 'hex'));
    } catch (err) {
      got = 'error ' + (err as Error).message;
    }
    const want = u.has('ok') ? 'ok ' + gs(u, 'ok') : 'error ' + gs(u, 'error');
    compare(failures, gs(u, 'hex'), 'utf-8', got, want);
  }
  for (const r of g(py, 'reprs') as PyDict[]) {
    const s = gs(r, 's');
    compare(failures, JSON.stringify(s), 'repr/strip/splitlines', { repr: strRepr(s), strip: strip(s), lines: splitlines(s) }, {
      repr: gs(r, 'repr'),
      strip: gs(r, 'strip'),
      lines: g(r, 'splitlines'),
    });
  }
  for (const f of g(py, 'floats') as PyDict[]) {
    let got: string;
    try {
      got = 'ok ' + floatRepr(parseFloatStr(gs(f, 's')));
    } catch (err) {
      got = 'error ' + (err as Error).message;
    }
    compare(failures, JSON.stringify(gs(f, 's')), 'float()', got, f.has('ok') ? 'ok ' + gs(f, 'ok') : 'error ' + gs(f, 'error'));
  }
  report(failures, 0);
});
