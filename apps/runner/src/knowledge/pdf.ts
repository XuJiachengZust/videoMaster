// PDF 抽文字（unpdf：打包好的 pdf.js 无服务器版，纯 JS，不要系统依赖）。在单独的 node 子进程里跑（见 pdf-main.ts），
// 大文件解析很吃 CPU，不能卡住 runner 的接口和 SSE。
import { extractText } from 'unpdf';

/** 每页的文字（去掉首尾空白；没有文字的页是空字符串）。 */
export async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const { text } = await extractText(bytes, { mergePages: false });
  return text.map((page) => page.replace(/[ \t]+\n/g, '\n').trim());
}

/** 写成文本文件的样子：`# 文件名`，每页一节 `## 第 N 页`（没字的页跳过）。没有任何文字返回 null。 */
export function pdfMarkdown(name: string, pages: string[]): string | null {
  const parts = pages.flatMap((text, i) => (text ? [`## 第 ${i + 1} 页`, '', text, ''] : []));
  return parts.length ? [`# ${name}`, '', ...parts].join('\n') : null;
}
