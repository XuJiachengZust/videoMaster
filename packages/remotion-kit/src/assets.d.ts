// webpack 把 import 的音频文件换成地址（Remotion 的 bundler 自带这条规则）
declare module '*.wav' {
  const url: string;
  export default url;
}

// webpack 的目录模块（src/fonts.ts 用它拿 fonts/files/ 下字体文件的地址）。Node 里没有，调用会抛错
interface ImportMeta {
  webpackContext: (
    request: string,
    options: {recursive?: boolean; regExp?: RegExp; mode?: 'sync' | 'eager' | 'weak' | 'lazy' | 'lazy-once'},
  ) => {
    keys: () => string[];
    (id: string): string | {default?: string} | undefined;
  };
}
