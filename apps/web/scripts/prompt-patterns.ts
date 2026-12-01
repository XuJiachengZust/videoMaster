// 内置提示词不对外（docs/mvp.md）：网页前端代码里不能有给数字员工的提示词句子。
// 这几种句式出现在源码字符串或打包后的 JS 里，就说明有提示词漏到前端了。
export const PROMPT_PATTERNS: RegExp[] = [
  /帮我(?!们)/,
  /请(?:你|帮|把|给我)/,
  /改成：/,
  /拆成模板：/,
  /默认动画风格/,
  /找几个选题/,
  /定位是：/,
  /先给我看看/,
  /继续：/,
  /这里要改：/,
];

/** 去掉 // 和 /* *\/ 注释（注释不进打包产物）。 */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

export function findPrompts(text: string): string[] {
  const out: string[] = [];
  for (const re of PROMPT_PATTERNS) {
    const m = new RegExp(re.source, 'g');
    for (const hit of text.matchAll(m)) out.push(text.slice(Math.max(0, hit.index! - 12), hit.index! + hit[0].length + 12).replace(/\s+/g, ' '));
  }
  return out;
}
