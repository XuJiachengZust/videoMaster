// 打 bundle 并按源码指纹缓存：模板代码和依赖没变就直接复用，不再跑 webpack。
// 素材不进 bundle（渲染时由本地素材服务提供），所以一份 bundle 能给所有客户、所有内容用。
// 字体文件也不进 bundle：src/fonts.ts 里列 fonts/files/ 的目录模块换成空的，渲染时字体由 session 的本地服务提供
// （Studio 和专家工程照常由 webpack 打进去）。这样 --prepare 备的 bundle 不会再带一份 80 MB 的字体。
import {bundle, webpack} from '@remotion/bundler';
import {createHash} from 'node:crypto';
import {readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {PKG_ROOT, findCached, readonlyCacheDir, writableCacheDir} from './cache.ts';

const MARKER = '.vc-bundle-complete';

const listFiles = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, {withFileTypes: true});
  const files = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? listFiles(full) : Promise.resolve([full]);
    }),
  );
  return files.flat().sort();
};

export const sourceHash = async (): Promise<string> => {
  const hash = createHash('sha256');
  const files = [
    ...(await listFiles(path.join(PKG_ROOT, 'src'))),
    path.join(PKG_ROOT, 'package-lock.json'),
    path.join(PKG_ROOT, 'tsconfig.json'),
  ];
  for (const file of files) {
    hash.update(path.relative(PKG_ROOT, file));
    hash.update('\0');
    hash.update(await readFile(file));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
};

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

// target：只认、只写这个缓存目录（--prepare 用）；不给就在所有候选目录里找，没有再打到第一个可写的目录
export const ensureBundle = async (log: (message: string) => void, target?: string): Promise<string> => {
  const key = await sourceHash();
  const cached = await findCached(path.join('bundle', key), (dir) => exists(path.join(dir, MARKER)), target);
  if (cached) return cached;
  const root = path.join(target ?? (await writableCacheDir()), 'bundle');
  const dir = path.join(root, key);

  log('模板有改动或第一次用，打 bundle（约半分钟，之后复用）…');
  const tmp = path.join(root, `.tmp-${key}-${process.pid}-${Date.now()}`);
  let last = -1;
  await bundle({
    entryPoint: path.join(PKG_ROOT, 'src', 'index.ts'),
    rootDir: PKG_ROOT,
    outDir: tmp,
    // webpack 自己的缓存写在 <包目录>/node_modules/.cache（几百 MB）：--prepare 只打一次用不上，
    // 只读安装（.app 里）不能往包里写，这两种情况都不开
    enableCaching: !target && !readonlyCacheDir(),
    webpackOverride: (config) => ({
      ...config,
      plugins: [...(config.plugins ?? []), new webpack.ContextReplacementPlugin(/[\\/]fonts[\\/]files$/, /^$/)],
    }),
    onProgress: (progress) => {
      const step = Math.floor(progress / 25);
      if (step > last) {
        last = step;
        log(`打 bundle ${Math.round(progress)}%`);
      }
    },
  });
  await writeFile(path.join(tmp, MARKER), new Date().toISOString());
  try {
    await rename(tmp, dir);
  } catch (error) {
    // 别的进程同时打好了同一份，用它的
    await rm(tmp, {recursive: true, force: true});
    if (!(await exists(path.join(dir, MARKER)))) throw error;
  }
  // 清掉旧版本的 bundle
  for (const name of await readdir(root)) {
    if (name !== key && !name.startsWith('.')) {
      await rm(path.join(root, name), {recursive: true, force: true});
    }
  }
  return dir;
};
