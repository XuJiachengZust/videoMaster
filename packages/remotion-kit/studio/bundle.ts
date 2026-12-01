// 打专家工程的 bundle（still、render、check 用），按工程和底座的源码指纹缓存在 vc-render 的缓存目录里：
// <缓存>/studio-bundle/<工程指纹>/<源码指纹>/。webpack 自己的增量缓存放在 <缓存>/studio-webpack/。素材不进 bundle（渲染时本地素材服务给）。
import {bundle} from '@remotion/bundler';
import {createHash} from 'node:crypto';
import {readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {writableCacheDir} from '../cli/cache.ts';
import {KIT_ROOT, StudioError, ensureDir, exists, writeJson, type Paths} from './project.ts';
import {kitWebpackOverride} from './webpack.ts';

const MARKER = '.vc-bundle-complete';

export const listFiles = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => []);
  const files = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? listFiles(full) : Promise.resolve([full]);
      }),
  );
  return files.flat().sort();
};

const hashFiles = async (hash: ReturnType<typeof createHash>, root: string, files: string[]) => {
  for (const file of files) {
    hash.update(path.relative(root, file));
    hash.update('\0');
    hash.update(await readFile(file).catch(() => Buffer.from('')));
    hash.update('\0');
  }
};

// 工程 src/、theme.json、public/（老工程）的文件，加上底座的 src/、elements/、studio/bridge.ts 和锁文件
export const projectHash = async (p: Paths): Promise<string> => {
  const hash = createHash('sha256');
  const projectFiles = [
    ...(await listFiles(p.src)),
    p.theme,
    path.join(p.project, 'tsconfig.json'),
    ...(await listFiles(path.join(p.project, 'public'))),
  ];
  await hashFiles(hash, p.project, projectFiles);
  const kitFiles = [
    ...(await listFiles(path.join(KIT_ROOT, 'src'))),
    ...(await listFiles(path.join(KIT_ROOT, 'elements'))),
    ...(await listFiles(path.join(KIT_ROOT, 'fonts'))).filter((f) => !f.includes(`${path.sep}files${path.sep}`)),
    path.join(KIT_ROOT, 'studio', 'bridge.ts'),
    path.join(KIT_ROOT, 'package-lock.json'),
  ];
  await hashFiles(hash, KIT_ROOT, kitFiles);
  // 字体文件很大，只看有哪些、多大（跑过 npm run fonts 之后要重新打包）
  for (const file of await listFiles(path.join(KIT_ROOT, 'fonts', 'files'))) {
    hash.update(`${path.basename(file)}:${(await stat(file).catch(() => null))?.size ?? 0}\0`);
  }
  return hash.digest('hex').slice(0, 16);
};

const projectKey = (p: Paths) => createHash('sha256').update(p.project).digest('hex').slice(0, 12);

// webpack 的增量缓存按 process.cwd() 找 package.json 定位置：打包期间切到缓存目录，免得写进工程或底座
const inCacheDir = async <T,>(dir: string, run: () => Promise<T>): Promise<T> => {
  await ensureDir(dir);
  if (!(await exists(path.join(dir, 'package.json')))) await writeJson(path.join(dir, 'package.json'), {name: 'vc-studio-webpack-cache', private: true});
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    return await run();
  } finally {
    process.chdir(cwd);
  }
};

export type BundleError = {file: string | null; line: number | null; message: string};

// webpack 的报错拆成“文件:行 问题”
export const parseBundleErrors = (message: string, projectDir: string): BundleError[] => {
  const out: BundleError[] = [];
  const blocks = message.split(/\n(?=ERROR|Module (?:not found|build failed)|\S+\.(?:tsx?|jsx?)\b)/);
  for (const block of blocks) {
    const text = block.trim();
    if (!text) continue;
    // “Module not found”这类：报错的是谁 import 的（webpack 写在“ @ ./src/x.ts 3:0-58”里）
    const importer = / @ (\.{0,2}\/[^\s]+\.(?:tsx|ts|jsx|js)) (\d+):/.exec(text);
    const fileMatch = importer ?? /((?:\.{0,2}\/)?[^\s'"()]+\.(?:json|tsx|ts|jsx|js))\b(?::|\s*\()?(\d+)?/.exec(text);
    let file: string | null = null;
    let line: number | null = null;
    if (fileMatch) {
      const abs = path.resolve(projectDir, fileMatch[1]!);
      file = path.relative(projectDir, abs);
      line = fileMatch[2] ? Number(fileMatch[2]) : null;
      const loc = /(?:\((\d+),\d+\)|:(\d+):\d+)/.exec(text);
      if (!line && loc) line = Number(loc[1] ?? loc[2]);
    }
    out.push({file, line, message: text.split('\n').filter(Boolean).slice(0, 4).join(' ').replace(/\s+/g, ' ').slice(0, 400)});
  }
  return out.length ? out : [{file: null, line: null, message}];
};

export class BundleFailed extends StudioError {
  errors: BundleError[];
  constructor(errors: BundleError[]) {
    super(`打包失败：\n  ${errors.map((e) => `${e.file ?? '?'}:${e.line ?? '?'} ${e.message}`).join('\n  ')}`);
    this.errors = errors;
  }
}

export const ensureProjectBundle = async (p: Paths, log: (message: string) => void): Promise<string> => {
  const key = await projectHash(p);
  const cacheRoot = await writableCacheDir();
  const root = path.join(cacheRoot, 'studio-bundle', projectKey(p));
  const dir = path.join(root, key);
  if (await exists(path.join(dir, MARKER))) return dir;
  log('工程有改动，打包（第一次约半分钟，之后快些）…');
  const tmp = path.join(root, `.tmp-${key}-${process.pid}-${Date.now()}`);
  const ownPublic = path.join(p.project, 'public');
  // 没有 public/ 时给一个不存在的目录，免得 Remotion 去找 <工程>/public
  const publicDir = (await stat(ownPublic).catch(() => null))?.isDirectory() ? ownPublic : path.join(tmp, '.no-public');
  let last = -1;
  try {
    await inCacheDir(path.join(cacheRoot, 'studio-webpack'), () =>
      bundle({
        entryPoint: path.join(p.src, 'index.ts'),
        rootDir: p.project,
        outDir: tmp,
        publicDir,
        enableCaching: true,
        webpackOverride: kitWebpackOverride(p.project, {tags: false}),
        onProgress: (progress) => {
          const step = Math.floor(progress / 25);
          if (step > last) {
            last = step;
            log(`打包 ${Math.round(progress)}%`);
          }
        },
      }),
    );
  } catch (error) {
    await rm(tmp, {recursive: true, force: true});
    throw new BundleFailed(parseBundleErrors((error as Error).message, p.project));
  }
  await writeFile(path.join(tmp, MARKER), new Date().toISOString());
  try {
    await rename(tmp, dir);
  } catch (error) {
    await rm(tmp, {recursive: true, force: true});
    if (!(await exists(path.join(dir, MARKER)))) throw error;
  }
  for (const name of await readdir(root)) {
    if (name !== key && !name.startsWith('.')) await rm(path.join(root, name), {recursive: true, force: true});
  }
  return dir;
};
