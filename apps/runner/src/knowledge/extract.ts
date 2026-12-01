// 上传的文档抽文字（存成 <文件>.work/text.md，进 texts，能搜、能 vc knowledge text 打出来）：
// - PDF：unpdf（纯 JS 的 pdf.js），在 node 子进程里跑（pdf-main.ts），不卡 runner；
// - Word（.docx）、PPT（.pptx）：vc extract-text（runner 自带），数字员工手动抽字用的也是它。
// 扫描件、只有图片的文档抽不出字就照实写“没有可提取的文字”。旧格式 .doc、.ppt 不抽（只保存）。
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess, tail } from '../proc.ts';
import { readText } from './common.ts';

const PDF_MAIN = fileURLToPath(new URL('./pdf-main.ts', import.meta.url));
export const NO_TEXT = '没有可提取的文字（可能是扫描件或只有图片，要看就直接读原文件）';

/** 上传后要在后台抽文字的文档。 */
export const EXTRACTABLE = ['.pdf', '.docx', '.pptx'];
export const extractable = (name: string) => EXTRACTABLE.includes(extname(name).toLowerCase());

export type ExtractResult =
  /** 抽出来了：text.md（相对 out 所在的目录由调用方算）和给人看的一句话。 */
  | { status: 'done'; file: string; detail: string }
  /** 没有可提取的文字。 */
  | { status: 'skipped'; detail: string }
  /** 文件打不开。 */
  | { status: 'error'; detail: string };

/** 抽出来的正文（去掉 `# 文件名` 那行）有没有字。 */
function hasBody(file: string): boolean {
  const text = readText(file) ?? '';
  return text.replace(/^# .*\n/, '').trim().length > 0;
}

const chars = (file: string) => [...(readText(file) ?? '').replace(/^# .*\n/, '').replace(/^##? .*$/gm, '').replace(/\s+/g, '')].length;

/** 第一行 `# <文件名>` 换成给人看的名字（存盘的文件名带时间前缀）。 */
function retitle(file: string, name: string): void {
  const text = readText(file);
  if (text !== null) writeFileSync(file, text.replace(/^# .*/, `# ${name}`));
}

/** 抽 src 的文字写到 workDir/text.md；name 是标题里写的文件名。 */
export async function extractDocText(
  workspace: string,
  src: string,
  workDir: string,
  opts: { name: string; command: string[]; env: NodeJS.ProcessEnv },
): Promise<ExtractResult> {
  mkdirSync(workDir, { recursive: true });
  const out = join(workDir, 'text.md');
  rmSync(out, { force: true });
  const ext = extname(src).toLowerCase();
  if (ext === '.pdf') {
    const r = await runProcess(process.execPath, ['--disable-warning=ExperimentalWarning', PDF_MAIN, src, out], { env: opts.env, timeoutMs: 10 * 60_000 });
    if (r.code) return { status: 'error', detail: tail(r.stderr, 300) || 'PDF 打不开' };
    let pages = 0;
    try {
      pages = Number(JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}').pages) || 0;
    } catch {
      // 看文件
    }
    if (!existsSync(out)) return { status: 'skipped', detail: NO_TEXT };
    retitle(out, opts.name);
    return { status: 'done', file: out, detail: `${pages} 页，${chars(out)} 字` };
  }
  const r = await runProcess(opts.command[0], [...opts.command.slice(1), src, '--out', out], { cwd: workspace, env: { ...opts.env, VC_WORKSPACE: workspace }, timeoutMs: 5 * 60_000 });
  if (r.code) return { status: 'error', detail: tail(r.stderr || r.stdout, 300) };
  if (!existsSync(out) || !hasBody(out)) {
    rmSync(out, { force: true });
    return { status: 'skipped', detail: NO_TEXT };
  }
  retitle(out, opts.name);
  const slides = ext === '.pptx' ? `${(readText(out)?.match(/^## 第 \d+ 页$/gm) ?? []).length} 页，` : '';
  return { status: 'done', file: out, detail: `${slides}${chars(out)} 字` };
}
