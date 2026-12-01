// 专家工程的目录和固定文件：data/media/<CNT>/studio/。工程不装依赖：node_modules 是指向底座 node_modules 的符号链接，
// tsconfig.json、package.json 和入口 src/index.ts 由 vc-studio 生成，每次命令都核对一遍（坏了就修）。
import {lstat, mkdir, readFile, readlink, rm, stat, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {PKG_ROOT} from '../cli/cache.ts';
import {workspaceRoot} from '../cli/styles.ts';
import {isoBeijing} from '../cli/usage.ts';

export class StudioError extends Error {}

export const KIT_ROOT = PKG_ROOT.replace(/\/+$/, '');

// 工程里引底座的别名：import {Card} from '@vc/kit/elements'
export const KIT_ALIAS = '@vc/kit';

export const BRIDGE_IMPORT = `import '${KIT_ALIAS}/studio/bridge.ts';`;

export const CNT_PATTERN = /^CNT-\d{4,}$/;

export type Paths = {
  workspace: string;
  content: string;
  project: string;
  src: string;
  theme: string;
  projectJson: string;
  versions: string;
  compare: string;
  legacy: string;
};

export const projectPaths = (cnt: string, workspace = workspaceRoot()): Paths => {
  if (!CNT_PATTERN.test(cnt)) throw new StudioError(`视频编号不对：${cnt}（要像 CNT-0008）`);
  const content = path.join(workspace, 'data', 'media', cnt);
  const project = path.join(content, 'studio');
  return {
    workspace,
    content,
    project,
    src: path.join(project, 'src'),
    theme: path.join(project, 'theme.json'),
    projectJson: path.join(project, 'project.json'),
    versions: path.join(project, '.versions'),
    compare: path.join(project, '.compare'),
    legacy: path.join(content, 'remotion'),
  };
};

export type ProjectFrom = 'props' | 'blank' | 'adopt';

export type ProjectJson = {
  kit: string;
  remotion: string;
  from: ProjectFrom;
  composition: string;
  createdAt: string;
  // adopt 来的老工程：搬来时就有的源码文件（check 对它们写死的样式只提示）
  legacy?: string[];
};

export const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

export const readJson = async <T,>(file: string, what: string): Promise<T> => {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new StudioError(code === 'ENOENT' ? `找不到${what}：${file}` : `读不了${what} ${file}：${code ?? (error as Error).message}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new StudioError(`${what} ${file} 不是合法 JSON：${(error as Error).message}`);
  }
};

export const writeJson = (file: string, value: unknown) => writeFile(file, JSON.stringify(value, null, 2) + '\n');

let versions: {kit: string; remotion: string} | null = null;

export const kitVersions = async () => {
  if (!versions) {
    const kit = await readJson<{version: string}>(path.join(KIT_ROOT, 'package.json'), '底座 package.json');
    const remotion = await readJson<{version: string}>(path.join(KIT_ROOT, 'node_modules', 'remotion', 'package.json'), 'remotion 的 package.json');
    versions = {kit: kit.version, remotion: remotion.version};
  }
  return versions;
};

export const newProjectJson = async (from: ProjectFrom, composition: string): Promise<ProjectJson> => ({
  ...(await kitVersions()),
  from,
  composition,
  createdAt: isoBeijing(new Date()),
});

export const loadProject = async (p: Paths): Promise<ProjectJson> => {
  if (!(await exists(p.project))) {
    const legacy = (await exists(path.join(p.legacy, 'package.json'))) ? `；老工程在 ${path.relative(p.workspace, p.legacy)}，先 vc-studio adopt` : '';
    throw new StudioError(`还没有专家工程 ${path.relative(p.workspace, p.project)}，先 vc-studio new${legacy}`);
  }
  const project = await readJson<ProjectJson>(p.projectJson, 'project.json');
  if (!project.composition) throw new StudioError(`project.json 缺 composition：${p.projectJson}`);
  return project;
};

// ---------- 生成的固定文件 ----------

export const tsconfigFor = () => ({
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    lib: ['ES2023', 'DOM', 'DOM.Iterable'],
    jsx: 'react-jsx',
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    // 底座在哪台电脑上都不一样，vc-studio 每次命令按本机改这一行
    paths: {[`${KIT_ALIAS}/*`]: [`${KIT_ROOT}/*`]},
  },
  include: ['src'],
});

export const INDEX_HEADER = '// 生成的入口：vc-studio 维护，不要改。最前面接 Studio 桥接（只在 vc-studio open 起的 Studio 里生效），再登记主题、注册合成。';

export const indexSource = () =>
  [
    INDEX_HEADER,
    BRIDGE_IMPORT,
    "import {registerRoot} from 'remotion';",
    `import {setProjectTheme} from '${KIT_ALIAS}/elements';`,
    "import theme from '../theme.json';",
    "import {RemotionRoot} from './Root.tsx';",
    '',
    'setProjectTheme(theme);',
    'registerRoot(RemotionRoot);',
    '',
  ].join('\n');

// node_modules → 底座的 node_modules；工程里自己的 node_modules（老工程装过的）由 adopt 删，这里不删真目录
export const ensureLinks = async (projectDir: string): Promise<string[]> => {
  const fixed: string[] = [];
  const target = path.join(KIT_ROOT, 'node_modules');
  const link = path.join(projectDir, 'node_modules');
  const info = await lstat(link).catch(() => null);
  if (info && !info.isSymbolicLink()) {
    throw new StudioError(`${link} 是工程自己装的依赖（真目录），专家工程不装依赖：先 vc-studio adopt，或删掉它`);
  }
  if (!info || (await readlink(link)) !== target) {
    if (info) await rm(link, {force: true});
    await symlink(target, link, 'dir');
    fixed.push('node_modules');
  }
  const tsconfig = path.join(projectDir, 'tsconfig.json');
  const wanted = JSON.stringify(tsconfigFor(), null, 2) + '\n';
  if ((await readFile(tsconfig, 'utf8').catch(() => '')) !== wanted) {
    await writeFile(tsconfig, wanted);
    fixed.push('tsconfig.json');
  }
  const pkg = path.join(projectDir, 'package.json');
  if (!(await exists(pkg))) {
    // Remotion 认 package.json 所在目录为工程根；这里不列依赖，依赖都在底座
    await writeJson(pkg, {name: path.basename(path.dirname(projectDir)).toLowerCase() + '-studio', private: true});
    fixed.push('package.json');
  }
  return fixed;
};

// 入口最前面要 import 桥接；没有就补上（老工程 adopt 后的入口也一样）
export const ensureBridgeImport = async (srcDir: string): Promise<boolean> => {
  const entry = path.join(srcDir, 'index.ts');
  const text = await readFile(entry, 'utf8').catch(() => null);
  if (text === null) throw new StudioError(`工程没有入口 ${entry}`);
  const firstImport = text.split('\n').find((line) => /^\s*import\b/.test(line));
  if (firstImport?.trim() === BRIDGE_IMPORT) return false;
  const without = text
    .split('\n')
    .filter((line) => line.trim() !== BRIDGE_IMPORT)
    .join('\n');
  await writeFile(entry, `${BRIDGE_IMPORT}\n${without}`);
  return true;
};

// 每个命令开始前：链接、tsconfig、入口里的桥接
export const prepareProject = async (p: Paths, log: (message: string) => void) => {
  const project = await loadProject(p);
  const fixed = await ensureLinks(p.project);
  if (await ensureBridgeImport(p.src)) fixed.push('src/index.ts');
  if (fixed.length) log(`修好了：${fixed.join('、')}`);
  return project;
};

export const ensureDir = (dir: string) => mkdir(dir, {recursive: true});
