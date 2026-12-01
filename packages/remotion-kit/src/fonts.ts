/// <reference path="./assets.d.ts" />
// 字体库接入：给图层、片型和专家工程的元件用。
//   fontFamilyOf(id)   CSS font-family（字体库的字体在前，后面是退回的系统字体）；id 是字体库编号或 mono
//   useKitFonts(ids)   在组件里调用：把这几款字体从字体文件加载进来（FontFace），没加载完就 delayRender，不出帧
// 字体文件的地址按顺序找：
//   1. 环境变量 VC_KIT_FONTS（{文件名: 地址} 的 JSON）：vc-render 自己的 bundle 不打字体文件，渲染时由本地服务提供；
//   2. webpack 把 fonts/files/ 下现有的字体文件打进包（Remotion 的 webpack 配置自带 woff2、ttf、otf 的资源规则）：
//      任何把底座源码打进去的 Remotion 工程（Studio、专家工程）都这样拿到地址。
// 文件缺失（没跑 npm run fonts）时不加载，按 fontFamilyOf 里的系统字体显示，不报错；加载失败在浏览器控制台报一条 error。
import {useEffect, useState} from 'react';
import {continueRender, delayRender} from 'remotion';
import {FONT_CATALOG, FONT_IDS, isFontId, type FontId} from './font-catalog.ts';

export {FONT_CATALOG, FONT_IDS, LABEL_FONT_IDS, fontFamilyOf, isFontId, type FontId, type FontInfo, type LabelFontId} from './font-catalog.ts';

const FONT_FILE = /\.(woff2|woff|ttf|otf)$/;

let urls: Record<string, string> | null = null;

const fromEnv = (): Record<string, string> | null => {
  const raw = (globalThis as {process?: {env?: Record<string, string | undefined>}}).process?.env?.VC_KIT_FONTS;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : null;
  } catch {
    return null;
  }
};

const fromWebpack = (): Record<string, string> => {
  const found: Record<string, string> = {};
  try {
    // webpack 在打包时把这一句换成 fonts/files/ 的目录模块；Node 里没有这个函数，直接走 catch
    const context = import.meta.webpackContext('../fonts/files', {recursive: false, regExp: /\.(woff2|woff|ttf|otf)$/});
    for (const key of context.keys()) {
      const mod = context(key);
      const url = typeof mod === 'string' ? mod : mod?.default;
      if (typeof url === 'string') found[key.replace(/^\.\//, '')] = url;
    }
  } catch {
    // 不在 webpack 里（Node 测试）
  }
  return found;
};

/** 字体文件名 → 地址（只有现有的文件） */
export const kitFontUrls = (): Record<string, string> => {
  urls ??= fromEnv() ?? fromWebpack();
  return urls;
};

/** 这款字体的文件在不在（不在就用系统字体） */
export const isKitFontAvailable = (id: string): boolean => isFontId(id) && Boolean(kitFontUrls()[FONT_CATALOG[id].file]);

const loading = new Map<FontId, Promise<boolean>>();
const loaded = new Set<FontId>();
// 已经 continueRender 过的 handle（effect 跑两遍也只放一次）
const released = new Set<number>();

/** 加载一款字体（同一页面只加载一次）；文件缺失或加载失败返回 false，按系统字体显示 */
export const loadKitFont = (id: FontId): Promise<boolean> => {
  let promise = loading.get(id);
  if (promise) return promise;
  const info = FONT_CATALOG[id];
  const url = kitFontUrls()[info.file];
  if (!url || typeof FontFace === 'undefined' || typeof document === 'undefined' || !FONT_FILE.test(info.file)) {
    promise = Promise.resolve(false);
  } else {
    const face = new FontFace(info.family, `url("${url}")`, {weight: info.weight, style: 'normal', display: 'block'});
    promise = face.load().then(
      (ready) => {
        document.fonts.add(ready);
        loaded.add(id);
        return true;
      },
      (error: unknown) => {
        console.error(`字体 ${info.name}（${info.file}）加载失败，退回系统字体：${(error as Error)?.message ?? String(error)}`);
        return false;
      },
    );
  }
  loading.set(id, promise);
  return promise;
};

/** 规整成字体库编号（去掉 mono、undefined、重复的），按字体库顺序 */
export const kitFontIds = (ids: readonly (string | null | undefined)[]): FontId[] => FONT_IDS.filter((id) => ids.includes(id));

/**
 * 在组件里调用：加载这几款字体，没加载完不出帧。ids 写字体库编号（mono、undefined 会被忽略），只写实际用到的。
 * 例：useKitFonts([theme.fonts.title, theme.fonts.body])
 */
export const useKitFonts = (ids: readonly (string | null | undefined)[]): void => {
  const key = kitFontIds(ids).join(',');
  const [handle] = useState(() => {
    const pending = kitFontIds(ids).filter((id) => !loaded.has(id) && isKitFontAvailable(id));
    return pending.length ? delayRender(`加载字体 ${pending.map((id) => FONT_CATALOG[id].name).join('、')}`) : null;
  });
  useEffect(() => {
    const release = () => {
      if (handle === null || released.has(handle)) return;
      released.add(handle);
      continueRender(handle);
    };
    const wanted = key ? (key.split(',') as FontId[]) : [];
    Promise.all(wanted.map(loadKitFont)).then(release, release);
  }, [key, handle]);
};
