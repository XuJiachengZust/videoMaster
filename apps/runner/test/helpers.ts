// 测试共用：临时工作区、起 runner、可编排的假 SDK query。
import { defaultToolCommands } from '../src/toolcmd.ts';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Config } from '../src/config.ts';
import type { RunnerEvent } from '../src/events.ts';
import type { KnowledgeDeps } from '../src/knowledge/common.ts';
import { createRunner, type Runner, type RunnerDeps } from '../src/server.ts';
import type { QueryFn, QueryHandle } from '../src/sessions.ts';
import { projectDirs } from '../src/transcripts.ts';
import { main as vcMain } from '../src/vc/main.ts';

export const TOKEN = 'test-token-123';
export const FIXTURES = new URL('./fixtures/', import.meta.url).pathname;

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as T;
}

export function tmpDir(prefix = 'vc-runner-'): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function makeWorkspace(): { ws: string; claudeDir: string; cleanup: () => void } {
  const root = tmpDir();
  const ws = join(root, 'ws');
  const claudeDir = join(root, 'claude');
  mkdirSync(join(ws, '.video-core'), { recursive: true });
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  return { ws, claudeDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** 环境变量模式的配置（claudeDir 是单独的临时目录，所以 claudeConfigExplicit 为真：claude 环境里写 CLAUDE_CONFIG_DIR、启动时写信任列表）。 */
export function testConfig(ws: string, claudeDir: string, extra: Partial<Config> = {}): Config {
  return {
    token: TOKEN,
    workspace: ws,
    port: 0,
    host: '127.0.0.1',
    permissionMode: 'acceptEdits',
    compactTokens: 150_000,
    claudeConfigDir: claudeDir,
    claudeConfigExplicit: true,
    claudeExecutable: null,
    tools: defaultToolCommands(),
    version: '0.0.0-test',
    env: { ...process.env },
    model: null,
    webDist: null,
    ...extra,
  };
}

/** 一步：一条消息，或一个“等着”的信号（测试里放行后才继续）。 */
export type Step = SDKMessage | { wait: string } | { throw: string };

export type Call = { prompt: string; options: Options; interrupted: boolean; closed: boolean };

/** 假的 SDK：按脚本吐消息；可以在 wait 处卡住，interrupt 时吐一条中断的 result。 */
export class FakeSdk {
  calls: Call[] = [];
  scripts: Step[][] = [];
  private gates = new Map<string, () => void>();
  private waiting = new Map<string, Promise<void>>();

  /** 下一次 query 用的脚本（依次取，取完了用空脚本）。 */
  push(...steps: Step[]): this {
    this.scripts.push(steps);
    return this;
  }

  release(name: string): void {
    this.gate(name);
    this.gates.get(name)?.();
  }

  private gate(name: string): Promise<void> {
    let p = this.waiting.get(name);
    if (!p) {
      p = new Promise<void>((resolve) => this.gates.set(name, resolve));
      this.waiting.set(name, p);
    }
    return p;
  }

  query: QueryFn = (params) => {
    const call: Call = { prompt: params.prompt, options: params.options ?? {}, interrupted: false, closed: false };
    this.calls.push(call);
    const steps = this.scripts.shift() ?? [];
    let wake: (() => void) | null = null;
    const self = this;
    async function* gen(): AsyncGenerator<SDKMessage> {
      for (const step of steps) {
        if (call.closed) throw new Error('aborted');
        if ('wait' in step) {
          await Promise.race([self.gate(step.wait), new Promise<void>((r) => (wake = r))]);
          if (call.closed) throw new Error('aborted');
          if (call.interrupted) {
            yield interruptedResult();
            return;
          }
          continue;
        }
        if ('throw' in step) throw new Error(step.throw);
        yield step;
      }
    }
    const handle = gen() as QueryHandle & AsyncGenerator<SDKMessage>;
    handle.interrupt = async () => {
      call.interrupted = true;
      wake?.();
    };
    handle.close = () => {
      call.closed = true;
      wake?.();
    };
    return handle;
  };
}

function interruptedResult(): SDKMessage {
  return {
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    duration_ms: 10,
    duration_api_ms: 5,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0.001,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    errors: ['Request was aborted'],
    uuid: 'r-int',
    session_id: 's',
  } as unknown as SDKMessage;
}

export type Started = {
  runner: Runner;
  url: string;
  api: (path: string, init?: RequestInit & { auth?: boolean }) => Promise<Response>;
  json: <T = any>(path: string, init?: RequestInit) => Promise<T>;
  close: () => Promise<void>;
};

export async function startRunner(config: Config, deps: RunnerDeps = {}): Promise<Started> {
  const runner = createRunner(config, { pollMs: 50, ...deps });
  const port = await runner.listen();
  const url = `http://127.0.0.1:${port}`;
  const api = (path: string, init: RequestInit & { auth?: boolean } = {}) => {
    const headers = new Headers(init.headers);
    if (init.auth !== false) headers.set('Authorization', `Bearer ${TOKEN}`);
    return fetch(url + path, { ...init, headers });
  };
  const json = async <T = any>(path: string, init?: RequestInit): Promise<T> => {
    const res = await api(path, init);
    const body = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
    return body as T;
  };
  return { runner, url, api, json, close: () => runner.close() };
}

export const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** 读 SSE，收到满足条件的事件就返回已收到的全部事件。 */
export async function readSse(
  url: string,
  until: (events: RunnerEvent[]) => boolean,
  opts: { timeoutMs?: number; headers?: Record<string, string>; onOpen?: () => void } = {},
): Promise<RunnerEvent[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 5000);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}`, ...opts.headers }, signal: ctrl.signal });
  if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
  opts.onOpen?.();
  const events: RunnerEvent[] = [];
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => l.slice(6))
          .join('\n');
        if (data) events.push(JSON.parse(data));
      }
      if (until(events)) break;
    }
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  return events;
}

export async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 20));
  }
}
export const FEISHU_ID = '22222222-2222-4222-8222-222222222222';

/** 把夹具会话文件放到 Claude Code 给这个工作区用的目录里。 */
export function placeFeishuFixture(ws: string, claudeDir: string, id = FEISHU_ID, cwd = ws): string {
  const dir = projectDirs(claudeDir, ws)[0];
  mkdirSync(dir, { recursive: true });
  const text = readFileSync(join(FIXTURES, 'feishu-session.jsonl'), 'utf8').replaceAll('__WS__', cwd).replaceAll(FEISHU_ID, id);
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, text);
  return file;
}


export const VC_BIN = new URL('../bin/vc', import.meta.url).pathname;

export type VcResult = { code: number; stdout: string; stderr: string; json: any };

function lastJson(stdout: string): any {
  const last = stdout.trimEnd().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(last);
  } catch {
    return undefined;
  }
}

/** 进程内跑一条 vc 命令（快）；要验证 bin/vc 包装和多进程时用 vcBin。 */
export function vc(ws: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string } = {}): VcResult {
  let stdout = '';
  let stderr = '';
  const code = vcMain(args, {
    cwd: opts.cwd ?? ws,
    env: { ...process.env, VC_WORKSPACE: ws, ...opts.env },
    out: (t) => (stdout += t),
    err: (t) => (stderr += t),
    stdin: () => opts.stdin ?? '',
  });
  if (typeof code !== 'number') throw new Error('这条命令是异步的，用 vcAsync');
  return { code, stdout, stderr, json: lastJson(stdout) };
}

/** 进程内跑异步命令（vc fetch、vc knowledge add）；knowledge 是知识库联网的地方（测试注入假的）。 */
export async function vcAsync(ws: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; knowledge?: KnowledgeDeps } = {}): Promise<VcResult> {
  let stdout = '';
  let stderr = '';
  const code = await vcMain(args, {
    cwd: opts.cwd ?? ws,
    env: { ...process.env, VC_WORKSPACE: ws, ...opts.env },
    out: (t) => (stdout += t),
    err: (t) => (stderr += t),
    knowledge: opts.knowledge,
  });
  return { code, stdout, stderr, json: lastJson(stdout) };
}

/** 进程内跑，失败就抛（测试准备数据用）。 */
export function vcOk(ws: string, ...args: string[]): any {
  const out = vc(ws, args);
  if (out.code !== 0) throw new Error(`vc ${args.join(' ')} 失败（${out.code}）：${out.stderr}`);
  return out.json;
}

/** 真起一个子进程跑 bin/vc。 */
export function vcBin(args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<VcResult> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...opts.env };
    if (!opts.env?.VC_WORKSPACE) delete env.VC_WORKSPACE;
    const child = spawn(VC_BIN, args, { cwd: opts.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr, json: lastJson(stdout) }));
  });
}

/** 假的 vc teardown（test/fixtures/fake-teardown.ts）：config.tools.teardown 换成它。 */
export const FAKE_TEARDOWN = [process.execPath, '--disable-warning=ExperimentalWarning', new URL('./fixtures/fake-teardown.ts', import.meta.url).pathname];
