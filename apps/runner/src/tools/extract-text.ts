// vc extract-text：把客户上传的 Word（.docx）、PPT（.pptx）里的文字抽出来，找主题时读。
// 改写自模板里的 .agents/skills/video-topic/scripts/extract_text.py，参数、输出和它一样，最后多一行 JSON。
//
//   vc extract-text 文件.docx|文件.pptx [...] [--out 文字.md]
//
// docx 按段落输出；pptx 按页输出（“## 第 N 页”），页里的演讲者备注另起一行“备注：”。表格里的字照段落顺序出。
// PDF 和图片直接用读文件的工具看；旧格式 .doc、.ppt 读不了，请客户另存为 docx、pptx 或 PDF。
// 只抽文字：图片、图表里的字抽不到，要看就让客户截图或转 PDF。
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeUtf8, emitJson, guard, parseToolArgs, pyLen, pyName, pyRepr, pyStrip, pySuffix, ToolError, usageError, type Io } from './cli.ts';
import { ZipError, ZipMissing, ZipReader } from './zip.ts';

export const USAGE = 'vc extract-text 文件.docx|文件.pptx [...] [--out 文字.md]';

const PARAGRAPH: Record<string, [string, string]> = { docx: ['w:p', 'w:t'], pptx: ['a:p', 'a:t'] };

// ---------- html.unescape（Python） ----------

/** Python html.unescape 的引用写法。 */
const CHARREF = /&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/gu;

/** Python 的 html._invalid_charrefs：0、\r 和 0x80-0x9F 按 Windows-1252 换。 */
const INVALID_CHARREFS: Record<number, string> = {
  0x00: '\ufffd', 0x0d: '\r', 0x80: '€', 0x81: '\x81', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…',
  0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8d: '\x8d',
  0x8e: 'Ž', 0x8f: '\x8f', 0x90: '\x90', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•',
  0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9d: '\x9d',
  0x9e: 'ž', 0x9f: 'Ÿ',
};

/** Python 的 html._invalid_codepoints：这些码点的数字引用换成空。 */
function invalidCodepoint(n: number): boolean {
  return (n >= 0x1 && n <= 0x8) || n === 0xb || (n >= 0xe && n <= 0x1f) || (n >= 0x7f && n <= 0x9f) || (n >= 0xfdd0 && n <= 0xfdef) || (n & 0xfffe) === 0xfffe;
}

/**
 * 命名引用：只放 XML 自己的五个（连同 HTML5 里它们不带分号、大写的写法）。合法的 docx、pptx 文字里只会出现这些和数字引用；
 * Python 用的是整张 HTML5 表（&nbsp; &copy; 之类），只有 XML 本身不合法时两边才会不同。
 */
const NAMED: Record<string, string> = {
  amp: '&', 'amp;': '&', AMP: '&', 'AMP;': '&',
  lt: '<', 'lt;': '<', LT: '<', 'LT;': '<', 'Lt;': '≪',
  gt: '>', 'gt;': '>', GT: '>', 'GT;': '>', 'Gt;': '≫',
  quot: '"', 'quot;': '"', QUOT: '"', 'QUOT;': '"',
  'apos;': "'",
};

function replaceCharref(s: string): string {
  if (s[0] === '#') {
    const hex = s[1] === 'x' || s[1] === 'X';
    const digits = s.slice(hex ? 2 : 1).replace(/;+$/, '');
    const big = BigInt(hex ? `0x${digits}` : digits);
    if (big <= 0x9fn && INVALID_CHARREFS[Number(big)] !== undefined) return INVALID_CHARREFS[Number(big)];
    if ((big >= 0xd800n && big <= 0xdfffn) || big > 0x10ffffn) return '\ufffd';
    const num = Number(big);
    if (invalidCodepoint(num)) return '';
    return String.fromCodePoint(num);
  }
  if (NAMED[s] !== undefined) return NAMED[s];
  const chars = [...s];
  for (let x = chars.length - 1; x > 1; x--) {
    const head = chars.slice(0, x).join('');
    if (NAMED[head] !== undefined) return NAMED[head] + chars.slice(x).join('');
  }
  return '&' + s;
}

/** Python 的 html.unescape。 */
export function htmlUnescape(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(CHARREF, (_m, s: string) => replaceCharref(s));
}

// ---------- 抽文字 ----------

export function paragraphs(xml: string, para: string, text: string): string[] {
  const block = new RegExp(`<${para}[ >][\\s\\S]*?</${para}>|<${para}/>`, 'g');
  const run = new RegExp(`<${text}(?: [^>]*)?>([\\s\\S]*?)</${text}>`, 'g');
  const out: string[] = [];
  for (const m of xml.matchAll(block)) {
    const line = [...m[0].matchAll(run)].map((t) => htmlUnescape(t[1])).join('');
    const stripped = pyStrip(line);
    if (stripped) out.push(stripped);
  }
  return out;
}

/** Python 的 str.isdigit()：Unicode 十进制数字，加上标、下标、带圈数字这类（Numeric_Type=Digit）。 */
const DIGIT = /^[\p{Nd}²³¹፩-፱᧚⁰⁴-⁹₀-₉①-⑨⑴-⑼⒈-⒐⓪⓵-⓽⓿❶-❾➀-➈➊-➒\u{10a40}-\u{10a43}\u{10e60}-\u{10e68}\u{11052}-\u{1105a}\u{1f100}-\u{1f10a}]+$/u;

const ND = /\p{Nd}/u;

/** Python 的 int() 读 Unicode 十进制数字串：每个数字在它那一组 0-9 里的位置。 */
function pyInt(digits: string): bigint {
  let n = 0n;
  for (const ch of digits) {
    let cp = ch.codePointAt(0)!;
    let start = cp;
    while (ND.test(String.fromCodePoint(start - 1))) start--;
    cp = (cp - start) % 10;
    n = n * 10n + BigInt(cp);
  }
  return n;
}

const SLIDE = /^ppt\/slides\/slide\p{Nd}+\.xml$/u;
const NUMBER = /(\p{Nd}+)\.xml$/u;

function slideNumber(name: string): bigint {
  return pyInt(NUMBER.exec(name)![1]);
}

function docxText(z: ZipReader): string {
  return paragraphs(decodeUtf8(z.read('word/document.xml')), ...PARAGRAPH.docx).join('\n');
}

function pptxText(z: ZipReader): string {
  const names = z.names();
  const slides = names.filter((n) => SLIDE.test(n)).sort((a, b) => {
    const x = slideNumber(a);
    const y = slideNumber(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const parts: string[] = [];
  for (const name of slides) {
    const n = slideNumber(name);
    parts.push(`## 第 ${n} 页`);
    parts.push(...paragraphs(decodeUtf8(z.read(name)), ...PARAGRAPH.pptx));
    const notes = `ppt/notesSlides/notesSlide${n}.xml`;
    if (names.includes(notes)) {
      // 备注页里也有幻灯片编号这类占位文字，只取正文里的
      const body = paragraphs(decodeUtf8(z.read(notes)), ...PARAGRAPH.pptx).filter((p) => !DIGIT.test(p));
      if (body.length) parts.push('备注：' + body.join(' '));
    }
    parts.push('');
  }
  return pyStrip(parts.join('\n'));
}

/** 抽一个文件的文字；file 是命令行给的路径（相对 cwd）。 */
export function extract(file: string, cwd: string): string {
  const name = pyName(file);
  const kind = pySuffix(file).toLowerCase().replace(/^\.+/, '');
  if (!PARAGRAPH[kind]) throw new ToolError(`${name}：只认 .docx 和 .pptx；PDF、图片直接读，.doc、.ppt 请客户另存为新格式`);
  let data: Buffer;
  try {
    data = readFileSync(resolve(cwd, file));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new ToolError(code === 'ENOENT' ? `找不到文件：${file}` : `${name} 读不了（${code ?? String(err)}）`);
  }
  try {
    const z = new ZipReader(data);
    return kind === 'docx' ? docxText(z) : pptxText(z);
  } catch (err) {
    if (err instanceof ZipError || err instanceof ZipMissing) {
      const why = err instanceof ZipMissing ? pyRepr(err.message) : err.message;
      throw new ToolError(`${name} 打不开（${why}）；可能是旧格式改了扩展名，请客户另存为 docx、pptx 或 PDF`);
    }
    throw err;
  }
}

export function run(args: string[], io: Io): Promise<number> {
  return guard(io, () => {
    const a = parseToolArgs(args, { strings: ['out'] });
    if (!a.pos.length) throw usageError(`用法：${USAGE}`);
    const text = a.pos.map((f) => `# ${pyName(f)}\n\n${extract(f, io.cwd)}`).join('\n\n') + '\n';
    const chars = pyLen(text);
    const out = a.opts.out;
    if (out !== undefined) {
      writeFileSync(resolve(io.cwd, out), text, 'utf8');
      io.out(`${out}：${chars} 字\n`);
    } else {
      io.out(text);
    }
    emitJson(io, { files: a.pos, chars, out: out ?? null });
    return 0;
  });
}
