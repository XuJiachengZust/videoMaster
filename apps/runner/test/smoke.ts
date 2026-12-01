// 冒烟：真建一个工作区、起 runner、走本机 Claude Code 登录真发一条很短的消息。
// 用的是订阅额度，跑一次就行。npm run smoke [-- --record]
// --record：把这次 SDK 吐出来的原始消息（去掉本机路径）存成 test/fixtures/sdk-smoke.json，给单测回放。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { query as sdkQuery, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { DEFAULT_COMPACT_TOKENS, VERSION, type Config } from '../src/config.ts';
import { defaultToolCommands } from '../src/toolcmd.ts';
import type { RunnerEvent } from '../src/events.ts';
import { createRunner } from '../src/server.ts';
import type { QueryFn } from '../src/sessions.ts';
import { projectDirs, readEntries, transcriptPath } from '../src/transcripts.ts';
import { readJsonl } from '../src/util.ts';
import { initWorkspace } from '../src/tools/workspace.ts';

const REPO = new URL('../../../', import.meta.url).pathname;
const record = process.argv.includes('--record');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'vc-smoke-')));
const ws = join(root, 'ws');
initWorkspace(ws, { env: { ...process.env, VC_TEMPLATE_DIR: '' }, cwd: REPO });

const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const projectDir = projectDirs(claudeConfigDir, ws)[0];
const hadProjectDir = existsSync(projectDir);
const token = randomBytes(16).toString('hex');
const config: Config = {
  token,
  workspace: ws,
  port: 0,
  host: '127.0.0.1',
  permissionMode: (process.env.VC_PERMISSION_MODE as Config['permissionMode']) || 'acceptEdits',
  compactTokens: DEFAULT_COMPACT_TOKENS,
  claudeConfigDir,
  // 走本机 Claude Code 的登录：没设 CLAUDE_CONFIG_DIR 时不写进 claude 的环境，也不去改 ~/.claude.json
  claudeConfigExplicit: Boolean(process.env.CLAUDE_CONFIG_DIR),
  claudeExecutable: process.env.VC_CLAUDE_EXECUTABLE || null,
  tools: defaultToolCommands(),
  version: VERSION,
  env: process.env,
  model: null,
  webDist: null,
};

// 包一层真的 query，把原始消息记下来
const raw: SDKMessage[] = [];
const recording: QueryFn = (params) => {
  const q = sdkQuery(params);
  return {
    async *[Symbol.asyncIterator]() {
      for await (const m of q) {
        raw.push(m);
        yield m;
      }
    },
    interrupt: () => q.interrupt(),
    close: () => q.close(),
  };
};

const runner = createRunner(config, { query: recording });
const port = await runner.listen();
const base = `http://127.0.0.1:${port}`;
const auth = { Authorization: `Bearer ${token}` };
let failed = false;

try {
  const { id } = (await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: auth })).json()) as { id: string };
  console.log(`[smoke] 会话 ${id}`);

  // 先连上 SSE，再发消息
  const events: RunnerEvent[] = [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 240_000);
  const sse = await fetch(`${base}/api/sessions/${id}/stream`, { headers: auth, signal: ctrl.signal });
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of sse.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const data = buf
          .slice(0, i)
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => l.slice(6))
          .join('\n');
        buf = buf.slice(i + 2);
        if (!data) continue;
        const e = JSON.parse(data) as RunnerEvent;
        events.push(e);
        console.log(`[smoke] 事件 ${JSON.stringify(e)}`);
        if (e.kind === 'turn_end') return;
      }
    }
  })();

  const started = Date.now();
  const res = await fetch(`${base}/api/sessions/${id}/messages`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '只回复：好', mode: 'boss' }),
  });
  assert.equal(res.status, 202, '发消息应返回 202');
  await reading.finally(() => {
    clearTimeout(timer);
    ctrl.abort();
  });
  await runner.sessions.idle(30_000);

  const kinds = events.map((e) => e.kind);
  const assistant = events.filter((e) => e.kind === 'assistant') as Extract<RunnerEvent, { kind: 'assistant' }>[];
  const end = events.find((e) => e.kind === 'turn_end') as Extract<RunnerEvent, { kind: 'turn_end' }>;
  assert.ok(kinds.includes('user'), '要有 user 事件');
  assert.ok(assistant.length > 0, '要有 assistant 事件');
  assert.ok(end, '要有 turn_end 事件');
  assert.equal(typeof end.costUsd, 'number', 'turn_end 要有 costUsd');
  assert.ok((end.costUsd ?? 0) > 0, 'costUsd 要大于 0');
  assert.equal(end.lastAssistantSeq, assistant.at(-1)!.seq);

  const init = raw.find((m) => m.type === 'system' && m.subtype === 'init') as Extract<SDKMessage, { subtype: 'init' }> | undefined;
  assert.ok(init, 'SDK 要给 init 消息');
  assert.equal(init.session_id, id, 'Claude 会话 id 就是网页会话 id（新会话用 sessionId 指定）');
  const transcript = transcriptPath(claudeConfigDir, ws, id);
  assert.ok(transcript, `会话文件应在 ${projectDir}`);
  const entries = readEntries(transcript).entries.map((e) => e.obj);
  const stopHook = entries.some((e) => e.type === 'system' && e.subtype === 'stop_hook_summary');

  const list = (await (await fetch(`${base}/api/sessions`, { headers: auth })).json()) as { id: string; source: string; running: boolean }[];
  assert.deepEqual(
    list.map((s) => [s.id, s.source, s.running]),
    [[id, 'web', false]],
    '自己的会话文件不能再被当成飞书会话列出来',
  );
  const usage = runner.db.all<{ kind: string; cost_usd: number | null }>('SELECT kind, cost_usd FROM usage');
  assert.equal(usage.length, 1);
  assert.equal(usage[0].cost_usd, end.costUsd);
  const stored = readJsonl<RunnerEvent>(join(ws, '.video-core/sessions', `${id}.jsonl`));
  assert.deepEqual(stored, events, 'SSE 收到的和落盘的一致');

  console.log('\n[smoke] 通过');
  console.log(
    JSON.stringify(
      {
        sessionId: id,
        kinds,
        reply: assistant.map((a) => a.text),
        costUsd: end.costUsd,
        durationMs: end.durationMs,
        wallMs: Date.now() - started,
        ok: end.ok,
        denials: end.denials,
        claudeCodeVersion: init?.claude_code_version,
        model: init?.model,
        permissionMode: init?.permissionMode,
        apiKeySource: init?.apiKeySource,
        skills: init?.skills?.length,
        stopHookRan: stopHook,
        sdkMessageTypes: raw.map((m) => (m.type === 'system' ? `system/${m.subtype}` : m.type)),
      },
      null,
      2,
    ),
  );

  if (record) {
    const sanitized = raw.map((m) => {
      if (m.type === 'system' && m.subtype === 'init') {
        const { type, subtype, session_id, uuid, model, permissionMode, apiKeySource, claude_code_version, output_style } = m;
        return { type, subtype, session_id, uuid, model, permissionMode, apiKeySource, claude_code_version, output_style, cwd: '/ws', tools: [], mcp_servers: [], slash_commands: [], skills: [], plugins: [] };
      }
      return JSON.parse(JSON.stringify(m).split(ws).join('/ws').split(homedir()).join('~'));
    });
    const out = new URL('./fixtures/sdk-smoke.json', import.meta.url).pathname;
    writeFileSync(out, JSON.stringify(sanitized, null, 2) + '\n');
    console.log(`[smoke] 原始消息已存到 ${out}`);
  }
} catch (err) {
  failed = true;
  console.error('[smoke] 失败：', err);
  console.error('[smoke] 原始消息：', JSON.stringify(raw, null, 2).slice(0, 4000));
} finally {
  await runner.close();
  rmSync(root, { recursive: true, force: true });
  // 冒烟在 Claude Code 的会话目录里留下的临时会话一并清掉（本来就没有这个目录时才删）
  if (!hadProjectDir && existsSync(projectDir)) rmSync(projectDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
