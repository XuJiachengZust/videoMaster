// 工具类子命令（vc workspace、voiceover、extract-text、doctor，以及 cut、teardown）共用的小件：
// 参数解析、错误和退出码、最后一行 JSON，以及照 Python 行为写的几个文本函数（这些工具是从模板里的 Python 改写来的，
// 对比测试要求结果一样）。每个工具导出 run(args, io): Promise<number>，args 是 vc <工具> 后面的全部参数。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VcError } from '../db/db.ts';
import type { Io } from '../vc/main.ts';

export type { Io };

/** 给人看的错误：stderr 一行，退出码 code（缺省 1；用法错误 2）。 */
export class ToolError extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export const usageError = (message: string) => new ToolError(message, 2);

export type ToolArgs = { pos: string[]; opts: Record<string, string>; flags: Set<string> };

/** --名字 值、--名字=值、开关；单独的 -- 之后都算位置参数；不认识的 --参数是用法错误（退出码 2）。 */
export function parseToolArgs(args: string[], spec: { strings?: string[]; bools?: string[] } = {}): ToolArgs {
  const strings = new Set(spec.strings ?? []);
  const bools = new Set(spec.bools ?? []);
  const out: ToolArgs = { pos: [], opts: {}, flags: new Set() };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.pos.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith('--')) {
      out.pos.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq >= 0 ? eq : undefined);
    if (bools.has(name)) {
      if (eq >= 0) throw usageError(`--${name} 不带值`);
      out.flags.add(name);
      continue;
    }
    if (!strings.has(name)) throw usageError(`不认识的参数 --${name}`);
    const value = eq >= 0 ? a.slice(eq + 1) : args[++i];
    if (value === undefined) throw usageError(`--${name} 要带值`);
    out.opts[name] = value;
  }
  return out;
}

/** 最后一行 JSON。 */
export function emitJson(io: Io, json: unknown): void {
  io.out(JSON.stringify(json) + '\n');
}

/** 跑一个工具：ToolError 用它的退出码，VcError 退出码 1，其他错误前面加“出错了：”、退出码 1。 */
export async function guard(io: Io, fn: () => Promise<number> | number): Promise<number> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ToolError) {
      io.err(`${err.message}\n`);
      return err.code;
    }
    if (err instanceof VcError) {
      io.err(`${err.message}\n`);
      return 1;
    }
    io.err(`出错了：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

// ---------- 照 Python 的文本行为 ----------

/** Python str.isspace() 的字符（也是 re 的 \s）：比 JS 的 \s 多 \x1c-\x1f、\x85，少 U+FEFF。 */
export const PY_WS = '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const LEADING = new RegExp(`^[${PY_WS}]+`);
const TRAILING = new RegExp(`[${PY_WS}]+$`);

/** Python 的 str.strip()。 */
export function pyStrip(text: string): string {
  return text.replace(LEADING, '').replace(TRAILING, '');
}

/** 按码点数的长度（Python 的 len）。 */
export const pyLen = (text: string) => [...text].length;

const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** 按 UTF-8 严格解码，开头的 BOM 留着（Python 的 bytes.decode('utf-8')）。 */
export function decodeUtf8(data: Uint8Array): string {
  return STRICT_UTF8.decode(data);
}

/** Python 的 Path.read_text(encoding='utf-8')：严格解码，换行统一成 \n。读不到时报“找不到文件”（退出码 1）。 */
export function readTextPy(file: string, cwd = process.cwd()): string {
  let data: Buffer;
  try {
    data = readFileSync(resolve(cwd, file));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new ToolError(code === 'ENOENT' ? `找不到文件：${file}` : `读不了 ${file}（${code ?? String(err)}）`);
  }
  return decodeUtf8(data).replace(/\r\n?/g, '\n');
}

/** Python 的 Path(p).name 和 suffix。 */
export function pyName(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

export function pySuffix(path: string): string {
  const name = pyName(path);
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i) : '';
}

/** Python 字符串的 repr（报错信息里照抄）。 */
export function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (ch === quote || ch === '\\') out += '\\' + ch;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch !== ' ' && NON_PRINTABLE.test(ch)) {
      const hex = c.toString(16);
      out += c <= 0xff ? '\\x' + hex.padStart(2, '0') : c <= 0xffff ? '\\u' + hex.padStart(4, '0') : '\\U' + hex.padStart(8, '0');
    } else out += ch;
  }
  return quote + out + quote;
}

/** Python 的 str.isprintable() 为假的字符：Unicode 的 Other、Separator 类（ASCII 空格除外）。 */
const NON_PRINTABLE = /^[\p{C}\p{Z}]$/u;

/** Python 的 sorted()：按码点比（JS 的 sort 按 UTF-16 码元，补充平面的字会排错）。 */
export function pyCompare(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}
