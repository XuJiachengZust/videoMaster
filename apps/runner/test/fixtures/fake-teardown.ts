// 测试用的假 vc teardown：记下参数、环境变量和工作目录，按参数写出真 vc teardown 的产物文件名。
// 用法：config.tools.teardown = [process.execPath, <本文件>]。控制变量用 VC_FAKE_TEARDOWN_*（工具的环境变量按白名单拼，VC_* 才带得进来）。
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = (name: string, fallback?: string) => process.env['VC_' + name] ?? process.env[name] ?? fallback;
const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
const log = env('FAKE_TEARDOWN_LOG');
const start = Date.now() / 1000;
const sleep = Number(env('FAKE_TEARDOWN_SLEEP', '0.15'));
await new Promise((r) => setTimeout(r, sleep * 1000));
const record: Record<string, unknown> = { argv: args, cwd: process.cwd(), model: process.env.TEARDOWN_WHISPER_MODEL ?? null, start };
const done = () => {
  record.end = Date.now() / 1000;
  if (log) appendFileSync(log, JSON.stringify(record) + '\n');
};

if (args.includes('--transcribe-only') && env('FAKE_TEARDOWN_SKIP') === '1') {
  done();
  process.stderr.write('未找到 whisper-cli，跳过转写\n');
  process.exit(3);
}
mkdirSync(out, { recursive: true });
if (!args.includes('--no-transcribe')) {
  writeFileSync(join(out, 'words.json'), '[]');
  writeFileSync(join(out, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\n你好\n');
}
if (!args.includes('--transcribe-only')) {
  writeFileSync(join(out, 'evidence.md'), '# 证据\n');
  writeFileSync(join(out, 'evidence.json'), JSON.stringify({ transcript_note: args.includes('--no-transcribe') ? '无声' : '' }));
  mkdirSync(join(out, 'sheets'), { recursive: true });
  writeFileSync(join(out, 'sheets', 'sheet-01.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
  mkdirSync(join(out, 'frames'), { recursive: true });
  writeFileSync(join(out, 'frames', '0000_0000.00s_cut.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
}
done();
