// 调底座 packages/remotion-kit 的两个命令（docs/mvp.md“Remotion 底座”）：vc-render（快速模式：风格 schema、校验、字体库）
// 和 vc-studio（专家模式的工程：出帧、存版本、版本列表）。都在 PATH 上找；结果是 stdout 最后一行 JSON，失败退出码非 0、原因在 stderr。
// 在工作区根目录跑，VC_WORKSPACE 指向工作区（vc-render 从 $VC_WORKSPACE/operations/styles/ 读客户模板）。
import { VcError } from './db/db.ts';
import { findExecutable, runProcess, tail, type ProcessResult } from './proc.ts';

export type KitBin = 'vc-render' | 'vc-studio';

const MISSING: Record<KitBin, string> = {
  'vc-render': 'PATH 上没有 vc-render（在 video-core 仓库的 packages/remotion-kit/bin 下，工作台启动时会加进 PATH）',
  'vc-studio': 'PATH 上没有 vc-studio（在 video-core 仓库的 packages/remotion-kit/bin 下，工作台启动时会加进 PATH）',
};

export function kitBin(name: KitBin, env: NodeJS.ProcessEnv): string {
  const bin = findExecutable(name, env);
  if (!bin) throw new VcError(MISSING[name]);
  return bin;
}

/** stdout 的最后一行 JSON；不是 JSON 返回 undefined。 */
export function lastJson(stdout: string): unknown {
  const last = stdout.trimEnd().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(last);
  } catch {
    return undefined;
  }
}

export type KitRun = ProcessResult & { bin: string };

/** 跑一次底座命令；没有这个命令抛 VcError。不判断退出码（调用方自己看）。 */
export async function runKit(name: KitBin, args: string[], opts: { workspace: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<KitRun> {
  const bin = kitBin(name, opts.env);
  const out = await runProcess(bin, args, {
    cwd: opts.workspace,
    env: { ...opts.env, VC_WORKSPACE: opts.workspace },
    timeoutMs: opts.timeoutMs,
    maxStdout: Infinity,
  });
  return { ...out, bin };
}

/** 跑一次、要求成功并取最后一行 JSON；失败抛 VcError（带 stderr 的尾巴）。 */
export async function kitJson<T = unknown>(name: KitBin, args: string[], opts: { workspace: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<T> {
  const out = await runKit(name, args, opts);
  if (out.code !== 0) throw new VcError(`${name} ${args[0] ?? ''} 失败：${tail(out.stderr || out.stdout, 800) || `退出码 ${out.code}`}`);
  const value = lastJson(out.stdout);
  if (value === undefined) throw new VcError(`${name} ${args[0] ?? ''} 的输出最后一行不是 JSON`);
  return value as T;
}
