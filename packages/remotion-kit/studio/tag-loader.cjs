// webpack loader（只在 vc-studio open 起的 Studio 里挂，只处理工程 src/ 下的文件）：
// 记下每一行开头出现的 JSX 元件名（大写开头的标签），追加一句登记到 globalThis.__vcSourceTags["src/scenes/Main.tsx"]。
// 桥接拿到 Studio 选中的“文件:行”后查这张表，得到 <Card> 这样的元件名。只在文件末尾追加，不改行号。
'use strict';
const path = require('node:path');

module.exports = function tagLoader(source) {
  const {root} = this.getOptions() || {};
  const file = path.relative(root || this.rootContext || process.cwd(), this.resourcePath).split(path.sep).join('/');
  const tags = {};
  String(source)
    .split('\n')
    .forEach((line, index) => {
      const match = /<([A-Z][A-Za-z0-9_]*(?:\.[A-Z][A-Za-z0-9_]*)?)[\s/>]/.exec(line + ' ');
      if (match) tags[index + 1] = match[1];
    });
  return `${source}\n;(globalThis.__vcSourceTags = globalThis.__vcSourceTags || {})[${JSON.stringify(file)}] = ${JSON.stringify(tags)};\n`;
};
