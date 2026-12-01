// vc-studio open 起的 Studio 的界面改动：清掉用不上的入口（菜单、设置、出片、Jobs、Actions、文档／编程助手／云服务的入口），
// 界面文字改成中文，配色和字体换成本项目的（apps/web/DESIGN.md）。只由 open.ts 接上，still、render 的 bundle 和 vc-render 不经过这里。
// 三处：
// - studioUiWebpack：给 open 的 webpack 配置加一个入口 theme.ts（注入样式）和一个 loader patch-loader.cjs（给 patches.cjs 里列的模块套补丁）；
// - applyStudioUiConfig：用 Remotion 自己的配置关掉问 AI、关掉会打开已清掉界面的快捷键；
// 桥接（bridge.ts）用的 WebMCP 工具、属性面板改值、时间线拖动写回源码都不动。
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

export const THEME_ENTRY = fileURLToPath(new URL('./theme.ts', import.meta.url));
export const PATCH_LOADER = fileURLToPath(new URL('./patch-loader.cjs', import.meta.url));
const PATCHES_FILE = fileURLToPath(new URL('./patches.cjs', import.meta.url));
const {PATCHED_FILES, moduleKey} = createRequire(import.meta.url)('./patches.cjs') as {PATCHED_FILES: string[]; moduleKey: (resourcePath: string) => string};

// 只有 patches.cjs 里列了的模块过 loader（@remotion/studio 的 ESM 块、studio-shared、remotion 和 @remotion/media 的 ESM）
export const isPatchedModule = (resource: string): boolean => PATCHED_FILES.includes(moduleKey(resource));

// 这些快捷键打开的界面已经清掉了：R 出片、N 新建合成、⌘K 快速切换（里面能搜 Remotion 文档）、? 设置里的快捷键页、⌘I 问 AI
export const DISABLED_SHORTCUTS = {render: null, newComposition: null, quickSwitcher: null, showKeyboardShortcuts: null, askAI: null} as const;

type RemotionConfig = {
  setKeyboardShortcuts: (value: Record<string, null>) => void;
  setAskAIEnabled: (value: boolean) => void;
};

export const applyStudioUiConfig = (config: RemotionConfig) => {
  config.setAskAIEnabled(false);
  config.setKeyboardShortcuts({...DISABLED_SHORTCUTS});
};

// 补丁改了要让 webpack 的持久缓存失效：指纹放进 loader 的 options（Remotion 按整个配置算缓存版本）
const patchesVersion = () =>
  createHash('sha256')
    .update(readFileSync(PATCHES_FILE))
    .update(readFileSync(PATCH_LOADER))
    .digest('hex')
    .slice(0, 12);

type WebpackConfig = {
  entry?: unknown;
  module?: {rules?: unknown[]} & Record<string, unknown>;
} & Record<string, unknown>;

// 样式入口放在 Studio 起界面（setup-studio）之前，免得先闪一下蓝
export const withThemeEntry = (entry: unknown): unknown => {
  const list = typeof entry === 'string' ? [entry] : Array.isArray(entry) ? [...(entry as unknown[])] : null;
  if (!list) return entry;
  if (list.includes(THEME_ENTRY)) return list;
  const at = list.findIndex((item) => typeof item === 'string' && /[\\/]setup-studio(\.[cm]?js)?$/.test(item));
  list.splice(at === -1 ? 0 : at, 0, THEME_ENTRY);
  return list;
};

export const studioUiWebpack = <T,>(input: T): T => {
  const config = input as unknown as WebpackConfig;
  const rules: unknown[] = [
    ...(config.module?.rules ?? []),
    {test: isPatchedModule, enforce: 'pre', use: [{loader: PATCH_LOADER, options: {version: patchesVersion()}}]},
  ];
  return {...config, entry: withThemeEntry(config.entry), module: {...config.module, rules}} as unknown as T;
};
