// vc teardown 的参数解析，照 teardown.py 用的 argparse（Python 3.9）的规则：长选项可以缩写（有歧义报错）、--x=值、
// 像负数的参数当值、-- 之后都是位置参数、同一个选项给多次取最后一个；--no-transcribe 和 --transcribe-only 互斥。
// 出错时 stderr 打印用法和“vc teardown: error: …”，退出码 2；-h/--help 往 stdout 打印帮助，退出码 0。
// 用法和帮助的文字是 argparse 在 80 列下排出来的（prog 名 vc teardown 和 teardown.py 一样长，折行也一样）。
import { pyFloat, pyInt, pyStrRepr } from './py.ts';

export const PROG = 'vc teardown';

export const USAGE = `usage: vc teardown [-h] --out OUT [--start START] [--end END]
                   [--interval INTERVAL] [--threshold THRESHOLD]
                   [--width WIDTH] [--cols COLS] [--rows ROWS]
                   [--no-transcribe | --transcribe-only] [--model MODEL]
                   [--lang LANG] [--prompt PROMPT] [--silence-db SILENCE_DB]
                   [--force]
                   video
`;

export const HELP = `${USAGE}
对标视频拆解的证据准备

positional arguments:
  video

optional arguments:
  -h, --help            show this help message and exit
  --out OUT             输出目录，建议 data/media/CNT-XXXX/teardown/ref-NN
  --start START         起点秒数
  --end END             终点秒数，默认到片尾
  --interval INTERVAL   等间隔采样秒数；默认按时长自动选
  --threshold THRESHOLD
                        切镜检测阈值 0–1，越小越敏感
  --width WIDTH         每格宽度像素
  --cols COLS           联系表列数
  --rows ROWS           联系表行数
  --no-transcribe
  --transcribe-only     只转写（音频文件也行）：写 transcript.srt/json 和
                        words.json，不切镜不抽帧；缺 whisper-cli 或模型时退出码 3
  --model MODEL         whisper.cpp 模型路径
  --lang LANG
  --prompt PROMPT       转写提示词；中文默认要求简体
  --silence-db SILENCE_DB
                        停顿检测的静音阈值 dB，默认 -35；底噪大时调高（如 -30）
  --force               覆盖输出目录里已有的 frames/ 和 sheets/
`;

export type Args = {
  video: string;
  out: string;
  start: number;
  end: number | null;
  interval: number | null;
  threshold: number;
  width: bigint | null;
  cols: bigint | null;
  rows: bigint | null;
  no_transcribe: boolean;
  transcribe_only: boolean;
  model: string | null;
  lang: string;
  prompt: string | null;
  /** 缺省是 int -35（写进说明是“-35”），给了就是 float（“-30.0”）。 */
  silence_db: number | bigint;
  force: boolean;
};

type Kind = 'store' | 'true' | 'help';
type Action = { dest: string; opts: string[]; kind: Kind; type?: 'float' | 'int'; required?: boolean };

const VIDEO: Action = { dest: 'video', opts: [], kind: 'store', required: true };
// 注册顺序和 teardown.py 一致：缺参数、歧义提示里的先后都按它
const ACTIONS: Action[] = [
  { dest: 'help', opts: ['-h', '--help'], kind: 'help' },
  VIDEO,
  { dest: 'out', opts: ['--out'], kind: 'store', required: true },
  { dest: 'start', opts: ['--start'], kind: 'store', type: 'float' },
  { dest: 'end', opts: ['--end'], kind: 'store', type: 'float' },
  { dest: 'interval', opts: ['--interval'], kind: 'store', type: 'float' },
  { dest: 'threshold', opts: ['--threshold'], kind: 'store', type: 'float' },
  { dest: 'width', opts: ['--width'], kind: 'store', type: 'int' },
  { dest: 'cols', opts: ['--cols'], kind: 'store', type: 'int' },
  { dest: 'rows', opts: ['--rows'], kind: 'store', type: 'int' },
  { dest: 'no_transcribe', opts: ['--no-transcribe'], kind: 'true' },
  { dest: 'transcribe_only', opts: ['--transcribe-only'], kind: 'true' },
  { dest: 'model', opts: ['--model'], kind: 'store' },
  { dest: 'lang', opts: ['--lang'], kind: 'store' },
  { dest: 'prompt', opts: ['--prompt'], kind: 'store' },
  { dest: 'silence_db', opts: ['--silence-db'], kind: 'store', type: 'float' },
  { dest: 'force', opts: ['--force'], kind: 'true' },
];
const BY_STRING = new Map(ACTIONS.flatMap((a) => a.opts.map((o): [string, Action] => [o, a])));
const MUTEX: Record<string, string> = { no_transcribe: 'transcribe_only', transcribe_only: 'no_transcribe' };

const actionName = (a: Action) => (a.opts.length ? a.opts.join('/') : a.dest);

class ArgError extends Error {}

type Opt = { action: Action | null; optString: string; explicit: string | null };

function optionTuples(arg: string): Opt[] {
  const result: Opt[] = [];
  if (arg[1] === '-') {
    const eq = arg.indexOf('=');
    const prefix = eq >= 0 ? arg.slice(0, eq) : arg;
    const explicit = eq >= 0 ? arg.slice(eq + 1) : null;
    for (const [os, action] of BY_STRING) if (os.startsWith(prefix)) result.push({ action, optString: os, explicit });
  } else {
    const short = arg.slice(0, 2);
    for (const [os, action] of BY_STRING) {
      if (os === short) result.push({ action, optString: os, explicit: arg.slice(2) });
      else if (os.startsWith(arg)) result.push({ action, optString: os, explicit: null });
    }
  }
  return result;
}

/** argparse 的 _parse_optional：null 表示当位置参数。 */
function parseOptional(arg: string): Opt | null {
  if (!arg || arg[0] !== '-') return null;
  const exact = BY_STRING.get(arg);
  if (exact) return { action: exact, optString: arg, explicit: null };
  if (arg.length === 1) return null;
  const eq = arg.indexOf('=');
  if (eq >= 0) {
    const action = BY_STRING.get(arg.slice(0, eq));
    if (action) return { action, optString: arg.slice(0, eq), explicit: arg.slice(eq + 1) };
  }
  const tuples = optionTuples(arg);
  if (tuples.length > 1) throw new ArgError(`ambiguous option: ${arg} could match ${tuples.map((t) => t.optString).join(', ')}`);
  if (tuples.length === 1) return tuples[0];
  if (/^(?:-\p{Nd}+|-\p{Nd}*\.\p{Nd}+)\n?$/u.test(arg)) return null;
  if (arg.includes(' ')) return null;
  return { action: null, optString: arg, explicit: null };
}

function convert(action: Action, value: string): unknown {
  try {
    if (action.type === 'float') return pyFloat(value);
    if (action.type === 'int') return pyInt(value);
    return value;
  } catch {
    throw new ArgError(`argument ${actionName(action)}: invalid ${action.type} value: ${pyStrRepr(value)}`);
  }
}

export type Parsed = { args: Args } | { code: number; out?: string; err?: string };

/** 解析 vc teardown 后面的参数。 */
export function parseTeardownArgs(argv: string[]): Parsed {
  try {
    return { args: parse(argv) };
  } catch (err) {
    if (err instanceof ArgError) return { code: 2, err: `${USAGE}${PROG}: error: ${err.message}\n` };
    if (err instanceof HelpExit) return { code: 0, out: HELP };
    throw err;
  }
}

class HelpExit extends Error {}

function parse(argv: string[]): Args {
  const ns: Record<string, unknown> = {
    video: null, out: null, start: 0.0, end: null, interval: null, threshold: 0.3, width: null, cols: null, rows: null,
    no_transcribe: false, transcribe_only: false, model: null, lang: 'zh', prompt: null, silence_db: -35n, force: false,
  };
  // 先给每个参数定性：O 是选项，A 是值或位置参数，- 是 --
  const optAt = new Map<number, Opt>();
  const kinds: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') {
      kinds.push('-');
      for (i++; i < argv.length; i++) kinds.push('A');
      break;
    }
    const o = parseOptional(argv[i]);
    if (o === null) kinds.push('A');
    else {
      optAt.set(i, o);
      kinds.push('O');
    }
  }
  const pattern = kinds.join('');

  const seen = new Set<string>();
  const nonDefault = new Set<string>();
  const extras: string[] = [];
  let videoLeft = true;

  const take = (action: Action, values: string[]) => {
    seen.add(action.dest);
    const vals = values.slice();
    const dd = vals.indexOf('--');
    if (dd >= 0) vals.splice(dd, 1);
    const value = action.kind === 'store' ? convert(action, vals[0]) : null;
    nonDefault.add(action.dest);
    const other = MUTEX[action.dest];
    if (other && nonDefault.has(other)) {
      throw new ArgError(`argument ${actionName(action)}: not allowed with argument ${actionName(ACTIONS.find((a) => a.dest === other)!)}`);
    }
    if (action.kind === 'help') throw new HelpExit();
    ns[action.dest] = action.kind === 'true' ? true : value;
  };

  const consumePositionals = (start: number): number => {
    if (!videoLeft) return start;
    const m = /^(-*A-*)/.exec(pattern.slice(start));
    if (!m) return start;
    take(VIDEO, argv.slice(start, start + m[1].length));
    videoLeft = false;
    return start + m[1].length;
  };

  const consumeOptional = (start: number): number => {
    let { action, optString, explicit } = optAt.get(start)!;
    const todo: [Action, string[]][] = [];
    let stop: number;
    for (;;) {
      if (!action) {
        extras.push(argv[start]);
        return start + 1;
      }
      const nargs = action.kind === 'store' ? 1 : 0;
      if (explicit !== null) {
        if (nargs === 0 && optString[1] !== '-') {
          // -hx 这类单横线组合
          todo.push([action, []]);
          if (!explicit) throw new Error('string index out of range');
          optString = optString[0] + explicit[0];
          const next = BY_STRING.get(optString);
          if (!next) throw new ArgError(`argument ${actionName(action)}: ignored explicit argument ${pyStrRepr(explicit)}`);
          action = next;
          explicit = explicit.slice(1) || null;
        } else if (nargs === 1) {
          stop = start + 1;
          todo.push([action, [explicit]]);
          break;
        } else throw new ArgError(`argument ${actionName(action)}: ignored explicit argument ${pyStrRepr(explicit)}`);
      } else {
        const begin = start + 1;
        let count = 0;
        if (nargs === 1) {
          if (pattern[begin] !== 'A') throw new ArgError(`argument ${actionName(action)}: expected one argument`);
          count = 1;
        }
        stop = begin + count;
        todo.push([action, argv.slice(begin, stop)]);
        break;
      }
    }
    for (const [a, vals] of todo) take(a, vals);
    return stop;
  };

  const optIdx = [...optAt.keys()].sort((a, b) => a - b);
  const maxOpt = optIdx.length ? optIdx[optIdx.length - 1] : -1;
  let index = 0;
  while (index <= maxOpt) {
    const nextOpt = Math.min(...optIdx.filter((i) => i >= index));
    if (index !== nextOpt) {
      const end = consumePositionals(index);
      if (end > index) {
        index = end;
        continue;
      }
      index = end;
    }
    if (!optAt.has(index)) {
      extras.push(...argv.slice(index, nextOpt));
      index = nextOpt;
    }
    index = consumeOptional(index);
  }
  extras.push(...argv.slice(consumePositionals(index)));

  const missing = ACTIONS.filter((a) => a.required && !seen.has(a.dest)).map(actionName);
  if (missing.length) throw new ArgError(`the following arguments are required: ${missing.join(', ')}`);
  if (extras.length) throw new ArgError(`unrecognized arguments: ${extras.join(' ')}`);
  return ns as Args;
}
