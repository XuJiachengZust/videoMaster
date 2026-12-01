// vc cut 的命令行解析：照 Python 3.9–3.11 的 argparse（talking_cut.py 的 main）改写，选项、缩写（--vid）、
// “--x=值”、“--”、负数当值、报错文字和退出码（2）都一样；程序名从 talking_cut.py 换成 vc cut，帮助按 3.11 的样子。
import { parseFloatStr, PyValueError, strRepr } from './py.ts';

/** 解析到此为止：打印 out／err，退出码 code（帮助 0，用法错误 2）。 */
export class ArgExit extends Error {
  code: number;
  out: string;
  err: string;
  constructor(code: number, out: string, err: string) {
    super(err || out);
    this.code = code;
    this.out = out;
    this.err = err;
  }
}

class ArgumentError extends Error {}

type Action = {
  dest: string;
  /** 选项写法；空数组是位置参数。 */
  options: string[];
  nargs: 'one' | 'zero' | 'parser';
  required: boolean;
  type?: 'float';
  kind: 'store' | 'help' | 'parser';
};

type Parser = { prog: string; usage: string; help: string; actions: Action[]; subparsers?: Record<string, Parser> };

const helpAction: Action = { dest: 'help', options: ['-h', '--help'], nargs: 'zero', required: false, kind: 'help' };
const store = (dest: string, options: string[], required: boolean, type?: 'float'): Action => ({ dest, options, nargs: 'one', required, type, kind: 'store' });
const job = store('job', [], true);

const PROG = 'vc cut';

const PLAN: Parser = {
  prog: `${PROG} plan`,
  usage: `usage: ${PROG} plan [-h] --video VIDEO --words WORDS [--cuts CUTS] job\n`,
  help: `usage: ${PROG} plan [-h] --video VIDEO --words WORDS [--cuts CUTS] job

positional arguments:
  job            任务目录，快速模式用 data/media/CNT-XXXX/edit/cut

options:
  -h, --help     show this help message and exit
  --video VIDEO  原片
  --words WORDS  teardown.py 出的 words.json
  --cuts CUTS    删词决定，默认 <任务目录>/cuts.json
`,
  actions: [helpAction, job, store('video', ['--video'], true), store('words', ['--words'], true), store('cuts', ['--cuts'], false)],
};

const RENDER: Parser = {
  prog: `${PROG} render`,
  usage: `usage: ${PROG} render [-h] --out OUT [--fps FPS] job\n`,
  help: `usage: ${PROG} render [-h] --out OUT [--fps FPS] job

positional arguments:
  job         任务目录（plan 建的）

options:
  -h, --help  show this help message and exit
  --out OUT   输出 mp4
  --fps FPS   输出帧率，默认跟原片
`,
  actions: [helpAction, job, store('out', ['--out'], true), store('fps', ['--fps'], false, 'float')],
};

const CAPTIONS: Parser = {
  prog: `${PROG} captions`,
  usage: `usage: ${PROG} captions [-h] [--out OUT] job\n`,
  help: `usage: ${PROG} captions [-h] [--out OUT] job

positional arguments:
  job         任务目录（plan 建的）

options:
  -h, --help  show this help message and exit
  --out OUT   默认 <任务目录>/captions.json
`,
  actions: [helpAction, job, store('out', ['--out'], false)],
};

const TOP: Parser = {
  prog: PROG,
  usage: `usage: ${PROG} [-h] {plan,render,captions} ...\n`,
  help: `usage: ${PROG} [-h] {plan,render,captions} ...

口播粗剪：建粗剪任务、出粗剪片和字幕

positional arguments:
  {plan,render,captions}
    plan                按 words.json 和 cuts.json 建粗剪任务（不经人工复核）
    render              出粗剪片（不带字幕和画面层）
    captions            出对齐粗剪片的 Caption[]

options:
  -h, --help            show this help message and exit
`,
  actions: [helpAction, { dest: 'cmd', options: [], nargs: 'parser', required: true, kind: 'parser' }],
  subparsers: { plan: PLAN, render: RENDER, captions: CAPTIONS },
};

export type CutArgs =
  | { cmd: 'plan'; job: string; video: string; words: string; cuts: string | null }
  | { cmd: 'render'; job: string; out: string; fps: number | null }
  | { cmd: 'captions'; job: string; out: string | null };

type OptTuple = { action: Action | null; optionString: string; explicit: string | null };
type Namespace = Record<string, unknown>;

function fail(p: Parser, message: string): never {
  throw new ArgExit(2, '', `${p.usage}${p.prog}: error: ${message}\n`);
}

const actionName = (a: Action) => (a.options.length ? a.options.join('/') : a.dest);

function optionMap(p: Parser): Map<string, Action> {
  const map = new Map<string, Action>();
  for (const a of p.actions) for (const o of a.options) map.set(o, a);
  return map;
}

function getOptionTuples(p: Parser, map: Map<string, Action>, arg: string): OptTuple[] {
  const result: OptTuple[] = [];
  if (arg[0] === '-' && arg[1] === '-') {
    const eq = arg.indexOf('=');
    const prefix = eq >= 0 ? arg.slice(0, eq) : arg;
    const explicit = eq >= 0 ? arg.slice(eq + 1) : null;
    for (const [o, a] of map) if (o.startsWith(prefix)) result.push({ action: a, optionString: o, explicit });
  } else if (arg[0] === '-') {
    const short = arg.slice(0, 2);
    const shortExplicit = arg.slice(2);
    for (const [o, a] of map) {
      if (o === short) result.push({ action: a, optionString: o, explicit: shortExplicit });
      else if (o.startsWith(arg)) result.push({ action: a, optionString: o, explicit: null });
    }
  } else fail(p, `unexpected option string: ${arg}`);
  return result;
}

function parseOptional(p: Parser, map: Map<string, Action>, arg: string): OptTuple | null {
  if (!arg || arg[0] !== '-') return null;
  const exact = map.get(arg);
  if (exact) return { action: exact, optionString: arg, explicit: null };
  if (arg.length === 1) return null;
  const eq = arg.indexOf('=');
  if (eq >= 0) {
    const a = map.get(arg.slice(0, eq));
    if (a) return { action: a, optionString: arg.slice(0, eq), explicit: arg.slice(eq + 1) };
  }
  const tuples = getOptionTuples(p, map, arg);
  if (tuples.length > 1) fail(p, `ambiguous option: ${arg} could match ${tuples.map((t) => t.optionString).join(', ')}`);
  if (tuples.length === 1) return tuples[0];
  if (/^-\d+$|^-\d*\.\d+$/.test(arg)) return null; // 像负数：当作值（这几个命令都没有负数样子的选项）
  if (arg.includes(' ')) return null;
  return { action: null, optionString: arg, explicit: null };
}

function nargsPattern(a: Action): string {
  const pat = a.nargs === 'one' ? '(-*A-*)' : a.nargs === 'zero' ? '(-*)' : '(-*A[-AO]*)';
  return a.options.length ? pat.replace(/-\*/g, '').replace(/-/g, '') : pat;
}

function matchArgument(a: Action, pattern: string): number {
  const m = new RegExp('^' + nargsPattern(a)).exec(pattern);
  if (!m) throw new ArgumentErrorFor(a, a.nargs === 'one' ? 'expected one argument' : 'expected arguments');
  return m[1].length;
}

class ArgumentErrorFor extends ArgumentError {
  constructor(a: Action, msg: string) {
    super(`argument ${actionName(a)}: ${msg}`);
  }
}

function matchPartial(actions: Action[], pattern: string): number[] {
  for (let i = actions.length; i > 0; i--) {
    const re = new RegExp('^' + actions.slice(0, i).map(nargsPattern).join(''));
    const m = re.exec(pattern);
    if (m) return m.slice(1).map((g) => g.length);
  }
  return [];
}

/** parser.parse_known_args(args)：返回不认识的参数；用法错误抛 ArgExit。 */
function parseKnown(p: Parser, argStrings: string[], ns: Namespace): string[] {
  try {
    const extras = parseKnownInner(p, argStrings, ns);
    const sub = ns.__unrecognized as string[] | undefined;
    delete ns.__unrecognized;
    return sub ? [...extras, ...sub] : extras;
  } catch (err) {
    if (err instanceof ArgumentError) fail(p, err.message);
    throw err;
  }
}

function parseKnownInner(p: Parser, args: string[], ns: Namespace): string[] {
  for (const a of p.actions) if (a.kind === 'store' && !(a.dest in ns)) ns[a.dest] = null;
  const map = optionMap(p);
  const optionAt = new Map<number, OptTuple>();
  const parts: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') {
      parts.push('-');
      for (i++; i < args.length; i++) parts.push('A');
      break;
    }
    const t = parseOptional(p, map, args[i]);
    if (t === null) parts.push('A');
    else {
      optionAt.set(i, t);
      parts.push('O');
    }
  }
  const pattern = parts.join('');
  const seen = new Set<Action>();
  const extras: string[] = [];
  let positionals = p.actions.filter((a) => !a.options.length);

  const takeAction = (a: Action, strings: string[]) => {
    seen.add(a);
    let values = strings;
    if (a.nargs !== 'parser') {
      const k = values.indexOf('--');
      if (k >= 0) values = [...values.slice(0, k), ...values.slice(k + 1)];
    }
    if (a.kind === 'help') throw new ArgExit(0, p.help, '');
    if (a.kind === 'parser') {
      const name = values[0];
      const subs = p.subparsers ?? {};
      if (!Object.hasOwn(subs, name)) {
        throw new ArgumentErrorFor(a, `invalid choice: ${strRepr(name)} (choose from ${Object.keys(subs).map(strRepr).join(', ')})`);
      }
      ns[a.dest] = name;
      const subNs: Namespace = {};
      const rest = parseKnown(subs[name], values.slice(1), subNs);
      Object.assign(ns, subNs);
      if (rest.length) ns.__unrecognized = [...((ns.__unrecognized as string[]) ?? []), ...rest];
      return;
    }
    const [value] = values;
    if (a.type === 'float') {
      try {
        ns[a.dest] = parseFloatStr(value);
      } catch (err) {
        if (err instanceof PyValueError) throw new ArgumentErrorFor(a, `invalid float value: ${strRepr(value)}`);
        throw err;
      }
    } else ns[a.dest] = value;
  };

  const consumeOptional = (start: number): number => {
    let { action, optionString, explicit } = optionAt.get(start)!;
    const tuples: [Action, string[]][] = [];
    let stop = start;
    for (;;) {
      if (action === null) {
        extras.push(args[start]);
        return start + 1;
      }
      if (explicit !== null) {
        const count = matchArgument(action, 'A');
        if (count === 0 && optionString[1] !== '-') {
          tuples.push([action, []]);
          optionString = '-' + explicit[0];
          const next = explicit.slice(1) || null;
          const found = map.get(optionString);
          if (found) {
            action = found;
            explicit = next;
          } else throw new ArgumentErrorFor(action, `ignored explicit argument ${strRepr(explicit)}`);
        } else if (count === 1) {
          stop = start + 1;
          tuples.push([action, [explicit]]);
          break;
        } else throw new ArgumentErrorFor(action, `ignored explicit argument ${strRepr(explicit)}`);
      } else {
        const from = start + 1;
        const count = matchArgument(action, pattern.slice(from));
        stop = from + count;
        tuples.push([action, args.slice(from, stop)]);
        break;
      }
    }
    for (const [a, strings] of tuples) takeAction(a, strings);
    return stop;
  };

  const consumePositionals = (start: number): number => {
    const counts = matchPartial(positionals, pattern.slice(start));
    counts.forEach((count, k) => {
      takeAction(positionals[k], args.slice(start, start + count));
      start += count;
    });
    positionals = positionals.slice(counts.length);
    return start;
  };

  const optionIdx = [...optionAt.keys()];
  const maxOption = optionIdx.length ? Math.max(...optionIdx) : -1;
  let start = 0;
  while (start <= maxOption) {
    const nextOption = Math.min(...optionIdx.filter((i) => i >= start));
    if (start !== nextOption) {
      const end = consumePositionals(start);
      if (end > start) {
        start = end;
        continue;
      }
      start = end;
    }
    if (!optionAt.has(start)) {
      extras.push(...args.slice(start, nextOption));
      start = nextOption;
    }
    start = consumeOptional(start);
  }
  const stop = consumePositionals(start);
  extras.push(...args.slice(stop));

  const missing = p.actions.filter((a) => a.required && !seen.has(a)).map(actionName);
  if (missing.length) fail(p, `the following arguments are required: ${missing.join(', ')}`);
  return extras;
}

/** talking_cut.py 的 ap.parse_args(argv)。 */
export function parseCutArgs(argv: string[]): CutArgs {
  const ns: Namespace = {};
  const extras = parseKnown(TOP, argv, ns);
  if (extras.length) fail(TOP, `unrecognized arguments: ${extras.join(' ')}`);
  const s = (k: string) => (ns[k] ?? null) as string | null;
  if (ns.cmd === 'plan') return { cmd: 'plan', job: s('job')!, video: s('video')!, words: s('words')!, cuts: s('cuts') };
  if (ns.cmd === 'render') return { cmd: 'render', job: s('job')!, out: s('out')!, fps: (ns.fps ?? null) as number | null };
  return { cmd: 'captions', job: s('job')!, out: s('out') };
}
