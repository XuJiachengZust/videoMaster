// node src/knowledge/pdf-main.ts <PDF> <输出文本文件>：抽文字写进输出文件；stdout 一行 JSON {pages, textPages}。
// 没有可提取的文字（扫描件）时不写文件、textPages 为 0；PDF 打不开退出码 1，stderr 写原因。
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pdfMarkdown, pdfPages } from './pdf.ts';

const [src, out] = process.argv.slice(2);
try {
  const pages = await pdfPages(new Uint8Array(readFileSync(src)));
  const md = pdfMarkdown(basename(src), pages);
  if (md) writeFileSync(out, md);
  process.stdout.write(JSON.stringify({ pages: pages.length, textPages: pages.filter(Boolean).length }) + '\n');
} catch (err) {
  process.stderr.write(`PDF 打不开：${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
