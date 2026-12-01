// talking_cut.py 改写成 Node 时用的 Python 兼容小工具：数字怎么印、JSON 怎么读写、报错怎么说，都要和
// Python（容器里的 3.11；本机 3.9 结果相同）一字不差。只收 vc cut 用得到的部分。
//
// 值的约定：Python 的 int 用 bigint，float 用 number，dict 用 Map（保留键的顺序和重复键的处理），list 用数组，
// str 用 string，None 用 null，True/False 用 boolean。JSON 读进来就是这几种，写出去也按这几种区分 1 和 1.0。
import { accessSync, closeSync, constants, openSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { constants as osConstants } from 'node:os';

export type PyDict = Map<string, PyVal>;
export type PyVal = null | boolean | string | bigint | number | PyVal[] | PyDict;
export type PyNum = boolean | bigint | number;

/** Python 里没接住的异常：原版打 traceback、退出码 1；这里只打最后一行“类型: 说明”。 */
export class PyCrash extends Error {
  pyType: string;
  constructor(pyType: string, message: string) {
    super(message);
    this.pyType = pyType;
  }
  get line(): string {
    return this.message ? `${this.pyType}: ${this.message}` : this.pyType;
  }
}

/** OSError 及其子类（load 会接住）。 */
export class PyOSError extends PyCrash {}
/** ValueError 及其子类（JSONDecodeError、UnicodeDecodeError，load 会接住）。 */
export class PyValueError extends PyCrash {}

// ---------- 类型名、真假、哈希 ----------

export function typeName(v: PyVal | undefined): string {
  if (v === null || v === undefined) return 'NoneType';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'string') return 'str';
  if (typeof v === 'bigint') return 'int';
  if (typeof v === 'number') return 'float';
  if (Array.isArray(v)) return 'list';
  return 'dict';
}

/** bool(v)。 */
export function truthy(v: PyVal | undefined): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > 0;
  if (typeof v === 'bigint') return v !== 0n;
  if (typeof v === 'number') return v !== 0; // NaN 为真
  if (Array.isArray(v)) return v.length > 0;
  return v.size > 0;
}

/** dict/set 的键：Python 里相等（1 == 1.0 == True）的值得到同一个键；list、dict 不能当键。 */
export function hashKey(v: PyVal | undefined): string {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'string') return 's' + v;
  if (typeof v === 'boolean') return v ? 'n1' : 'n0';
  if (typeof v === 'bigint') return 'n' + v.toString();
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'nan';
    if (Number.isInteger(v)) return 'n' + BigInt(v).toString();
    return 'f' + String(v);
  }
  throw new PyCrash('TypeError', `unhashable type: '${typeName(v)}'`);
}

/** d[key]：没有就 KeyError。 */
export function item(d: PyVal, key: string): PyVal {
  if (!(d instanceof Map)) {
    if (Array.isArray(d)) throw new PyCrash('TypeError', 'list indices must be integers or slices, not str');
    if (typeof d === 'string') throw new PyCrash('TypeError', 'string indices must be integers');
    throw new PyCrash('TypeError', `'${typeName(d)}' object is not subscriptable`);
  }
  if (!d.has(key)) throw new PyCrash('KeyError', strRepr(key));
  return d.get(key) as PyVal;
}

/** d.get(key, default)：d 不是 dict 就 AttributeError。 */
export function dget(d: PyVal, key: string, dflt: PyVal = null): PyVal {
  if (!(d instanceof Map)) throw new PyCrash('AttributeError', `'${typeName(d)}' object has no attribute 'get'`);
  return d.has(key) ? (d.get(key) as PyVal) : dflt;
}

/** for x in v：str 按字符，dict 按键。 */
export function iter(v: PyVal): PyVal[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return Array.from(v);
  if (v instanceof Map) return [...v.keys()];
  throw new PyCrash('TypeError', `'${typeName(v)}' object is not iterable`);
}

// ---------- 数值运算（int 和 float 混算时按 Python 的规则） ----------

function isNum(v: PyVal | undefined): v is PyNum {
  return typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean';
}

const asInt = (v: boolean | bigint) => (typeof v === 'boolean' ? (v ? 1n : 0n) : v);

/** float(int)：太大时 OverflowError。 */
export function intToFloat(v: bigint): number {
  const x = Number(v);
  if (!Number.isFinite(x)) throw new PyCrash('OverflowError', 'int too large to convert to float');
  return x;
}

export function toNumber(v: PyNum): number {
  return typeof v === 'number' ? v : intToFloat(asInt(v));
}

function binop(op: string, a: PyVal, b: PyVal): never {
  throw new PyCrash('TypeError', `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`);
}

/** a + b（数字、str、list）。 */
export function add(a: PyVal, b: PyVal): PyVal {
  if (isNum(a) && isNum(b)) {
    if (typeof a !== 'number' && typeof b !== 'number') return asInt(a) + asInt(b);
    return toNumber(a) + toNumber(b);
  }
  if (typeof a === 'string') {
    if (typeof b === 'string') return a + b;
    throw new PyCrash('TypeError', `can only concatenate str (not "${typeName(b)}") to str`);
  }
  if (Array.isArray(a)) {
    if (Array.isArray(b)) return [...a, ...b];
    throw new PyCrash('TypeError', `can only concatenate list (not "${typeName(b)}") to list`);
  }
  return binop('+', a, b);
}

export function sub(a: PyVal, b: PyVal): PyNum {
  if (!isNum(a) || !isNum(b)) return binop('-', a, b);
  if (typeof a !== 'number' && typeof b !== 'number') return asInt(a) - asInt(b);
  return toNumber(a) - toNumber(b);
}

export function mul(a: PyVal, b: PyVal): PyNum {
  if (!isNum(a) || !isNum(b)) return binop('*', a, b);
  if (typeof a !== 'number' && typeof b !== 'number') return asInt(a) * asInt(b);
  return toNumber(a) * toNumber(b);
}

/** a / b（真除法，结果总是 float）。 */
export function truediv(a: PyVal, b: PyVal): number {
  if (!isNum(a) || !isNum(b)) return binop('/', a, b);
  if (typeof a !== 'number' && typeof b !== 'number') return intDiv(asInt(a), asInt(b));
  const y = toNumber(b);
  if (y === 0) throw new PyCrash('ZeroDivisionError', 'float division by zero');
  return toNumber(a) / y;
}

/** int / int：Python 按精确值舍入；这里只会除以 10 的幂或小整数，大数时退回到十进制串。 */
function intDiv(a: bigint, b: bigint): number {
  if (b === 0n) throw new PyCrash('ZeroDivisionError', 'division by zero');
  const lim = 1n << 53n;
  if (a < lim && a > -lim && b < lim && b > -lim) return Number(a) / Number(b);
  if (b === 1000n) {
    const neg = a < 0n;
    const m = neg ? -a : a;
    return Number(`${neg ? '-' : ''}${m / 1000n}.${(m % 1000n).toString().padStart(3, '0')}`);
  }
  return Number(a) / Number(b);
}

export function abs(v: PyNum): PyNum {
  if (typeof v === 'number') return Math.abs(v);
  const i = asInt(v);
  return i < 0n ? -i : i;
}

function cmpErr(op: string, a: PyVal, b: PyVal): never {
  throw new PyCrash('TypeError', `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`);
}

/** a < b（数字之间精确比较，str 按码位，list 按字典序）。 */
export function lt(a: PyVal, b: PyVal): boolean {
  if (isNum(a) && isNum(b)) return (typeof a === 'boolean' ? asInt(a) : a) < (typeof b === 'boolean' ? asInt(b) : b);
  if (typeof a === 'string' && typeof b === 'string') return cmpStr(a, b) < 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (!eq(a[i], b[i])) return lt(a[i], b[i]);
    }
    return a.length < b.length;
  }
  return cmpErr('<', a, b);
}

export const gt = (a: PyVal, b: PyVal) => lt(b, a);

/** a == b（JSON 值之间）。 */
export function eq(a: PyVal, b: PyVal): boolean {
  if (isNum(a) && isNum(b)) {
    const x = typeof a === 'boolean' ? asInt(a) : a;
    const y = typeof b === 'boolean' ? asInt(b) : b;
    // bigint 和 number 用 == 比的是精确值
    return x == y;
  }
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !eq(v, b.get(k) as PyVal)) return false;
    return true;
  }
  return false;
}

function cmpStr(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i].codePointAt(0) ?? 0) - (y[i].codePointAt(0) ?? 0);
    if (d) return d;
  }
  return x.length - y.length;
}

/** max(a, b)：b 更大才换，相等时留 a（-0.0、NaN 的结果和 Python 一样）。 */
export function max<T extends PyVal>(a: T, b: T): T {
  return lt(a, b) ? b : a;
}

export function min<T extends PyVal>(a: T, b: T): T {
  return lt(b, a) ? b : a;
}

/** 只有 float 的 max/min（热路径，不走类型判断）。 */
export const fmax = (a: number, b: number) => (b > a ? b : a);
export const fmin = (a: number, b: number) => (b < a ? b : a);

/**
 * sum(items)：照 Python 3.9–3.11 的实现，从 int 0 起，整数精确相加，遇到 float 后逐个直接相加。
 * （3.12 起 float 改成补偿求和，结果会差最后一位；容器里是 3.11。）
 */
export function sum(items: PyVal[]): PyNum {
  let i = 0;
  let iacc = 0n;
  for (; i < items.length; i++) {
    const x = items[i];
    if (typeof x === 'bigint' || typeof x === 'boolean') iacc += asInt(x);
    else break;
  }
  if (i === items.length) return iacc;
  let f = add(iacc, items[i]);
  for (i++; i < items.length; i++) {
    const x = items[i];
    if (typeof f === 'number' && (typeof x === 'number' || typeof x === 'bigint' || typeof x === 'boolean')) {
      f = f + toNumber(x);
    } else f = add(f, x);
  }
  return f as PyNum;
}

/** 全是 float 的 sum（plan 里的几处）：从 0 起逐个相加；空的时候是 int 0，这里用 0 表示（用到的地方都会再转成 float）。 */
export function fsum(items: number[]): number {
  let f = 0;
  for (const x of items) f = f + x;
  return f;
}

// ---------- float 的精确十进制：round、格式化 ----------

const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);

/** 有限的 x：|x| = num / 2^shift，精确。 */
function exactParts(x: number): { neg: boolean; num: bigint; shift: bigint } {
  F64[0] = x;
  const bits = U64[0];
  const neg = bits >> 63n === 1n;
  const expBits = (bits >> 52n) & 0x7ffn;
  const frac = bits & 0xfffffffffffffn;
  const mant = expBits === 0n ? frac : frac | (1n << 52n);
  const e = expBits === 0n ? -1074n : expBits - 1075n;
  return e >= 0n ? { neg, num: mant << e, shift: 0n } : { neg, num: mant, shift: -e };
}

/** |x| × 10^nd 按精确值四舍六入五成双取整。 */
function scaled(x: number, nd: number): { neg: boolean; q: bigint } {
  const { neg, num, shift } = exactParts(x);
  const v = num * 10n ** BigInt(nd);
  if (shift === 0n) return { neg, q: v };
  let q = v >> shift;
  const r = v - (q << shift);
  const half = 1n << (shift - 1n);
  if (r > half || (r === half && (q & 1n) === 1n)) q += 1n;
  return { neg, q };
}

/** round(x, nd)，x 是 float。 */
export function roundTo(x: number, nd: number): number {
  if (!Number.isFinite(x)) return x;
  const { neg, q } = scaled(x, nd);
  if (q === 0n) return neg ? -0 : 0;
  const v = Number(`${q}e-${nd}`);
  return neg ? -v : v;
}

/** round(x)，返回 int。 */
export function roundInt(x: PyNum): bigint {
  if (typeof x !== 'number') return asInt(x);
  if (Number.isNaN(x)) throw new PyCrash('ValueError', 'cannot convert float NaN to integer');
  if (!Number.isFinite(x)) throw new PyCrash('OverflowError', 'cannot convert float infinity to integer');
  const { neg, q } = scaled(x, 0);
  return neg ? -q : q;
}

/** f'{x:.{nd}f}'：x 可以是 int（先转 float）。 */
export function fmtF(v: PyVal, nd: number): string {
  if (typeof v === 'string') throw new PyCrash('ValueError', `Unknown format code 'f' for object of type 'str'`);
  if (!isNum(v)) throw new PyCrash('TypeError', `unsupported format string passed to ${typeName(v)}.__format__`);
  const x = toNumber(v);
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  const { neg, q } = scaled(x, nd);
  let s = q.toString();
  if (nd > 0) {
    s = s.padStart(nd + 1, '0');
    s = `${s.slice(0, -nd)}.${s.slice(-nd)}`;
  }
  return (neg ? '-' : '') + s;
}

/** repr(float)：最短能还原的十进制，指数小于 -4 或不小于 16 时用科学记数。 */
export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return 'nan';
  if (x === Infinity) return 'inf';
  if (x === -Infinity) return '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  const sign = x < 0 ? '-' : '';
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Math.abs(x)));
  if (!m) throw new Error(`floatRepr: ${x}`);
  let digits = m[1] + (m[2] ?? '');
  let decpt = m[1].length + (m[3] ? Number(m[3]) : 0);
  const lead = /^0*/.exec(digits)![0].length;
  digits = digits.slice(lead);
  decpt -= lead;
  digits = digits.replace(/0+$/, '');
  if (decpt <= -4 || decpt > 16) {
    const exp = decpt - 1;
    const mant = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${mant}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  }
  if (decpt <= 0) return `${sign}0.${'0'.repeat(-decpt)}${digits}`;
  if (decpt >= digits.length) return `${sign}${digits}${'0'.repeat(decpt - digits.length)}.0`;
  return `${sign}${digits.slice(0, decpt)}.${digits.slice(decpt)}`;
}

// ---------- 字符串 ----------

// str.isspace() 为真的字符（str.strip()、float()、int() 去掉的空白）
const PY_SPACE = '\t\n\x0b\x0c\r\x1c\x1d\x1e\x1f \x85\xa0                　';

export function strip(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && PY_SPACE.includes(s[a])) a++;
  while (b > a && PY_SPACE.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

/** str.splitlines()。 */
export function splitlines(s: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ('\n\x0b\x0c\x1c\x1d\x1e\x85  '.includes(c)) {
      out.push(s.slice(start, i));
      start = i + 1;
    } else if (c === '\r') {
      out.push(s.slice(start, i));
      if (s[i + 1] === '\n') i++;
      start = i + 1;
    }
  }
  if (start < s.length) out.push(s.slice(start));
  return out;
}

/** s[-n:]，按码位。 */
export function tail(s: string, n: number): string {
  const cps = Array.from(s);
  return cps.length <= n ? s : cps.slice(cps.length - n).join('');
}

const NONPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;
const hex = (n: number, w: number) => n.toString(16).padStart(w, '0');

/** repr(str)。 */
export function strRepr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === quote || ch === '\\') out += '\\' + ch;
    else if (ch === '\t') out += '\\t';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (c < 0x20 || c === 0x7f) out += '\\x' + hex(c, 2);
    else if (c < 0x7f) out += ch;
    else if (ch !== ' ' && NONPRINTABLE.test(ch)) out += c <= 0xff ? '\\x' + hex(c, 2) : c <= 0xffff ? '\\u' + hex(c, 4) : '\\U' + hex(c, 8);
    else out += ch;
  }
  return out + quote;
}

/** repr(v)。 */
export function repr(v: PyVal | undefined): string {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return floatRepr(v);
  if (typeof v === 'string') return strRepr(v);
  if (Array.isArray(v)) return `[${v.map(repr).join(', ')}]`;
  return `{${[...v].map(([k, x]) => `${strRepr(k)}: ${repr(x)}`).join(', ')}}`;
}

/** str(v)（也是 f-string 里 {v} 的样子）。 */
export function str(v: PyVal | undefined): string {
  return typeof v === 'string' ? v : repr(v);
}

/** ''.join(parts)：每一项都要是 str。 */
export function joinStr(sep: string, parts: PyVal[]): string {
  parts.forEach((p, i) => {
    if (typeof p !== 'string') throw new PyCrash('TypeError', `sequence item ${i}: expected str instance, ${typeName(p)} found`);
  });
  return parts.join(sep);
}

const FLOAT_RE = /^[+-]?(?:(?:inf|infinity|nan)|(?:(?:\d(?:_?\d)*)?\.\d(?:_?\d)*|\d(?:_?\d)*\.?)(?:[eE][+-]?\d(?:_?\d)*)?)$/i;

/** float(s)，s 是 str（不认非 ASCII 的数字）。 */
export function parseFloatStr(s: string): number {
  const t = strip(s);
  if (!FLOAT_RE.test(t)) throw new PyValueError('ValueError', `could not convert string to float: ${strRepr(s)}`);
  const body = t.replace(/_/g, '');
  const lower = body.toLowerCase();
  const neg = lower.startsWith('-');
  const word = lower.replace(/^[+-]/, '');
  if (word === 'nan') return NaN;
  if (word === 'inf' || word === 'infinity') return neg ? -Infinity : Infinity;
  return Number(body);
}

/** float(v)。 */
export function toFloat(v: PyVal | undefined): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return intToFloat(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return parseFloatStr(v);
  throw new PyCrash('TypeError', `float() argument must be a string or a number, not '${typeName(v)}'`);
}

/** int(s)，s 是 str。 */
export function parseIntStr(s: string): bigint {
  const t = strip(s);
  if (!/^[+-]?\d(?:_?\d)*$/.test(t)) throw new PyValueError('ValueError', `invalid literal for int() with base 10: ${strRepr(s)}`);
  return BigInt(t.replace(/_/g, ''));
}

// ---------- JSON ----------

const isWs = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const cpLen = (s: string) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

/** json.JSONDecodeError：位置按码位算。 */
export function jsonError(msg: string, doc: string, pos16: number): PyValueError {
  const before = doc.slice(0, pos16);
  const pos = cpLen(before);
  const lineno = before.split('\n').length;
  const last = before.lastIndexOf('\n');
  const colno = last < 0 ? pos + 1 : pos - cpLen(before.slice(0, last));
  const err = new PyValueError('json.decoder.JSONDecodeError', `${msg}: line ${lineno} column ${colno} (char ${pos})`);
  return err;
}

class StopIteration {
  idx: number;
  constructor(idx: number) {
    this.idx = idx;
  }
}

/** json.loads(s)：照 CPython 的 C 扫描器，报错的文字和位置一样；int 读成 bigint，float 读成 number。 */
export function jsonLoads(s: string): PyVal {
  if (s.startsWith('﻿')) throw jsonError('Unexpected UTF-8 BOM (decode using utf-8-sig)', s, 0);
  const len = s.length;
  const end = len - 1;
  const skip = (i: number) => {
    while (i <= end && isWs(s[i])) i++;
    return i;
  };

  function scanString(start: number): [string, number] {
    // start 是开头引号后面的位置
    const begin = start - 1;
    let out = '';
    let pos = start;
    for (;;) {
      let next = pos;
      let c = '';
      for (; next < len; next++) {
        c = s[next];
        if (c === '"' || c === '\\') break;
        if (c.charCodeAt(0) <= 0x1f) throw jsonError('Invalid control character at', s, next);
      }
      if (next >= len) throw jsonError('Unterminated string starting at', s, begin);
      out += s.slice(pos, next);
      next++;
      if (c === '"') return [out, next];
      if (next === len) throw jsonError('Unterminated string starting at', s, begin);
      const e = s[next];
      if (e !== 'u') {
        const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (!(e in map)) throw jsonError('Invalid \\escape', s, next - 1);
        out += map[e];
        pos = next + 1;
        continue;
      }
      next++;
      let stop = next + 4;
      if (stop >= len) throw jsonError('Invalid \\uXXXX escape', s, next - 1);
      const hex4 = (from: number, errAt: number) => {
        const h = s.slice(from, from + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(h)) throw jsonError('Invalid \\uXXXX escape', s, errAt);
        return parseInt(h, 16);
      };
      let code = hex4(next, stop - 5);
      if (code >= 0xd800 && code <= 0xdbff && stop + 6 < len && s[stop] === '\\' && s[stop + 1] === 'u') {
        const c2 = hex4(stop + 2, stop + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (c2 - 0xdc00);
          stop += 6;
        }
      }
      out += String.fromCodePoint(code);
      pos = stop;
    }
  }

  function matchNumber(start: number): [PyVal, number] {
    let idx = start;
    let isFloat = false;
    if (s[idx] === '-') {
      idx++;
      if (idx > end) throw new StopIteration(start);
    }
    const digit = (i: number) => i <= end && s[i] >= '0' && s[i] <= '9';
    if (s[idx] >= '1' && s[idx] <= '9') {
      idx++;
      while (digit(idx)) idx++;
    } else if (s[idx] === '0') idx++;
    else throw new StopIteration(start);
    if (idx < end && s[idx] === '.' && digit(idx + 1)) {
      isFloat = true;
      idx += 2;
      while (digit(idx)) idx++;
    }
    if (idx < end && (s[idx] === 'e' || s[idx] === 'E')) {
      const eStart = idx;
      idx++;
      if (idx < end && (s[idx] === '-' || s[idx] === '+')) idx++;
      while (digit(idx)) idx++;
      if (s[idx - 1] >= '0' && s[idx - 1] <= '9') isFloat = true;
      else idx = eStart;
    }
    const text = s.slice(start, idx);
    return [isFloat ? Number(text) : BigInt(text), idx];
  }

  function scanOnce(idx: number): [PyVal, number] {
    if (idx >= len) throw new StopIteration(idx);
    const c = s[idx];
    if (c === '"') return scanString(idx + 1);
    if (c === '{') return parseObject(idx + 1);
    if (c === '[') return parseArray(idx + 1);
    if (c === 'n' && idx + 3 < len && s.startsWith('ull', idx + 1)) return [null, idx + 4];
    if (c === 't' && idx + 3 < len && s.startsWith('rue', idx + 1)) return [true, idx + 4];
    if (c === 'f' && idx + 4 < len && s.startsWith('alse', idx + 1)) return [false, idx + 5];
    if (c === 'N' && idx + 2 < len && s.startsWith('aN', idx + 1)) return [NaN, idx + 3];
    if (c === 'I' && idx + 7 < len && s.startsWith('nfinity', idx + 1)) return [Infinity, idx + 8];
    if (c === '-' && idx + 8 < len && s.startsWith('Infinity', idx + 1)) return [-Infinity, idx + 9];
    return matchNumber(idx);
  }

  function parseObject(idx: number): [PyVal, number] {
    const obj: PyDict = new Map();
    idx = skip(idx);
    if (idx > end || s[idx] !== '}') {
      for (;;) {
        if (idx > end || s[idx] !== '"') throw jsonError('Expecting property name enclosed in double quotes', s, idx);
        const [key, next] = scanString(idx + 1);
        idx = skip(next);
        if (idx > end || s[idx] !== ':') throw jsonError("Expecting ':' delimiter", s, idx);
        idx = skip(idx + 1);
        const [val, after] = scanOnce(idx);
        obj.set(key, val);
        idx = skip(after);
        if (idx <= end && s[idx] === '}') break;
        if (idx > end || s[idx] !== ',') throw jsonError("Expecting ',' delimiter", s, idx);
        idx = skip(idx + 1);
      }
    }
    return [obj, idx + 1];
  }

  function parseArray(idx: number): [PyVal, number] {
    const arr: PyVal[] = [];
    idx = skip(idx);
    if (idx > end || s[idx] !== ']') {
      for (;;) {
        const [val, after] = scanOnce(idx);
        arr.push(val);
        idx = skip(after);
        if (idx <= end && s[idx] === ']') break;
        if (idx > end || s[idx] !== ',') throw jsonError("Expecting ',' delimiter", s, idx);
        idx = skip(idx + 1);
      }
    }
    return [arr, idx + 1];
  }

  try {
    const [val, after] = scanOnce(skip(0));
    const idx = skip(after);
    if (idx !== len) throw jsonError('Extra data', s, idx);
    return val;
  } catch (err) {
    if (err instanceof StopIteration) throw jsonError('Expecting value', s, err.idx);
    if (err instanceof RangeError) throw new PyCrash('RecursionError', 'maximum recursion depth exceeded while decoding a JSON array from a unicode string');
    throw err;
  }
}

const ESC: Record<string, string> = { '\\': '\\\\', '"': '\\"', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** json.dumps 的字符串；asciiOnly 是 ensure_ascii=True（非 ASCII 写成 \\uXXXX，码位超出 BMP 的写成代理对）。 */
function jsonStr(s: string, asciiOnly = false): string {
  const re = asciiOnly ? /[\x00-\x1f\\"\u007f-\uffff]/g : /[\x00-\x1f\\"]/g;
  return '"' + s.replace(re, (c) => ESC[c] ?? '\\u' + hex(c.charCodeAt(0), 4)) + '"';
}

export type Dumpable = PyVal | Dumpable[] | Map<string, Dumpable> | { [k: string]: Dumpable } | undefined;

/** json.dumps(v, ensure_ascii=False, indent=indent)；普通对象按插入顺序当 dict。 */
export function jsonDumps(v: Dumpable, indent: number | null = null, asciiOnly = false): string {
  const itemSep = indent === null ? ', ' : ',';
  const enc = (x: Dumpable, level: number): string => {
    if (x === null || x === undefined) return 'null';
    if (x === true) return 'true';
    if (x === false) return 'false';
    if (typeof x === 'string') return jsonStr(x, asciiOnly);
    if (typeof x === 'bigint') return x.toString();
    if (typeof x === 'number') {
      if (Number.isNaN(x)) return 'NaN';
      if (x === Infinity) return 'Infinity';
      if (x === -Infinity) return '-Infinity';
      return floatRepr(x);
    }
    const entries: [string | null, Dumpable][] = Array.isArray(x)
      ? x.map((e) => [null, e])
      : x instanceof Map
        ? [...x.entries()]
        : Object.entries(x);
    const [open, close] = Array.isArray(x) ? ['[', ']'] : ['{', '}'];
    if (!entries.length) return open + close;
    const inner = indent === null ? '' : '\n' + ' '.repeat(indent * (level + 1));
    const outer = indent === null ? '' : '\n' + ' '.repeat(indent * level);
    const body = entries.map(([k, e]) => (k === null ? '' : jsonStr(k, asciiOnly) + ': ') + enc(e, level + 1)).join(itemSep + inner);
    return open + inner + body + outer + close;
  };
  return enc(v, 0);
}

// ---------- 文件 ----------

const STRERROR: Record<string, string> = {
  ENOENT: 'No such file or directory',
  EACCES: 'Permission denied',
  EPERM: 'Operation not permitted',
  EISDIR: 'Is a directory',
  ENOTDIR: 'Not a directory',
  EEXIST: 'File exists',
  ELOOP: 'Too many levels of symbolic links',
  ENAMETOOLONG: 'File name too long',
  EMFILE: 'Too many open files',
  ENOSPC: 'No space left on device',
  EROFS: 'Read-only file system',
  EIO: 'Input/output error',
};
const OS_ERROR_TYPE: Record<string, string> = {
  ENOENT: 'FileNotFoundError',
  EACCES: 'PermissionError',
  EPERM: 'PermissionError',
  EISDIR: 'IsADirectoryError',
  ENOTDIR: 'NotADirectoryError',
  EEXIST: 'FileExistsError',
};

/** Node 的文件错误换成 Python 的 OSError（[Errno 2] No such file or directory: 'x'）。 */
export function osError(err: unknown, filename: string): PyCrash {
  const code = (err as NodeJS.ErrnoException)?.code ?? '';
  const errno = (osConstants.errno as Record<string, number>)[code];
  if (errno === undefined) return new PyOSError('OSError', err instanceof Error ? err.message : String(err));
  return new PyOSError(OS_ERROR_TYPE[code] ?? 'OSError', `[Errno ${errno}] ${STRERROR[code] ?? code}: ${strRepr(filename)}`);
}

/** 显示用的路径（str(Path(p))）在磁盘上的位置：相对路径接在 cwd 后面，不做 .. 的字面化简。 */
export function fsPath(cwd: string, p: string): string {
  return p.startsWith('/') ? p : `${cwd.replace(/\/+$/, '')}/${p}`;
}

/** 严格的 UTF-8 解码，出错时报和 Python 一样的 UnicodeDecodeError。 */
export function decodeUtf8(buf: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw utf8Error(buf);
  }
}

function utf8Error(b: Uint8Array): PyValueError {
  const cont = (x: number | undefined) => x !== undefined && (x & 0xc0) === 0x80;
  const n = b.length;
  let i = 0;
  const fail = (start: number, endPos: number, reason: string) => {
    const where = endPos === start + 1 ? `byte 0x${hex(b[start], 2)} in position ${start}` : `bytes in position ${start}-${endPos - 1}`;
    return new PyValueError('UnicodeDecodeError', `'utf-8' codec can't decode ${where}: ${reason}`);
  };
  while (i < n) {
    const c = b[i];
    if (c < 0x80) {
      i++;
      continue;
    }
    const left = n - i;
    if (c < 0xc2) return fail(i, i + 1, 'invalid start byte');
    if (c < 0xe0) {
      if (left < 2) return fail(i, n, 'unexpected end of data');
      if (!cont(b[i + 1])) return fail(i, i + 1, 'invalid continuation byte');
      i += 2;
      continue;
    }
    if (c < 0xf0) {
      const c2 = b[i + 1];
      const bad2 = !cont(c2) || (c === 0xe0 && c2 < 0xa0) || (c === 0xed && c2 >= 0xa0);
      if (left < 3) {
        if (left < 2) return fail(i, n, 'unexpected end of data');
        if (bad2) return fail(i, i + 1, 'invalid continuation byte');
        return fail(i, n, 'unexpected end of data');
      }
      if (bad2) return fail(i, i + 1, 'invalid continuation byte');
      if (!cont(b[i + 2])) return fail(i, i + 2, 'invalid continuation byte');
      i += 3;
      continue;
    }
    if (c < 0xf5) {
      const c2 = b[i + 1];
      const bad2 = !cont(c2) || (c === 0xf0 && c2 < 0x90) || (c === 0xf4 && c2 >= 0x90);
      if (left < 4) {
        if (left < 2) return fail(i, n, 'unexpected end of data');
        if (bad2) return fail(i, i + 1, 'invalid continuation byte');
        if (left < 3) return fail(i, n, 'unexpected end of data');
        if (!cont(b[i + 2])) return fail(i, i + 2, 'invalid continuation byte');
        return fail(i, n, 'unexpected end of data');
      }
      if (bad2) return fail(i, i + 1, 'invalid continuation byte');
      if (!cont(b[i + 2])) return fail(i, i + 2, 'invalid continuation byte');
      if (!cont(b[i + 3])) return fail(i, i + 3, 'invalid continuation byte');
      i += 4;
      continue;
    }
    return fail(i, i + 1, 'invalid start byte');
  }
  return new PyValueError('UnicodeDecodeError', "'utf-8' codec can't decode bytes");
}

/** 文本模式的换行（universal newlines）：\r\n 和 \r 都变成 \n。 */
export const universalNewlines = (s: string) => s.replace(/\r\n?/g, '\n');

/** Path(p).read_text(encoding='utf-8')。 */
export function readText(cwd: string, p: string): string {
  let buf: Buffer;
  try {
    buf = readFileSync(fsPath(cwd, p));
  } catch (err) {
    throw osError(err, p);
  }
  return universalNewlines(decodeUtf8(buf));
}

/** Path(p).write_text(text, encoding='utf-8')：先建（截断）文件再编码，有落单的代理字符时文件留空、报错。 */
export function writeText(cwd: string, p: string, text: string): void {
  const target = fsPath(cwd, p);
  let fd: number;
  try {
    fd = openSync(target, 'w');
  } catch (err) {
    throw osError(err, p);
  }
  try {
    const bad = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.exec(text);
    if (bad) {
      const at = cpLen(text.slice(0, bad.index));
      let endAt = at + 1;
      for (const ch of text.slice(bad.index + 1)) {
        if (/^[\ud800-\udfff]$/.test(ch)) endAt++;
        else break;
      }
      const what = endAt === at + 1 ? `character '\\u${hex(text.charCodeAt(bad.index), 4)}' in position ${at}` : `characters in position ${at}-${endAt - 1}`;
      throw new PyCrash('UnicodeEncodeError', `'utf-8' codec can't encode ${what}: surrogates not allowed`);
    }
    writeSync(fd, Buffer.from(text, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

/** Path(p).is_file()：不存在、不是目录项之类的情况返回 False，权限之类的错误照样抛。 */
export function isFile(cwd: string, p: string): boolean {
  try {
    return statSync(fsPath(cwd, p)).isFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EBADF') return false;
    throw osError(err, p);
  }
}

/** shutil.copyfile(src, dst)。 */
export function copyFile(cwd: string, src: string, dst: string): void {
  let data: Buffer;
  try {
    data = readFileSync(fsPath(cwd, src));
  } catch (err) {
    throw osError(err, src);
  }
  try {
    writeFileSync(fsPath(cwd, dst), data);
  } catch (err) {
    throw osError(err, dst);
  }
}

// ---------- 路径 ----------

/** str(PurePosixPath(p))：去掉空段和 “.”，保留 “..”；恰好两个斜杠开头的保留两个。 */
export function pathStr(p: string): string {
  let root = '';
  if (p.startsWith('/')) root = p.startsWith('//') && !p.startsWith('///') ? '//' : '/';
  const parts = p.split('/').filter((x) => x && x !== '.');
  return root + parts.join('/') || '.';
}

/** Path(a) / b。 */
export function pathJoin(a: string, b: string): string {
  if (b.startsWith('/')) return pathStr(b);
  const base = pathStr(a);
  if (base === '.') return pathStr(b);
  return pathStr(base.endsWith('/') ? base + b : `${base}/${b}`);
}

/** Path(p).name。 */
export function pathName(p: string): string {
  const s = pathStr(p);
  if (s === '/' || s === '//' || s === '.') return '';
  return s.slice(s.lastIndexOf('/') + 1);
}

/** Path(p).parent。 */
export function pathParent(p: string): string {
  const s = pathStr(p);
  if (s === '/' || s === '//' || s === '.') return s;
  const i = s.lastIndexOf('/');
  if (i < 0) return '.';
  const head = s.slice(0, i);
  return head === '' ? '/' : head === '/' ? '//' : head;
}

/** os.path.normpath（只用于绝对路径）。 */
function normpath(p: string): string {
  const initial = p.startsWith('/') ? (p.startsWith('//') && !p.startsWith('///') ? 2 : 1) : 0;
  const out: string[] = [];
  for (const c of p.split('/')) {
    if (!c || c === '.') continue;
    if (c !== '..' || (!initial && !out.length) || (out.length && out[out.length - 1] === '..')) out.push(c);
    else if (out.length) out.pop();
  }
  const s = '/'.repeat(initial) + out.join('/');
  return s || '.';
}

/** Path(p).resolve()（非严格）：逐段解开符号链接，不存在的段原样接上。 */
export function resolvePath(cwd: string, p: string): string {
  const seen = new Map<string, string | null>();
  const resolve = (path: string, rest: string): string => {
    if (rest.startsWith('/')) path = '';
    for (const name of rest.split('/')) {
      if (!name || name === '.') continue;
      if (name === '..') {
        path = path.slice(0, Math.max(0, path.lastIndexOf('/')));
        continue;
      }
      const newpath = path.endsWith('/') ? path + name : `${path}/${name}`;
      if (seen.has(newpath)) {
        const cached = seen.get(newpath);
        if (cached !== null && cached !== undefined) {
          path = cached;
          continue;
        }
        throw new PyCrash('RuntimeError', `Symlink loop from ${strRepr(newpath)}`);
      }
      let target: string;
      try {
        target = readlinkSync(newpath);
      } catch {
        path = newpath;
        continue;
      }
      seen.set(newpath, null);
      path = resolve(path, target);
      seen.set(newpath, path);
    }
    return path;
  };
  const s = pathStr(p);
  const base = s.startsWith('/') ? '' : realpathSync(cwd);
  return normpath(resolve(base, s) || '/');
}

/** os.path.relpath(path, start)，两个都已是绝对路径。 */
export function relpath(path: string, start: string): string {
  const a = start.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rel = [...Array(a.length - i).fill('..'), ...b.slice(i)];
  return rel.length ? rel.join('/') : '.';
}

/** shutil.which(name)：按 env 里的 PATH 找可执行文件，返回找到的路径（目录项怎么写就怎么接）。 */
export function which(name: string, env: NodeJS.ProcessEnv, cwd: string): string | null {
  const path = env.PATH ?? (process.platform === 'darwin' ? '/usr/bin:/bin:/usr/sbin:/sbin' : '/bin:/usr/bin');
  if (!path) return null;
  const seen = new Set<string>();
  for (const dir of path.split(':')) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const full = dir ? (dir.endsWith('/') ? dir + name : `${dir}/${name}`) : name;
    try {
      const st = statSync(fsPath(cwd, full));
      if (st.isDirectory()) continue;
      accessSync(fsPath(cwd, full), constants.X_OK);
      return full;
    } catch {
      continue;
    }
  }
  return null;
}

/** datetime.now(+08:00).isoformat(timespec='seconds')。 */
export function isoSeconds8(d: Date): string {
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(t.getUTCFullYear()).padStart(4, '0')}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}T${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}+08:00`;
}
