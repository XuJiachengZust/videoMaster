// 专家工程打包时对 Remotion 的 webpack 配置做的改动（vc-studio still/render/check 的 bundle 和 open 起的 Studio 共用）：
// - @vc/kit 指到底座目录，工程里 import {Card} from '@vc/kit/elements'；
// - Studio 里给工程 src/ 下的文件挂一个小 loader，记下每一行开头的 JSX 元件名，桥接靠它从“文件:行”认出点中的是哪个元件；
// - Studio（开发模式）里资源文件名不用 Remotion 缺省的 [path]：底座的字体、音效在工程目录外面，[path] 会带出 ../，浏览器一规整地址就取不到。
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {KIT_ALIAS, KIT_ROOT} from './project.ts';

export const TAG_LOADER = fileURLToPath(new URL('./tag-loader.cjs', import.meta.url));

type Rule = Record<string, unknown>;
type WebpackConfig = {
  resolve?: {alias?: Record<string, unknown> | unknown[]} & Record<string, unknown>;
  module?: {rules?: unknown[]} & Record<string, unknown>;
  output?: Record<string, unknown>;
} & Record<string, unknown>;

export const kitWebpackOverride =
  (projectDir: string, opts: {tags: boolean}) =>
  <T,>(input: T): T => {
    const config = input as unknown as WebpackConfig;
    const alias = config.resolve?.alias;
    const kitAlias = {[KIT_ALIAS]: KIT_ROOT};
    const rules: unknown[] = [...(config.module?.rules ?? [])];
    if (opts.tags) {
      const rule: Rule = {
        test: /\.[jt]sx?$/,
        include: [path.join(projectDir, 'src')],
        enforce: 'pre',
        use: [{loader: TAG_LOADER, options: {root: projectDir}}],
      };
      rules.push(rule);
    }
    return {
      ...config,
      resolve: {
        ...config.resolve,
        alias: Array.isArray(alias) ? [...alias, {name: KIT_ALIAS, alias: KIT_ROOT}] : {...alias, ...kitAlias},
      },
      module: {...config.module, rules},
      ...(opts.tags ? {output: {...config.output, assetModuleFilename: 'kit-assets/[name]-[contenthash:8][ext]'}} : {}),
    } as unknown as T;
  };
