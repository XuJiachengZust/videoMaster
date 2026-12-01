// teardown 从 teardown.py 改写过来，产物要和 Python 版逐字节一致。这里集中放 Python 语义的小工具：
// round（按二进制精确值、银行家舍入）、float 的 repr 和定点格式、str 的空白和切行、surrogateescape 编解码、
// json.loads（分得清 int 和 float）、json.dumps（ensure_ascii=False 加缩进）、pathlib 的路径处理、shutil.which。
// 取值约定：Python 的 int 用 bigint，float 用 number，bool 用 boolean，None 用 null，dict 用普通对象（键按插入顺序）。
import { accessSync, constants, readlinkSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { resolve as resolvePath } from 'node:path';

export type PyValue = null | boolean | number | bigint | string | PyValue[] | PyDict;
export type PyDict = { [key: string]: PyValue };
/** Python 里 isinstance(x, (int, float)) 为真的值（bool 也是 int）。 */
export type PyNum = number | bigint | boolean;

/** Python 会抛的异常：kind 是异常类名（KeyError、TypeError……），对比测试只比类名。 */
export class PyError extends Error {
  kind: string;
  constructor(kind: string, message = '') {
    super(message ? `${kind}: ${message}` : kind);
    this.kind = kind;
  }
}

// ---------- 数字 ----------

const view = new DataView(new ArrayBuffer(8));

/** 有限正数 x 拆成 mant × 2^exp（精确）。 */
function decompose(x: number): { mant: bigint; exp: number } {
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const e = (hi >>> 20) & 0x7ff;
  const mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (e === 0) return { mant, exp: -1074 };
  return { mant: mant | (1n << 52n), exp: e - 1075 };
}

/** |x| × 10^nd 的精确值按“四舍六入五成双”取整（Python 的 dtoa mode 3 就是这样舍入的）。 */
function scaledHalfEven(ax: number, nd: number): bigint {
  if (ax === 0) return 0n;
  const { mant, exp } = decompose(ax);
  let num = mant;
  let den = 1n;
  if (nd >= 0) num *= 10n ** BigInt(nd);
  else den *= 10n ** BigInt(-nd);
  if (exp >= 0) num <<= BigInt(exp);
  else den <<= BigInt(-exp);
  const q = num / den;
  const twice = 2n * (num % den);
  if (twice > den || (twice === den && (q & 1n) === 1n)) return q + 1n;
  return q;
}

const isNeg = (x: number) => x < 0 || Object.is(x, -0);

/** round(x, nd)，x 是 float：结果仍是 float。 */
export function pyRound(x: number, nd: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  if (nd > 323) return x;
  if (nd < -308) return 0 * x;
  const q = scaledHalfEven(Math.abs(x), nd);
  return Number(`${x < 0 ? '-' : ''}${q}e${-nd}`);
}

/** round(x)，x 是 float：结果是 int（银行家舍入）。 */
export function pyRoundInt(x: number): bigint {
  if (Number.isNaN(x)) throw new PyError('ValueError', 'cannot convert float NaN to integer');
  if (!Number.isFinite(x)) throw new PyError('OverflowError', 'cannot convert float infinity to integer');
  const q = scaledHalfEven(Math.abs(x), 0);
  return x < 0 ? -q : q;
}

/** round(v, nd)，v 可能是 int、bool 或 float（whisper 的 p 偶尔写成整数）。 */
export function pyRoundAny(v: PyNum, nd: number): bigint | number {
  if (typeof v === 'boolean') return v ? 1n : 0n;
  if (typeof v === 'bigint') return v;
  return pyRound(v, nd);
}

/** f"{x:.{prec}f}"，width>0 时是 f"{x:0{width}.{prec}f}"（补零放在符号后面）。 */
export function formatFixed(x: number, prec: number, width = 0): string {
  let sign = '';
  let body: string;
  if (Number.isNaN(x)) body = 'nan';
  else if (!Number.isFinite(x)) {
    sign = x < 0 ? '-' : '';
    body = 'inf';
  } else {
    sign = isNeg(x) ? '-' : '';
    const q = scaledHalfEven(Math.abs(x), prec).toString();
    if (prec === 0) body = q;
    else {
      const p = q.padStart(prec + 1, '0');
      body = `${p.slice(0, -prec)}.${p.slice(-prec)}`;
    }
  }
  const pad = width - sign.length - body.length;
  return sign + (pad > 0 ? '0'.repeat(pad) : '') + body;
}

/** f"{n:0{width}d}"，n 是 int。 */
export function formatInt(n: number | bigint, width: number): string {
  const v = BigInt(n);
  const sign = v < 0n ? '-' : '';
  const body = (v < 0n ? -v : v).toString();
  return sign + body.padStart(width - sign.length, '0');
}

/** repr(float)：最短能还原的数字，指数在 [-4, 16) 之外用科学计数法，整数补 .0。 */
export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return 'nan';
  if (x === Infinity) return 'inf';
  if (x === -Infinity) return '-inf';
  const [m, e] = Math.abs(x).toExponential().split('e');
  const digits = m.replace('.', '');
  const decpt = Number(e) + 1;
  let body: string;
  if (decpt <= -4 || decpt > 16) {
    const exp = decpt - 1;
    body = `${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ''}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  } else if (decpt <= 0) body = `0.${'0'.repeat(-decpt)}${digits}`;
  else if (decpt >= digits.length) body = `${digits}${'0'.repeat(decpt - digits.length)}.0`;
  else body = `${digits.slice(0, decpt)}.${digits.slice(decpt)}`;
  return (isNeg(x) ? '-' : '') + body;
}

/** f"{v}"／str(v)。 */
export function pyStr(v: PyValue | undefined): string {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return floatRepr(v);
  if (typeof v === 'string') return v;
  throw new PyError('TypeError', 'pyStr 只处理标量');
}

export const isPyNum = (v: PyValue | undefined): v is PyNum => typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean';

/** 参与 float 运算时的值（int/int 的真除法在 2^53 以内和 float 除法结果一样）。 */
export function toFloat(v: PyValue | undefined): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new PyError('TypeError', `unsupported operand type: ${pyTypeName(v)}`);
}

export function pyTypeName(v: PyValue | undefined): string {
  if (v === null || v === undefined) return 'NoneType';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'bigint') return 'int';
  if (typeof v === 'number') return 'float';
  if (typeof v === 'string') return 'str';
  return Array.isArray(v) ? 'list' : 'dict';
}

/** a < b，数字之间（int 和 float 混比）；别的类型 Python 会抛 TypeError。 */
export function numLt(a: PyValue, b: PyValue): boolean {
  if (!isPyNum(a) || !isPyNum(b)) throw new PyError('TypeError', `'<' not supported between instances of '${pyTypeName(a)}' and '${pyTypeName(b)}'`);
  if (typeof a !== 'number' && typeof b !== 'number') return BigInt(a) < BigInt(b);
  return toFloat(a) < toFloat(b);
}

/** a - b：两个都是 int 时按整数算，否则按 float。 */
export function numSub(a: PyValue, b: PyValue): bigint | number {
  if (!isPyNum(a) || !isPyNum(b)) throw new PyError('TypeError', `unsupported operand type(s) for -: '${pyTypeName(a)}' and '${pyTypeName(b)}'`);
  if (typeof a !== 'number' && typeof b !== 'number') return BigInt(a) - BigInt(b);
  return toFloat(a) - toFloat(b);
}

/** min(a, b)：b < a 才换（NaN 的行为和 Python 一样）。 */
export const pyMin = (a: number, b: number) => (b < a ? b : a);
/** max(a, b)：b > a 才换。 */
export const pyMax = (a: number, b: number) => (b > a ? b : a);

/** min(list)／max(list)：返回第一个最小（大）的那个元素本身，保留 int/float 类型。 */
export function pyMinOf<T extends PyValue>(items: T[]): T {
  if (!items.length) throw new PyError('ValueError', 'min() arg is an empty sequence');
  let best = items[0];
  for (const v of items.slice(1)) if (numLt(v, best)) best = v;
  return best;
}
export function pyMaxOf<T extends PyValue>(items: T[]): T {
  if (!items.length) throw new PyError('ValueError', 'max() arg is an empty sequence');
  let best = items[0];
  for (const v of items.slice(1)) if (numLt(best, v)) best = v;
  return best;
}

/** divmod(x, y)，float 版（CPython float_divmod）。 */
export function floatDivmod(vx: number, wx: number): [number, number] {
  if (wx === 0) throw new PyError('ZeroDivisionError', 'float divmod()');
  let mod = vx % wx;
  let div = (vx - mod) / wx;
  if (mod !== 0) {
    if (wx < 0 !== mod < 0) {
      mod += wx;
      div -= 1.0;
    }
  } else mod = wx < 0 ? -0 : 0;
  let floordiv: number;
  if (div !== 0) {
    floordiv = Math.floor(div);
    if (div - floordiv > 0.5) floordiv += 1.0;
  } else floordiv = isNeg(vx / wx) ? -0 : 0;
  return [floordiv, mod];
}

/** divmod(a, b)，int 版（向下取整）。 */
export function intDivmod(a: bigint, b: bigint): [bigint, bigint] {
  if (b === 0n) throw new PyError('ZeroDivisionError', 'integer division or modulo by zero');
  let q = a / b;
  let r = a % b;
  if (r !== 0n && r < 0n !== b < 0n) {
    q -= 1n;
    r += b;
  }
  return [q, r];
}

// ---------- 字符串 ----------

/** str.isspace() 的字符（Unicode 13，Python 3.9）。 */
const SPACES = new Set([
  0x9, 0xa, 0xb, 0xc, 0xd, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007,
  0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);
/** str.splitlines() 认的换行。 */
const LINE_BREAKS = new Set([0xa, 0xb, 0xc, 0xd, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029]);

export const isPySpace = (cp: number) => SPACES.has(cp);

/** 第一个码点。 */
export const firstChar = (s: string) => String.fromCodePoint(s.codePointAt(0)!);
/** 最后一个码点（末尾是代理对时取整个字符）。 */
export function lastChar(s: string): string {
  const c = s.charCodeAt(s.length - 1);
  if (c >= 0xdc00 && c <= 0xdfff && s.length >= 2) {
    const h = s.charCodeAt(s.length - 2);
    if (h >= 0xd800 && h <= 0xdbff) return s.slice(-2);
  }
  return s.slice(-1);
}

// 空白和标点都在 BMP 里、不是代理项，按 UTF-16 码元逐个看就和按码点看一样。
function stripper(chars: string | undefined): (c: number) => boolean {
  if (chars === undefined) return isPySpace;
  const set = new Set([...chars].map((c) => c.codePointAt(0)!));
  return (c) => set.has(c);
}

/** str.strip([chars])。 */
export function pyStrip(s: string, chars?: string): string {
  const hit = stripper(chars);
  let a = 0;
  let b = s.length;
  while (a < b && hit(s.charCodeAt(a))) a++;
  while (b > a && hit(s.charCodeAt(b - 1))) b--;
  return s.slice(a, b);
}

/** str.rstrip([chars])。 */
export function pyRstrip(s: string, chars?: string): string {
  const hit = stripper(chars);
  let b = s.length;
  while (b > 0 && hit(s.charCodeAt(b - 1))) b--;
  return s.slice(0, b);
}

/** str.splitlines()。 */
export function pySplitlines(s: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (LINE_BREAKS.has(c)) {
      out.push(s.slice(start, i));
      if (c === 0xd && s.charCodeAt(i + 1) === 0xa) i++;
      start = ++i;
    } else i++;
  }
  if (start < s.length) out.push(s.slice(start));
  return out;
}

/** s[-n:]，按码点数。 */
export function tailChars(s: string, n: number): string {
  const cps = [...s];
  return cps.length <= n ? s : cps.slice(-n).join('');
}

/** repr(str)（只用在参数错误的提示里）。 */
export function pyStrRepr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (ch === quote || ch === '\\') out += `\\${ch}`;
    else if (ch === '\t') out += '\\t';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (cp < 0x20 || cp === 0x7f || (cp > 0x7f && cp !== 0x20 && /^[\p{C}\p{Z}]$/u.test(ch))) {
      if (cp < 0x100) out += `\\x${cp.toString(16).padStart(2, '0')}`;
      else if (cp < 0x10000) out += `\\u${cp.toString(16).padStart(4, '0')}`;
      else out += `\\U${cp.toString(16).padStart(8, '0')}`;
    } else out += ch;
  }
  return out + quote;
}

/** Unicode 十进制数字（\p{Nd}）的值：Nd 都是连续的 0–9 一组。 */
function digitValue(cp: number): number {
  let start = cp;
  while (start > 0 && /^\p{Nd}$/u.test(String.fromCodePoint(start - 1))) start--;
  return (cp - start) % 10;
}

/** float(str)／int(str) 之前 Python 做的转换：ASCII 原样，其余的 Unicode 空白变空格、Unicode 数字变 ASCII、别的记成 ?；
 * 再去掉首尾的 ASCII 空白。 */
function asciiNumber(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x7f) out += ch;
    else if (isPySpace(cp)) out += ' ';
    else if (/^\p{Nd}$/u.test(ch)) out += String(digitValue(cp));
    else out += '?';
  }
  return out.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');
}

const FLOAT_RE = /^[+-]?(?:(?:\d(?:_?\d)*)(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;
const SPECIAL_RE = /^([+-]?)(inf|infinity|nan)$/i;

/** float(str)：认 Python 认的写法（下划线分组、inf、nan、首尾空白、Unicode 数字），不认的抛 ValueError。 */
export function pyFloat(s: string): number {
  const t = asciiNumber(s);
  const special = SPECIAL_RE.exec(t);
  if (special) {
    if (special[2].toLowerCase() === 'nan') return NaN;
    return special[1] === '-' ? -Infinity : Infinity;
  }
  if (!FLOAT_RE.test(t)) throw new PyError('ValueError', `could not convert string to float: ${pyStrRepr(s)}`);
  return Number(t.replaceAll('_', ''));
}

/** int(str)，十进制。 */
export function pyInt(s: string): bigint {
  const t = asciiNumber(s);
  if (!/^[+-]?\d(?:_?\d)*$/.test(t)) throw new PyError('ValueError', `invalid literal for int() with base 10: ${pyStrRepr(s)}`);
  return BigInt(t.replaceAll('_', ''));
}

/** 按码点比较（Python 的字符串排序）。 */
export function pyStrCmp(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

// ---------- 字节 ----------

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lenient = new TextDecoder('utf-8', { ignoreBOM: true });

/** i 处开始的合法 UTF-8 序列长度，不合法返回 0。 */
function seqLen(b: Uint8Array, i: number): number {
  const b0 = b[i];
  const cont = (k: number, lo = 0x80, hi = 0xbf) => i + k < b.length && b[i + k] >= lo && b[i + k] <= hi;
  if (b0 < 0x80) return 1;
  if (b0 >= 0xc2 && b0 <= 0xdf) return cont(1) ? 2 : 0;
  if (b0 === 0xe0) return cont(1, 0xa0) && cont(2) ? 3 : 0;
  if ((b0 >= 0xe1 && b0 <= 0xec) || b0 === 0xee || b0 === 0xef) return cont(1) && cont(2) ? 3 : 0;
  if (b0 === 0xed) return cont(1, 0x80, 0x9f) && cont(2) ? 3 : 0;
  if (b0 === 0xf0) return cont(1, 0x90) && cont(2) && cont(3) ? 4 : 0;
  if (b0 >= 0xf1 && b0 <= 0xf3) return cont(1) && cont(2) && cont(3) ? 4 : 0;
  if (b0 === 0xf4) return cont(1, 0x80, 0x8f) && cont(2) && cont(3) ? 4 : 0;
  return 0;
}

/** bytes.decode('utf-8', 'surrogateescape')：解不了的字节记成 U+DC80–U+DCFF。 */
export function seDecode(buf: Uint8Array): string {
  try {
    return strict.decode(buf);
  } catch {
    // 有坏字节，逐个找
  }
  const parts: string[] = [];
  let run = 0;
  let i = 0;
  while (i < buf.length) {
    const n = seqLen(buf, i);
    if (n) {
      i += n;
      continue;
    }
    if (run < i) parts.push(strict.decode(buf.subarray(run, i)));
    parts.push(String.fromCharCode(0xdc00 + buf[i]));
    run = ++i;
  }
  if (run < buf.length) parts.push(strict.decode(buf.subarray(run)));
  return parts.join('');
}

/** str.encode('utf-8', 'surrogateescape')：U+DC80–U+DCFF 还原成原字节，其他孤立代理项抛 UnicodeEncodeError。 */
export function seEncode(s: string): Uint8Array {
  if (!/[\ud800-\udfff]/.test(s)) return Buffer.from(s, 'utf8');
  const out: number[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xdc80 && cp <= 0xdcff) out.push(cp - 0xdc00);
    else if (cp >= 0xd800 && cp <= 0xdfff) throw new PyError('UnicodeEncodeError', `surrogates not allowed: ${cp.toString(16)}`);
    else out.push(...Buffer.from(ch, 'utf8'));
  }
  return Uint8Array.from(out);
}

/** bytes.decode('utf-8')，解不了返回 null（不像 TextDecoder 默认那样吞掉开头的 BOM）。 */
export function utf8Strict(b: Uint8Array): string | null {
  try {
    return strict.decode(b);
  } catch {
    return null;
  }
}

/** bytes.decode('utf-8', 'replace')：每个最大非法子段换成一个 U+FFFD（和 WHATWG 的做法相同）。 */
export const utf8Replace = (b: Uint8Array) => lenient.decode(b);

/** 子进程输出按文本模式读：UTF-8（坏字节换成 U+FFFD），\r\n 和 \r 都换成 \n。 */
export const textMode = (b: Uint8Array) => lenient.decode(b).replace(/\r\n?/g, '\n');

// ---------- JSON ----------

/** json.loads（C 扫描器、strict）：数字没有小数点和指数的是 int（bigint），否则是 float；认 NaN、Infinity。 */
export function pyLoads(s: string): PyValue {
  const fail = (msg: string, at: number): never => {
    throw new PyError('JSONDecodeError', `${msg} (char ${at})`);
  };
  if (s.charCodeAt(0) === 0xfeff) fail('Unexpected UTF-8 BOM (decode using utf-8-sig)', 0);
  const n = s.length;
  let i = 0;
  const ws = () => {
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 0x20 || c === 0x9 || c === 0xa || c === 0xd) i++;
      else break;
    }
  };
  const isDigit = (k: number) => k < n && s.charCodeAt(k) >= 0x30 && s.charCodeAt(k) <= 0x39;
  const str = (): string => {
    // i 指在开头的引号后面
    const begin = i - 1;
    let out = '';
    let chunk = i;
    for (;;) {
      if (i >= n) fail('Unterminated string starting at', begin);
      const c = s.charCodeAt(i);
      if (c === 0x22) {
        out += s.slice(chunk, i);
        i++;
        return out;
      }
      if (c < 0x20) fail('Invalid control character at', i);
      if (c !== 0x5c) {
        i++;
        continue;
      }
      out += s.slice(chunk, i);
      const e = s[i + 1];
      if (e === undefined) fail('Unterminated string starting at', begin);
      if (e === 'u') {
        const hex = s.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Invalid \\uXXXX escape', i + 1);
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
      } else {
        const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (!(e in map)) fail('Invalid \\escape', i);
        out += map[e];
        i += 2;
      }
      chunk = i;
    }
  };
  const value = (): PyValue => {
    if (i >= n) fail('Expecting value', i);
    const c = s[i];
    if (c === '"') {
      i++;
      return str();
    }
    if (c === '{') {
      i++;
      const obj: PyDict = {};
      ws();
      if (s[i] === '}') {
        i++;
        return obj;
      }
      for (;;) {
        if (s[i] !== '"') fail('Expecting property name enclosed in double quotes', i);
        i++;
        const key = str();
        ws();
        if (s[i] !== ':') fail("Expecting ':' delimiter", i);
        i++;
        ws();
        const v = value();
        Object.defineProperty(obj, key, { value: v, writable: true, enumerable: true, configurable: true });
        ws();
        if (s[i] === '}') {
          i++;
          return obj;
        }
        if (s[i] !== ',') fail("Expecting ',' delimiter", i);
        i++;
        ws();
      }
    }
    if (c === '[') {
      i++;
      const arr: PyValue[] = [];
      ws();
      if (s[i] === ']') {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(value());
        ws();
        if (s[i] === ']') {
          i++;
          return arr;
        }
        if (s[i] !== ',') fail("Expecting ',' delimiter", i);
        i++;
        ws();
      }
    }
    for (const [word, v] of [['null', null], ['true', true], ['false', false], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity]] as const) {
      if (s.startsWith(word, i)) {
        i += word.length;
        return v;
      }
    }
    const start = i;
    if (s[i] === '-') i++;
    if (i < n && s[i] >= '1' && s[i] <= '9') {
      i++;
      while (isDigit(i)) i++;
    } else if (s[i] === '0') i++;
    else {
      i = start;
      fail('Expecting value', start);
    }
    let isFloat = false;
    if (s[i] === '.' && isDigit(i + 1)) {
      isFloat = true;
      i += 2;
      while (isDigit(i)) i++;
    }
    if (s[i] === 'e' || s[i] === 'E') {
      const eStart = i;
      i++;
      if (s[i] === '-' || s[i] === '+') i++;
      const digits = i;
      while (isDigit(i)) i++;
      if (i > digits) isFloat = true;
      else i = eStart;
    }
    const text = s.slice(start, i);
    return isFloat ? Number(text) : BigInt(text);
  };
  ws();
  const v = value();
  ws();
  if (i !== n) fail('Extra data', i);
  return v;
}

/** json.dumps(v, ensure_ascii=False, indent=indent)；indent 为 null 时是单行（分隔符 ", " 和 ": "）。 */
export function pyDumps(v: PyValue | undefined, indent: number | null): string {
  const unit = ' '.repeat(indent ?? 0);
  const enc = (x: PyValue | undefined, level: number): string => {
    if (x === null || x === undefined) return 'null';
    if (x === true) return 'true';
    if (x === false) return 'false';
    if (typeof x === 'bigint') return x.toString();
    if (typeof x === 'number') {
      if (Number.isNaN(x)) return 'NaN';
      if (x === Infinity) return 'Infinity';
      if (x === -Infinity) return '-Infinity';
      return floatRepr(x);
    }
    // 没有孤立代理项时 JSON.stringify 的转义和 Python 的 ensure_ascii=False 一样
    if (typeof x === 'string') return JSON.stringify(x);
    const inner = indent === null ? '' : '\n' + unit.repeat(level + 1);
    const close = indent === null ? '' : '\n' + unit.repeat(level);
    const sep = indent === null ? ', ' : ',' + inner;
    if (Array.isArray(x)) {
      if (!x.length) return '[]';
      return '[' + inner + x.map((e) => enc(e, level + 1)).join(sep) + close + ']';
    }
    const keys = Object.keys(x);
    if (!keys.length) return '{}';
    return '{' + inner + keys.map((k) => `${JSON.stringify(k)}: ${enc(x[k], level + 1)}`).join(sep) + close + '}';
  };
  return enc(v, 0);
}

// ---------- dict 取值 ----------

export const isDict = (v: PyValue | undefined): v is PyDict => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: PyDict, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** d.get(key, default)：d 不是 dict 时 Python 抛 AttributeError。 */
export function dget(d: PyValue | undefined, key: string, dflt: PyValue = null): PyValue {
  if (!isDict(d)) throw new PyError('AttributeError', `'${pyTypeName(d)}' object has no attribute 'get'`);
  return own(d, key) ? d[key] : dflt;
}

/** d[key]：缺键 KeyError，不是 dict 时 TypeError。 */
export function ditem(d: PyValue | undefined, key: string): PyValue {
  if (!isDict(d)) throw new PyError('TypeError', `'${pyTypeName(d)}' object is not subscriptable by str`);
  if (!own(d, key)) throw new PyError('KeyError', JSON.stringify(key));
  return d[key];
}

/** 要当 str 用的值（.startswith 等），不是 str 时 AttributeError。 */
export function asStr(v: PyValue): string {
  if (typeof v !== 'string') throw new PyError('AttributeError', `'${pyTypeName(v)}' object has no attribute 'startswith'`);
  return v;
}

/** for x in v：list 照常；dict 迭代键；str 迭代字符；其他 TypeError。 */
export function iter(v: PyValue): PyValue[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [...v];
  if (isDict(v)) return Object.keys(v);
  throw new PyError('TypeError', `'${pyTypeName(v)}' object is not iterable`);
}

// ---------- 路径 ----------

/** str(PurePosixPath(p))：去掉空段和 .，保留 ..；开头恰好两个 / 时保留两个。 */
export function pathNormalize(p: string): string {
  let root = '';
  let rest = p;
  if (p.startsWith('/')) {
    rest = p.replace(/^\/+/, '');
    root = p.length - rest.length === 2 ? '//' : '/';
  }
  const parts = rest.split('/').filter((x) => x && x !== '.');
  return root + parts.join('/') || '.';
}

/** PurePosixPath(p).name。 */
export function pathName(p: string): string {
  const parts = pathNormalize(p).replace(/^\/+/, '').split('/');
  const last = parts[parts.length - 1];
  return last === '.' ? '' : last;
}

/** path / name。 */
export const pathJoin = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`);

/** Path(p).expanduser()。 */
export function expandUser(p: string, env: NodeJS.ProcessEnv): string {
  const norm = pathNormalize(p);
  if (norm.startsWith('/') || !norm.startsWith('~')) return norm;
  const [first, ...rest] = norm.split('/');
  const user = first.slice(1);
  let home: string;
  if (!user) home = env.HOME !== undefined ? env.HOME : homedir();
  else if (user === userInfo().username) home = homedir();
  else throw new PyError('RuntimeError', "Can't determine home directory");
  if (!home) return pathNormalize(rest.join('/'));
  return pathNormalize(rest.length ? pathJoin(home, rest.join('/')) : home);
}

/** Path(p).resolve()（Python 3.9，非 strict）：逐段解开符号链接，.. 按解开后的路径往上，不存在的部分照抄。 */
export function pyResolve(p: string, cwd: string): string {
  const seen = new Map<string, string | null>();
  const walk = (base: string, rest: string): string => {
    let path = rest.startsWith('/') ? '' : base;
    for (const name of rest.split('/')) {
      if (!name || name === '.') continue;
      if (name === '..') {
        path = path.slice(0, Math.max(0, path.lastIndexOf('/')));
        continue;
      }
      const next = path.endsWith('/') ? path + name : `${path}/${name}`;
      if (seen.has(next)) {
        const cached = seen.get(next);
        if (cached != null) {
          path = cached;
          continue;
        }
        throw new PyError('RuntimeError', `Symlink loop from '${next}'`);
      }
      let target: string;
      try {
        target = readlinkSync(next);
      } catch {
        path = next;
        continue;
      }
      seen.set(next, null);
      path = walk(path, target);
      seen.set(next, path);
    }
    return path;
  };
  return walk(p.startsWith('/') ? '' : cwd, p) || '/';
}

/** shutil.which(cmd)：按 env.PATH 找可执行的普通文件（空的 PATH 段指当前目录）。 */
export function which(cmd: string, env: NodeJS.ProcessEnv, cwd: string): string | null {
  const ok = (f: string) => {
    try {
      const abs = resolvePath(cwd, f);
      accessSync(abs, constants.X_OK);
      return !statSync(abs).isDirectory();
    } catch {
      return false;
    }
  };
  if (cmd.includes('/')) return ok(cmd) ? cmd : null;
  const path = env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin';
  if (!path) return null;
  const seen = new Set<string>();
  for (const dir of path.split(':')) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const file = dir ? pathJoin(dir, cmd) : cmd;
    if (ok(file)) return file;
  }
  return null;
}
