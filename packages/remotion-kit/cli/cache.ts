// 缓存目录：bundle 和 Chrome Headless Shell 都放这里，跨次渲染复用。
// 查找顺序：VC_RENDER_CACHE_READONLY（只读，事先用 --prepare 备好的）> VC_RENDER_CACHE >
// <包目录>/.cache > ~/.cache/vc-render。只读目录只查不写；要新建时放进第一个可写的目录（不含只读目录）。
// 设了 VC_RENDER_CACHE_READONLY 说明包装在只读的安装里（.app），这时也不往 <包目录>/.cache 写。
// 已经做好的缓存放在别的只读目录里也能用（镜像构建时 root 跑 --prepare，运行时非 root 用户只读）。
import {access, constants, mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 只读缓存目录（VC_RENDER_CACHE_READONLY），没设返回 null */
export const readonlyCacheDir = (): string | null => {
  const dir = process.env.VC_RENDER_CACHE_READONLY?.trim();
  return dir ? path.resolve(dir) : null;
};

/** 可以往里写的候选目录（按顺序） */
export const writableCandidates = (): string[] => {
  const readonly = readonlyCacheDir();
  return [
    process.env.VC_RENDER_CACHE?.trim(),
    readonly ? undefined : path.join(PKG_ROOT, '.cache'),
    path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'vc-render'),
  ]
    .filter((dir): dir is string => Boolean(dir))
    .map((dir) => path.resolve(dir))
    .filter((dir) => dir !== readonly);
};

/** 找缓存时依次看的目录：只读目录在最前 */
export const cacheCandidates = (): string[] => {
  const readonly = readonlyCacheDir();
  return [...new Set([...(readonly ? [readonly] : []), ...writableCandidates()])];
};

const writable = async (dir: string) => {
  try {
    await mkdir(dir, {recursive: true});
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

// 在各候选目录（给了 only 就只在它里面）找已经做好的缓存，找到返回完整路径
export const findCached = async (
  relPath: string,
  ready: (full: string) => Promise<boolean>,
  only?: string,
): Promise<string | null> => {
  for (const dir of only ? [only] : cacheCandidates()) {
    const full = path.join(dir, relPath);
    if (await ready(full)) return full;
  }
  return null;
};

export const writableCacheDir = async (): Promise<string> => {
  const candidates = writableCandidates();
  for (const dir of candidates) {
    if (await writable(dir)) return dir;
  }
  throw new Error(`没有可写的缓存目录（试过 ${candidates.join('、')}），用 VC_RENDER_CACHE 指定一个`);
};
