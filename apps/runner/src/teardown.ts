// 调 vc teardown（素材处理和知识库流水线共用，和数字员工手动跑的是同一个程序）：切镜抽帧、联系表、evidence.md，转写（whisper）。
// 产物（都在 --out 下）：frames/（单张抽帧）、sheets/sheet-NN.jpg（联系表）、evidence.md、evidence.json、transcript.srt、transcript.json、words.json。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runProcess, tail, type ProcessResult } from './proc.ts';

/** vc teardown --transcribe-only 缺 whisper-cli 或模型时的退出码。 */
export const TEARDOWN_SKIPPED = 3;
export const WHISPER_MISSING = '没有 whisper-cli 或转写模型（vc doctor teardown）';
/** 转写模型还在后台下载（App 首次启动）时，要转写的素材那一步的说明：等它下完再接着做，不算跳过。 */
export const MODEL_WAIT = '等转写模型下载完';

/** full：切镜抽帧 + 转写；no-transcribe：只切镜抽帧（已有平台字幕、或没有音轨）；transcribe-only：只转写（音频）。 */
export type TeardownMode = 'full' | 'no-transcribe' | 'transcribe-only';

export type TeardownResult = ProcessResult & {
  /** 产物（相对 out），有才有。 */
  evidence: string | null;
  transcript: string | null;
  words: string | null;
  sheets: string[];
  /** 没转写时 evidence.json 里写的原因。 */
  transcriptNote: string;
};

/** command：命令行前缀（缺省 node vc/cli.ts teardown，见 toolcmd.ts）。 */
export async function runTeardown(workspace: string, src: string, out: string, mode: TeardownMode, opts: { command: string[]; env: NodeJS.ProcessEnv }): Promise<TeardownResult> {
  const args = [...opts.command.slice(1), src, '--out', out];
  if (mode === 'transcribe-only') args.push('--transcribe-only');
  else {
    args.push('--force');
    if (mode === 'no-transcribe') args.push('--no-transcribe');
  }
  const r = await runProcess(opts.command[0], args, { cwd: workspace, env: { ...opts.env, VC_WORKSPACE: workspace }, timeoutMs: 3 * 3600_000 });
  const has = (name: string) => (existsSync(join(out, name)) ? name : null);
  const sheetsDir = join(out, 'sheets');
  let note = '';
  try {
    note = String(JSON.parse(readFileSync(join(out, 'evidence.json'), 'utf8')).transcript_note ?? '');
  } catch {
    // 没有说明
  }
  return {
    ...r,
    evidence: has('evidence.md'),
    transcript: has('transcript.srt'),
    words: has('words.json'),
    sheets: existsSync(sheetsDir) ? readdirSync(sheetsDir).filter((f) => f.endsWith('.jpg')).sort().map((f) => `sheets/${f}`) : [],
    transcriptNote: note,
  };
}

/** 没转写成时给人看的一句话。 */
export function transcriptSkipNote(r: TeardownResult): string {
  if (r.transcriptNote.startsWith('未找到')) return `没转写：${WHISPER_MISSING}`;
  return `没转写：${r.transcriptNote || tail(r.stderr || r.stdout, 200)}`.slice(0, 300);
}
