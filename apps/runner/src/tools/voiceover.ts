// vc voiceover：口播字数、时长估算与一致性检查。改写自模板里的 .agents/skills/short-video-sop/scripts/voiceover.py，
// 参数、输出、退出码和它一样，最后多一行 JSON。正则照 Python 的语义写（\s 是 Python 的空白、. 不配 \n、行首行尾只认 \n）。
import { emitJson, guard, PY_WS, pyStrip, readTextPy, usageError, type Io } from './cli.ts';

export const USAGE = `用法：
  vc voiceover count "口播文本" ["更多文本" ...]
      统计中文、字母、数字字符数，按每秒 4.5 和 5 字估算朗读秒数。
  vc voiceover count --file 文件
      统计文件里所有“口播：”行（分镜）或整份文本。
  vc voiceover compare 脚本.md 分镜.md
      检查分镜中每条“- 口播：”行是否逐句出现在脚本里（忽略空白、加粗和引号）。
      方括号占位、“按分支”指引行会跳过或按原样比较。不一致时退出码为 1。`;

const CHAR = /[一-鿿A-Za-z0-9]/g;
/** Python：^\s*-\s*口播(?:（[^）]*）)?：(.+)$，re.M。 */
const LINE = new RegExp(`(?:^|(?<=\\n))[${PY_WS}]*-[${PY_WS}]*口播(?:（[^）]*）)?：([^\\n]+)(?=\\n|$)`, 'g');
const NORM = new RegExp(`[${PY_WS}*“”"「」]`, 'g');

export function chars(text: string): number {
  return (text.replace(/\[[^\]]*\]/g, '').match(CHAR) ?? []).length; // 占位不计
}

export function norm(text: string): string {
  return text.replace(NORM, '');
}

function voiceLines(text: string): string[] {
  return [...text.matchAll(LINE)].map((m) => m[1]);
}

/** Python 的 f'{x:.1f}'：只差在恰好一半时（JS 进位、Python 取偶），这里的除法碰不到。 */
const fixed1 = (x: number) => x.toFixed(1);

function count(args: string[], io: Io): number {
  let texts: string[];
  if (args[0] === '--file') {
    if (args[1] === undefined) throw usageError(`--file 要带文件\n${USAGE}`);
    const text = readTextPy(args[1], io.cwd);
    const lines = voiceLines(text);
    texts = lines.length ? lines : [text];
  } else {
    texts = args;
  }
  const total = texts.reduce((n, t) => n + chars(t), 0);
  io.out(`${total} 字（不含方括号占位），约 ${fixed1(total / 5)}–${fixed1(total / 4.5)} 秒\n`);
  emitJson(io, { chars: total, secondsMin: Number(fixed1(total / 5)), secondsMax: Number(fixed1(total / 4.5)) });
  return 0;
}

function compare(scriptPath: string, boardPath: string, io: Io): number {
  const script = norm(readTextPy(scriptPath, io.cwd));
  const board = readTextPy(boardPath, io.cwd);
  const mismatches: string[] = [];
  for (const raw of voiceLines(board)) {
    const line = pyStrip(raw);
    if (line.startsWith('[按分支') || [...line].slice(0, 8).join('').includes('按分支')) continue;
    const first = line.split(/（有介入时|（或：|（如有/)[0];
    for (let piece of first.split(/(?<=[。？！])/)) {
      piece = piece.replace(/——\[按分支[^\]]*\]/g, '——');
      if (pyStrip(piece) && !script.includes(norm(piece))) {
        mismatches.push(pyStrip(piece));
        io.out(`不一致：${pyStrip(piece)}\n`);
      }
    }
  }
  const bad = mismatches.length;
  io.out(bad ? `${bad} 处与脚本不一致\n` : '口播一致\n');
  emitJson(io, { ok: !bad, mismatches });
  return bad ? 1 : 0;
}

export function run(args: string[], io: Io): Promise<number> {
  return guard(io, () => {
    const [cmd, ...rest] = args;
    if (cmd === 'count') return count(rest, io);
    if (cmd === 'compare') {
      if (rest.length < 2) throw usageError(`compare 要两个文件：脚本和分镜\n${USAGE}`);
      return compare(rest[0], rest[1], io);
    }
    throw usageError(USAGE);
  });
}
