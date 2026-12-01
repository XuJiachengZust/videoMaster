// 外部程序：在 PATH 里找可执行文件；起子进程、收输出、超时就杀。素材处理、teardown、yt-dlp、vc-render 共用。
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** 在 PATH 里找可执行文件，不起子进程。 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // 找下一个
    }
  }
  return null;
}

export type ProcessResult = { code: number; stdout: string; stderr: string };

export type ProcessOptions = {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** stdout 留多少字节（从尾巴算），缺省 64 KB；要整份 JSON 时传 Infinity。stderr 总是留最后 64 KB。 */
  maxStdout?: number;
};

const TAIL = 64 * 1024;

export function runProcess(cmd: string, args: string[], opts: ProcessOptions): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const maxOut = opts.maxStdout ?? TAIL;
    const out: Buffer[] = [];
    let outBytes = 0;
    let stderr = '';
    let child;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: 127, stdout: '', stderr: String(err) });
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
    child.stdout.on('data', (c: Buffer) => {
      out.push(c);
      outBytes += c.length;
      while (outBytes > maxOut && out.length > 1) outBytes -= out.shift()!.length;
    });
    child.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString('utf8')).slice(-TAIL)));
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout: Buffer.concat(out).toString('utf8'), stderr: stderr + String(err) });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      resolve({ code: code ?? (signal ? 1 : 0), stdout: maxOut === Infinity ? stdout : stdout.slice(-maxOut), stderr: signal ? `${stderr}\n被终止（${signal}，超时）` : stderr });
    });
  });
}

export const tail = (text: string, n: number) => text.trim().slice(-n);
