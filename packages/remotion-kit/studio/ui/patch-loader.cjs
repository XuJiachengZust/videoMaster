// webpack loader：给 patches.cjs 里列的几个模块（@remotion/studio 的 ESM 块、studio-shared、remotion 和 @remotion/media 的 ESM）套界面补丁。
// 只挂在 vc-studio open 的打包里（见 index.ts）。某条补丁对不上（Remotion 版本变了）就跳过它，往 stderr 写一行，不让 Studio 起不来。
'use strict';

const {applyPatches, moduleKey} = require('./patches.cjs');

module.exports = function patchStudio(source) {
  const file = moduleKey(this.resourcePath);
  return applyPatches(String(source), file, (patch, found) => {
    process.stderr.write(`vc-studio：Studio 界面补丁 ${patch.id} 没套上（${file} 里找到 ${found} 处，应为 ${patch.count}），这一处保持原样\n`);
  });
};
