// 展开参数（vc-studio new --from props）要用快速模式算位置的同一套函数（强调大字让位、字卡和画中画的资料区、自动音效……），
// 它们写在 src/layers/*.tsx 里，Node 的类型剥离跑不了 JSX：这里用底座自带的 esbuild（@remotion/bundler 的依赖）把需要的几个
// 导出打成一个 Node 能 import 的模块，包名都指回底座 node_modules 里的绝对路径。结果按源码指纹缓存在 vc-render 的缓存目录里。
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {writableCacheDir} from '../cli/cache.ts';
import type {Card} from '../src/layers/Cards.tsx';
import type {Lift} from '../src/layers/Captions.tsx';
import type {Highlight} from '../src/lib/captions.ts';
import type {SoundEvent} from '../src/lib/sounds.ts';
import type {ResolvedInsert} from '../src/metadata.ts';
import type {Area, LayoutSpan, Scene} from '../src/scene.ts';
import type {LayoutMode, SoundName} from '../src/schema.ts';
import type {StyleSpec} from '../src/style.ts';
import {listFiles} from './bundle.ts';
import {KIT_ROOT, ensureDir, exists} from './project.ts';

export type KitPlacement = {
  popCenter: (style: StyleSpec, text: string, startMs: number, endMs: number, inserts: readonly ResolvedInsert[], cards: readonly Card[], scene: Scene) => number;
  popRanges: (highlights: readonly Highlight[], style: StyleSpec, fps: number, aRollFrames: number) => {highlight: Highlight; from: number; frames: number}[];
  popLifts: (highlights: readonly Highlight[], style: StyleSpec, fps: number, aRollFrames: number) => Lift[];
  cardPlacement: (scene: Scene, card: Card) => {bounds?: {minTop: number; maxBottom: number}; center?: number};
  pipPlace: (scene: Scene, insert: {startMs: number; endMs: number}) => {area: Area & {reserved: boolean}; mode: LayoutMode};
  soundEvents: (style: StyleSpec, input: Parameters<typeof import('../src/lib/sounds.ts').soundEvents>[1], durationMs: number) => SoundEvent[];
  makeScene: (style: StyleSpec, input?: {layouts?: readonly LayoutSpan[]; progress?: {startMs: number; endMs: number} | null; headlines?: readonly (LayoutSpan | {startMs: number; endMs: number; lines: string[]})[]}) => Scene;
  normalizeCard: (card: Omit<Card, 'items'> & {items: (string | Card['items'][number])[]}) => Card;
  SFX_MS: Record<SoundName, number>;
};

const ENTRY = `
export {popCenter, popRanges, popLifts} from './src/layers/Pops.tsx';
export {cardPlacement, normalizeCard} from './src/layers/Cards.tsx';
export {pipPlace} from './src/layers/Inserts.tsx';
export {soundEvents} from './src/lib/sounds.ts';
export {makeScene} from './src/scene.ts';
import {SFX} from './src/sfx/index.ts';
export const SFX_MS = Object.fromEntries(Object.entries(SFX).map(([k, v]) => [k, v.ms]));
`;


const kitRequire = createRequire(path.join(KIT_ROOT, 'package.json'));

const loadEsbuild = (): typeof import('esbuild') => {
  const bundlerDir = path.dirname(kitRequire.resolve('@remotion/bundler/package.json'));
  return createRequire(path.join(bundlerDir, 'package.json'))('esbuild') as typeof import('esbuild');
};

// 只给浏览器用的包（播放器组件、mediabunny）在 Node 里用不上，换成空的
const STUB = [
  'export const Video = () => null;',
  'export const Audio = () => null;',
  'export const ALL_FORMATS = [];',
  'export class Input {}',
  'export class UrlSource {}',
  'export class FilePathSource {}',
].join('\n');

// 把一段入口代码（import 底座里的 .ts/.tsx）打成 Node 能 import 的 ESM，按 dirs 下的源码指纹缓存
export const compileForNode = async <T,>(name: string, entry: string, dirs: string[]): Promise<T> => {
  const hash = createHash('sha256').update(entry);
  for (const dir of dirs) {
    for (const file of await listFiles(path.join(KIT_ROOT, dir))) {
      hash.update(path.relative(KIT_ROOT, file)).update(await readFile(file).catch(() => Buffer.from('')));
    }
  }
  hash.update(await readFile(path.join(KIT_ROOT, 'package-lock.json')).catch(() => Buffer.from('')));
  const key = hash.digest('hex').slice(0, 16);
  const dir = path.join(await writableCacheDir(), 'studio-node');
  const file = path.join(dir, `${name}-${key}.mjs`);
  if (!(await exists(file))) {
    await ensureDir(dir);
    const result = await loadEsbuild().build({
      stdin: {contents: entry, resolveDir: KIT_ROOT, loader: 'ts', sourcefile: `${name}-entry.ts`},
      bundle: true,
      write: false,
      platform: 'node',
      format: 'esm',
      jsx: 'automatic',
      loader: {'.wav': 'empty', '.woff2': 'empty', '.ttf': 'empty', '.otf': 'empty', '.woff': 'empty'},
      logLevel: 'silent',
      plugins: [
        {
          // 包名（remotion、react……）都不打进来，改成底座 node_modules 里的绝对路径
          name: 'kit-externals',
          setup(build) {
            build.onResolve({filter: /^(@remotion\/media|mediabunny)$/}, (args) => ({path: args.path, namespace: 'kit-stub'}));
            build.onLoad({filter: /.*/, namespace: 'kit-stub'}, () => ({contents: STUB, loader: 'js'}));
            build.onResolve({filter: /^[^./]/}, (args) => ({path: pathToFileURL(kitRequire.resolve(args.path)).href, external: true}));
          },
        },
      ],
    });
    await writeFile(file, result.outputFiles[0]!.text);
  }
  return (await import(pathToFileURL(file).href)) as T;
};

let loaded: Promise<KitPlacement> | null = null;

export const kitPlacement = (): Promise<KitPlacement> => {
  loaded ??= compileForNode<KitPlacement>('placement', ENTRY, ['src']);
  return loaded;
};
