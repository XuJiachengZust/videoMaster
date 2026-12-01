// 字体库在 Node 这边：哪些字体文件在（--list-fonts、渲染前提示），渲染时起一个本地服务把字体文件给浏览器。
// vc-render 自己的 bundle 不打字体文件（见 bundle.ts），字体地址通过环境变量 VC_KIT_FONTS（{文件名: 地址}）交给 src/fonts.ts。
// 别的工具（专家工程出片）想复用同一套，也可以用 startFontServer() 的 env 当 renderMedia/renderStill/selectComposition 的 envVariables。
import {readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {FONT_CATALOG, isFontId} from '../src/font-catalog.ts';
import {joinAssetUrl} from '../src/lib/assets.ts';
import {PKG_ROOT} from './cache.ts';
import {startAssetServer} from './server.ts';

export const FONTS_DIR = path.join(PKG_ROOT, 'fonts');
export const FONT_FILES_DIR = path.join(FONTS_DIR, 'files');

export type FontRecord = {id: string; name: string; family: string; file: string; license: string; source: string; sha256: string; bytes: number; use: string};
export type FontStatus = {id: string; name: string; use: string; license: string; available: boolean};

export const readFontRecords = async (): Promise<FontRecord[]> =>
  JSON.parse(await readFile(path.join(FONTS_DIR, 'fonts.json'), 'utf8')) as FontRecord[];

// 文件在、大小对得上就算有（sha256 由 npm run fonts 下载时核对过）
const present = async (record: FontRecord) => {
  const info = await stat(path.join(FONT_FILES_DIR, record.file)).catch(() => null);
  return Boolean(info?.isFile() && info.size === record.bytes);
};

/** --list-fonts：[{id, name, use, license, available}] */
export const listFonts = async (): Promise<FontStatus[]> =>
  Promise.all((await readFontRecords()).map(async (r) => ({id: r.id, name: r.name, use: r.use, license: r.license, available: await present(r)})));

/** 这几款字体里文件缺失的（mono 和认不出的编号不算） */
export const missingFonts = async (ids: readonly string[]): Promise<FontRecord[]> => {
  const records = await readFontRecords();
  const wanted = records.filter((r) => isFontId(r.id) && ids.includes(r.id));
  const flags = await Promise.all(wanted.map(present));
  return wanted.filter((_, i) => !flags[i]);
};

/** 渲染前提示：用到的字体文件缺了，这次按系统字体出，不报错 */
export const warnMissingFonts = async (ids: readonly string[], log: (message: string) => void) => {
  const missing = await missingFonts(ids);
  if (missing.length) {
    log(
      `注意：字体文件缺失（${missing.map((r) => `${r.id} ${r.name}`).join('、')}），这次用系统字体代替；在 ${PKG_ROOT} 跑 npm run fonts 下载`,
    );
  }
};

export type FontServer = {env: Record<string, string>; close: () => Promise<void>};

/** 起字体文件的本地服务；env 里的 VC_KIT_FONTS 只列现有的文件 */
export const startFontServer = async (): Promise<FontServer> => {
  const server = await startAssetServer(FONT_FILES_DIR);
  const records = await readFontRecords();
  const urls: Record<string, string> = {};
  for (const record of records) {
    if (isFontId(record.id) && record.file === FONT_CATALOG[record.id].file && (await present(record))) {
      urls[record.file] = joinAssetUrl(server.url, record.file);
    }
  }
  return {env: {VC_KIT_FONTS: JSON.stringify(urls)}, close: server.close};
};
