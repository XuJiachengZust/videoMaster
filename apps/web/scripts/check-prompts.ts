// 构建后检查：dist/ 里的 JS 不能有提示词句子（docs/mvp.md“内置提示词不对外”）。npm run build 最后一步跑它。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPrompts } from './prompt-patterns.ts';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const files: string[] = [];
const walk = (d: string) => {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.(js|html)$/.test(f)) files.push(p);
  }
};
if (!fs.existsSync(dist)) {
  console.error('没有 dist/，先 vite build');
  process.exit(2);
}
walk(dist);
let bad = 0;
for (const f of files) {
  for (const hit of findPrompts(fs.readFileSync(f, 'utf8'))) {
    bad += 1;
    console.error(`${path.relative(dist, f)}：…${hit}…`);
  }
}
if (bad) {
  console.error(`dist/ 里有 ${bad} 处像提示词的句子，前端不能带内置提示词`);
  process.exit(1);
}
console.log(`dist/ 检查通过：${files.length} 个文件里没有提示词句子`);
