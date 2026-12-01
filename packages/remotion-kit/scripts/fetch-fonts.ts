// 字体库下载：按 fonts/fonts.json 把每款字体下到 fonts/files/，sha256 和大小都对得上才放进去；已经有且对得上的跳过。
// source 写法：“<npm 包 tgz 地址>#<包里的路径>”（走 npmmirror，下 tgz 再取出那一个文件），或直接的文件地址。
// GitHub 没有国内镜像，github.com／githubusercontent.com 的地址设了 VC_GITHUB_PROXY 就经它用 curl 下（没设直连）；
// 别的地址直连，不走 shell 里的代理变量。
//
//   npm run fonts                          下载缺的
//   npm run fonts -- --check               只核对不下载：缺了或对不上退出码 1
//   npm run fonts -- --only kuaile,huangyou
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {gunzipSync} from 'node:zlib';

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const FONTS_DIR = path.join(PKG_ROOT, 'fonts');
export const FILES_DIR = path.join(FONTS_DIR, 'files');

export type FontEntry = {
  id: string;
  name: string;
  family: string;
  file: string;
  license: string;
  source: string;
  sha256: string;
  bytes: number;
  use: string;
};

export const readFontsJson = async (): Promise<FontEntry[]> =>
  JSON.parse(await readFile(path.join(FONTS_DIR, 'fonts.json'), 'utf8')) as FontEntry[];

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const log = (message: string) => process.stderr.write(`fonts：${message}\n`);

const needsProxy = (url: string) => Boolean(process.env.VC_GITHUB_PROXY) && /(^|\.)(github\.com|githubusercontent\.com)$/i.test(new URL(url).hostname);

const download = async (url: string): Promise<Buffer> => {
  if (needsProxy(url)) {
    const proxy = process.env.VC_GITHUB_PROXY!;
    const {stdout} = await promisify(execFile)('curl', ['-fsSL', '--max-time', '600', '-x', proxy, url], {
      encoding: 'buffer',
      maxBuffer: 512 * 1024 * 1024,
    });
    return stdout;
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

// 从 tar 包里取出一个文件（ustar：512 字节的头，名字 0–100、长度 124–136（八进制）、前缀 345–500）
export const extractFromTar = (tar: Buffer, wanted: string): Buffer | null => {
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, end: number) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
    const prefix = field(345, 500);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const size = parseInt(field(124, 136).trim() || '0', 8);
    const body = offset + 512;
    if (name === wanted) return tar.subarray(body, body + size);
    offset = body + Math.ceil(size / 512) * 512;
  }
  return null;
};

const fetchOne = async (font: FontEntry): Promise<Buffer> => {
  const [url, inner] = font.source.split('#') as [string, string | undefined];
  const data = await download(url);
  if (!inner) return data;
  const file = extractFromTar(gunzipSync(data), inner);
  if (!file) throw new Error(`包里没有 ${inner}`);
  return file;
};

export const checkFile = async (font: FontEntry): Promise<'ok' | 'missing' | 'mismatch'> => {
  const data = await readFile(path.join(FILES_DIR, font.file)).catch(() => null);
  if (!data) return 'missing';
  return data.length === font.bytes && sha256(data) === font.sha256 ? 'ok' : 'mismatch';
};

const main = async () => {
  const {values} = parseArgs({options: {check: {type: 'boolean'}, only: {type: 'string'}}});
  const only = values.only?.split(',').map((s) => s.trim()).filter(Boolean);
  const fonts = (await readFontsJson()).filter((font) => !only || only.includes(font.id));
  if (only) {
    const unknown = only.filter((id) => !fonts.some((font) => font.id === id));
    if (unknown.length) throw new Error(`没有这几款字体：${unknown.join('、')}`);
  }
  await mkdir(FILES_DIR, {recursive: true});
  let failed = 0;
  for (const font of fonts) {
    const state = await checkFile(font);
    if (state === 'ok') {
      log(`${font.id}（${font.name}）已就绪`);
      continue;
    }
    if (values.check) {
      log(`${font.id}（${font.name}）${state === 'missing' ? '缺文件' : '文件对不上 sha256'}：${font.file}`);
      failed += 1;
      continue;
    }
    log(`下载 ${font.id}（${font.name}，${(font.bytes / 1048576).toFixed(1)} MB）…`);
    try {
      const data = await fetchOne(font);
      if (data.length !== font.bytes || sha256(data) !== font.sha256) {
        throw new Error(`下下来的文件对不上（${data.length} 字节，sha256 ${sha256(data)}）`);
      }
      const target = path.join(FILES_DIR, font.file);
      const tmp = `${target}.tmp-${process.pid}`;
      await writeFile(tmp, data);
      await rename(tmp, target);
    } catch (error) {
      log(`${font.id} 下载失败：${(error as Error).message}（来源 ${font.source}）`);
      failed += 1;
    }
  }
  const total = fonts.reduce((sum, font) => sum + font.bytes, 0);
  if (failed) {
    log(`${failed} 款没就绪`);
    process.exitCode = 1;
  } else {
    log(`${fonts.length} 款都就绪了，共 ${(total / 1048576).toFixed(1)} MB，在 ${FILES_DIR}`);
  }
};

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    log(`失败：${(error as Error).message}`);
    process.exitCode = 1;
  });
}
