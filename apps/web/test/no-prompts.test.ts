// 内置提示词不对外：前端源码（会被打包的 src/）里不能有给数字员工的提示词句子。构建后另有 scripts/check-prompts.ts 查 dist/。
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findPrompts, stripComments } from '../scripts/prompt-patterns.ts';

const SRC = path.resolve(__dirname, '../src');

function files(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return fs.statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

describe('前端代码里没有内置提示词', () => {
  it('src/ 的代码（去掉注释）里没有“帮我……”“改成：”这类句子', () => {
    const hits = files(SRC).flatMap((f) => findPrompts(stripComments(fs.readFileSync(f, 'utf8'))).map((h) => `${path.relative(SRC, f)}：${h}`));
    expect(hits).toEqual([]);
  });
  it('检查本身能认出提示词句子', () => {
    expect(findPrompts("const t = '帮我建一个新的 IP，定位是：'")).toHaveLength(2);
    expect(findPrompts("const t = '把“这句”改成：'")).toHaveLength(1);
    expect(findPrompts("const t = '说说这个 IP 的定位，也可以直接发送'")).toEqual([]);
  });
});
