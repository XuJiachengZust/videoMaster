// 本机 runner：配置、模型环境变量、模型能力、会话隔离、环境变量白名单、信任列表、Host 头检查、托管前端、
// 浏览器令牌、找浏览器。进程内跑，SDK 用 FakeSdk。
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { HookCallback, Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { outsideRules } from '../src/claude-home.ts';
import { BIN_DIRS, configFromEnv, TOKEN_FILE, type Config } from '../src/config.ts';
import { findBrowser } from '../src/fetch/browser.ts';
import { compactThreshold, isAnthropicApi, modelEnv, modelFromEnv, NO_VISION_TEXT, normalizeBaseUrl, parseModel, type ModelConfig } from '../src/model.ts';
import { FakeSdk, makeWorkspace, post, startRunner, testConfig, tmpDir, TOKEN, type Started } from './helpers.ts';

const OTHER: ModelConfig = {
  baseUrl: 'https://api.example.cn/anthropic/v1/',
  apiKey: 'sk-other-123',
  model: 'kimi-k9',
  caps: { vision: false, webSearch: false },
  maxOutputTokens: 32000,
};
const OFFICIAL: ModelConfig = { baseUrl: '', apiKey: 'sk-ant-xyz', model: '', caps: { vision: true, webSearch: true } };

function say(text: string, usage?: Record<string, number>): SDKMessage {
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'a-' + text,
    session_id: 's',
    message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn', ...(usage ? { usage } : {}) },
  } as unknown as SDKMessage;
}

function result(total = 0.01): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 10,
    duration_api_ms: 5,
    num_turns: 1,
    result: '好',
    stop_reason: 'end_turn',
    total_cost_usd: total,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    uuid: 'r',
    session_id: 's',
  } as unknown as SDKMessage;
}

/** 原样发 Host 头的请求（fetch 不让改 Host）。 */
function rawGet(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, any>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** 调 options 里 PreToolUse 的 hook。 */
async function runHook(options: Options, tool: string, input: unknown): Promise<any> {
  const matcher = options.hooks?.PreToolUse?.find((m) => !m.matcher || new RegExp(`^(${m.matcher})$`).test(tool));
  if (!matcher) return {};
  const hook = matcher.hooks[0] as HookCallback;
  return hook(
    { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 't1', session_id: 's', transcript_path: '/x', cwd: '/x' } as never,
    't1',
    { signal: new AbortController().signal },
  );
}

describe('模型环境变量（model.ts）', () => {
  test('规整接口地址：去掉结尾的 / 和 /v1', () => {
    assert.equal(normalizeBaseUrl(' https://api.example.cn/anthropic/v1/ '), 'https://api.example.cn/anthropic');
    assert.equal(normalizeBaseUrl('https://api.example.cn/anthropic//'), 'https://api.example.cn/anthropic');
    assert.equal(normalizeBaseUrl('https://api.example.cn/V1'), 'https://api.example.cn');
    assert.equal(normalizeBaseUrl('https://api.example.cn/v1beta'), 'https://api.example.cn/v1beta');
    assert.equal(normalizeBaseUrl(''), '');
    for (const u of ['', '  ', 'https://api.anthropic.com', 'https://api.anthropic.com/', 'https://API.anthropic.com/v1/']) assert.ok(isAnthropicApi(u), u);
    for (const u of ['http://api.anthropic.com', 'https://api.anthropic.com:8443', 'https://api.anthropic.com/proxy', 'https://api.example.cn']) assert.ok(!isAnthropicApi(u), u);
  });

  test('官方接口：ANTHROPIC_API_KEY，不设 BASE_URL 和 AUTH_TOKEN；三个开关都设', () => {
    assert.deepEqual(modelEnv(OFFICIAL), {
      ANTHROPIC_API_KEY: 'sk-ant-xyz',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
    });
    const e = modelEnv({ ...OFFICIAL, baseUrl: 'https://api.anthropic.com/v1', model: 'claude-x', maxOutputTokens: 64000 });
    assert.equal(e.ANTHROPIC_API_KEY, 'sk-ant-xyz');
    assert.equal(e.ANTHROPIC_BASE_URL, undefined);
    assert.equal(e.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(e.CLAUDE_CODE_MAX_OUTPUT_TOKENS, undefined);
    assert.equal(e.ANTHROPIC_MODEL, 'claude-x');
  });

  test('其他接口：BASE_URL（规整后）+ AUTH_TOKEN，不设 API_KEY；关实验 beta、超时、输出上限；模型名设五个变量', () => {
    assert.deepEqual(modelEnv(OTHER), {
      ANTHROPIC_BASE_URL: 'https://api.example.cn/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'sk-other-123',
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
      API_TIMEOUT_MS: '600000',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
      ANTHROPIC_MODEL: 'kimi-k9',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'kimi-k9',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'kimi-k9',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'kimi-k9',
      CLAUDE_CODE_SUBAGENT_MODEL: 'kimi-k9',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
    });
    const noName = modelEnv({ ...OTHER, model: '', maxOutputTokens: undefined });
    assert.equal(noName.ANTHROPIC_MODEL, undefined);
    assert.equal(noName.CLAUDE_CODE_MAX_OUTPUT_TOKENS, undefined);
  });

  test('压缩阈值：设了用设的，没设时官方 150000、别的接口 100000', () => {
    assert.equal(compactThreshold(null, null), 150_000);
    assert.equal(compactThreshold(null, OFFICIAL), 150_000);
    assert.equal(compactThreshold(null, OTHER), 100_000);
    assert.equal(compactThreshold(0, OTHER), 0);
    assert.equal(compactThreshold(200_000, OTHER), 200_000);
  });

  test('环境变量模式的模型设置；校验', () => {
    assert.equal(modelFromEnv({}), null);
    assert.deepEqual(modelFromEnv({ VC_MODEL_BASE_URL: 'https://api.example.cn', VC_MODEL_API_KEY: 'k', VC_MODEL_NAME: 'm' }), {
      baseUrl: 'https://api.example.cn',
      apiKey: 'k',
      model: 'm',
      caps: { vision: false, webSearch: false },
    });
    assert.deepEqual(modelFromEnv({ VC_MODEL_API_KEY: 'k', VC_MODEL_WEB_SEARCH: '0' })!.caps, { vision: true, webSearch: false });
    assert.deepEqual(modelFromEnv({ VC_MODEL_BASE_URL: 'https://x.cn', VC_MODEL_VISION: '1' })!.caps, { vision: true, webSearch: false });
    assert.throws(() => modelFromEnv({ VC_MODEL_VISION: 'yes' }), /只能是 0 或 1/);
    assert.equal(parseModel(null), null);
    assert.throws(() => parseModel({ baseUrl: '', apiKey: '', model: '' }), /caps/);
    assert.throws(() => parseModel({ ...OTHER, baseUrl: 'ftp://x' }), /baseUrl/);
    assert.throws(() => parseModel({ ...OTHER, maxOutputTokens: -1 }), /maxOutputTokens/);
    assert.deepEqual(parseModel({ ...OTHER, proxy: ' http://127.0.0.1:3128 ' })!.proxy, 'http://127.0.0.1:3128');
  });
});

describe('配置', () => {
  test('环境变量：端口缺省 18787、HOST 缺省 127.0.0.1、模型、VC_WEB_DIST；没设 CLAUDE_CONFIG_DIR 时不算显式；PATH 前面加上仓库里的命令目录', () => {
    const { ws, cleanup } = makeWorkspace();
    try {
      const c = configFromEnv({ RUNNER_TOKEN: 't', VC_WORKSPACE: ws, HOME: '/h', PATH: '/usr/bin', VC_WEB_DIST: 'dist' });
      assert.deepEqual([c.host, c.port, c.compactTokens, c.model, c.claudeConfigExplicit, c.token], ['127.0.0.1', 18787, null, null, false, 't']);
      assert.ok(c.webDist?.endsWith('/dist'));
      assert.deepEqual(c.env.PATH, [...BIN_DIRS, '/usr/bin'].join(':'));
      const d = configFromEnv({ RUNNER_TOKEN: 't', PORT: '9', CLAUDE_CONFIG_DIR: '/cfg', VC_MODEL_API_KEY: 'k', VC_PERMISSION_MODE: 'bypassPermissions', PATH: BIN_DIRS[0] }, ws);
      assert.deepEqual([d.port, d.claudeConfigDir, d.claudeConfigExplicit], [9, '/cfg', true]);
      assert.equal(d.model?.apiKey, 'k');
      assert.equal(d.permissionMode, 'bypassPermissions');
      assert.equal(d.env.PATH, [BIN_DIRS[1], BIN_DIRS[0]].join(':'), '已经有的不重复加');
      assert.throws(() => configFromEnv({ RUNNER_TOKEN: 't' }), /没指定工作区/);
      assert.throws(() => configFromEnv({ RUNNER_TOKEN: 't', VC_WORKSPACE: join(ws, 'nope') }), /工作区不存在/);
      assert.throws(() => configFromEnv({ RUNNER_TOKEN: 't', VC_WORKSPACE: ws, PORT: '70000' }), /端口/);
    } finally {
      cleanup();
    }
  });

  test('没设 RUNNER_TOKEN：生成令牌存进工作区 .video-core/web-token（只有自己能读），重启后照旧用它', () => {
    const { ws, cleanup } = makeWorkspace();
    try {
      const a = configFromEnv({ VC_WORKSPACE: ws });
      assert.ok(a.token.length >= 16);
      const file = join(ws, TOKEN_FILE);
      assert.equal(readFileSync(file, 'utf8').trim(), a.token);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(configFromEnv({ VC_WORKSPACE: ws }).token, a.token);
      assert.equal(configFromEnv({ VC_WORKSPACE: ws, RUNNER_TOKEN: 'given' }).token, 'given');
    } finally {
      cleanup();
    }
  });
});

describe('会话：隔离、白名单、模型、能力', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let sdk: FakeSdk;
  let r: Started | null = null;
  const SHELL = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/kehu',
    LANG: 'zh_CN.UTF-8',
    LC_ALL: 'zh_CN.UTF-8',
    TMPDIR: '/tmp/x',
    TEARDOWN_WHISPER_MODEL: '/m/ggml.bin',
    npm_config_registry: 'https://registry.npmmirror.com',
    VC_FETCH_DAILY_LIMIT: '5',
    RUNNER_TOKEN: 'runner-token-secret',
    VC_DATABASE_URL: 'postgres://u:p@h/db',
    VC_DEVICE_TOKEN: 'device-secret',
    VC_CLAUDE_PROXY: '',
    AWS_SECRET_ACCESS_KEY: 'aws',
    GITHUB_TOKEN: 'gh',
    HTTPS_PROXY: 'http://shell:1',
    ANTHROPIC_API_KEY: 'shell-anthropic-key',
    CLAUDE_CODE_OAUTH_TOKEN: 'shell-oauth',
  };

  async function boot(extra: Partial<Config> = {}): Promise<Started> {
    if (r) await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir, { env: { ...SHELL }, ...extra }), { query: sdk.query });
    return r;
  }
  async function turn(text = '你好', steps: unknown[] = [say('好'), result()]): Promise<{ id: string; options: Options }> {
    const { id } = await r!.json('/api/sessions', { method: 'POST' });
    sdk.push(...(steps as SDKMessage[]));
    const res = await r!.api(`/api/sessions/${id}/messages`, post({ text }));
    assert.equal(res.status, 202, await res.clone().text());
    await r!.runner.sessions.idle();
    return { id, options: sdk.calls.at(-1)!.options };
  }

  beforeEach(() => {
    env = makeWorkspace();
    sdk = new FakeSdk();
    mkdirSync(join(env.ws, '.claude'), { recursive: true });
    writeFileSync(join(env.ws, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Bash(vc:*)'] } }));
  });
  afterEach(async () => {
    if (r) await r.close();
    r = null;
    env.cleanup();
  });

  test('开发（没有模型设置）：不加载 user 设置，环境按白名单拼（照旧带本机登录变量），CLAUDE_CONFIG_DIR 显式写，settings 合并放行清单和 skipWebFetchPreflight', async () => {
    await boot();
    const { options } = await turn();
    assert.deepEqual(options.settingSources, ['project', 'local']);
    assert.deepEqual(options.settings, {
      permissions: { allow: ['Bash(vc:*)'] },
      skipWebFetchPreflight: true,
      claudeMdExcludes: outsideRules(env.ws),
      autoMemoryEnabled: false,
      disableClaudeAiConnectors: true,
    });
    assert.deepEqual(options.systemPrompt, { type: 'preset', preset: 'claude_code', snapshot: false });
    assert.equal(options.model, undefined);
    assert.equal(options.disallowedTools, undefined);
    assert.equal(options.hooks, undefined);
    const e = options.env!;
    for (const k of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TEARDOWN_WHISPER_MODEL', 'npm_config_registry', 'VC_FETCH_DAILY_LIMIT']) assert.equal(e[k], (SHELL as any)[k], k);
    assert.equal(e.CLAUDE_CONFIG_DIR, env.claudeDir);
    assert.deepEqual([e.OPS_NO_OPEN, e.VC_WORKSPACE], ['1', env.ws]);
    for (const k of ['RUNNER_TOKEN', 'VC_DATABASE_URL', 'VC_DEVICE_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'HTTPS_PROXY', 'VC_CLAUDE_PROXY']) assert.equal(e[k], undefined, k);
    // 环境变量模式、没设 VC_MODEL_*：和原来一样，本机登录变量原样给 claude
    assert.deepEqual([e.ANTHROPIC_API_KEY, e.CLAUDE_CODE_OAUTH_TOKEN], ['shell-anthropic-key', 'shell-oauth']);
    assert.ok(!Object.values(e).includes(TOKEN), '不带 runner 令牌');
  });

  test('没设 CLAUDE_CONFIG_DIR（用 ~/.claude）时不写进 claude 的环境，也不写信任列表', async () => {
    await boot({ claudeConfigExplicit: false });
    const { options } = await turn();
    assert.equal(options.env!.CLAUDE_CONFIG_DIR, undefined);
    assert.throws(() => readFileSync(join(env.claudeDir, '.claude.json')));
  });

  test('第三方接口、看不了图、不能搜索：AUTH_TOKEN、模型名、禁 WebSearch、拦读图、[模型能力]；不带令牌和本机登录变量', async () => {
    await boot({ model: OTHER, compactTokens: null });
    const { options } = await turn();
    const e = options.env!;
    assert.equal(e.ANTHROPIC_BASE_URL, 'https://api.example.cn/anthropic');
    assert.equal(e.ANTHROPIC_AUTH_TOKEN, 'sk-other-123');
    assert.equal(e.ANTHROPIC_API_KEY, undefined, '第三方接口不设 API_KEY，shell 里的也不带');
    assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(e.ANTHROPIC_MODEL, 'kimi-k9');
    assert.equal(e.CLAUDE_CONFIG_DIR, env.claudeDir);
    assert.ok(!Object.values(e).some((v) => v === TOKEN || v === 'runner-token-secret'));
    assert.equal(options.model, 'kimi-k9');
    assert.deepEqual(options.disallowedTools, ['WebSearch']);
    const sp = options.systemPrompt as { type: string; preset: string; append?: string };
    assert.equal(sp.preset, 'claude_code');
    assert.match(sp.append!, /^\[模型能力\]/);
    assert.match(sp.append!, /看图：不能/);
    assert.match(sp.append!, /联网搜索：不能/);
    // 读图片被拦（大小写都认），读别的、别的工具放行
    for (const file of ['/w/data/a.png', '/w/a.JPG', 'b.jpeg', 'c.webp', 'd.gif']) {
      const out = await runHook(options, 'Read', { file_path: file });
      assert.deepEqual(out.hookSpecificOutput, { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: NO_VISION_TEXT }, file);
    }
    assert.deepEqual(await runHook(options, 'Read', { file_path: '/w/script.md' }), {});
    assert.deepEqual(await runHook(options, 'Read', { file_path: '/w/png.txt' }), {});
    assert.deepEqual(await runHook(options, 'Bash', { command: 'ffprobe a.png' }), {});
  });

  test('官方接口、能看图能搜索：API_KEY，不禁工具、不加 hook、不加[模型能力]', async () => {
    await boot({ model: OFFICIAL });
    const { options } = await turn();
    assert.equal(options.env!.ANTHROPIC_API_KEY, 'sk-ant-xyz');
    assert.equal(options.env!.ANTHROPIC_BASE_URL, undefined);
    assert.equal(options.model, undefined);
    assert.equal(options.disallowedTools, undefined);
    assert.equal(options.hooks, undefined);
    assert.deepEqual(options.systemPrompt, { type: 'preset', preset: 'claude_code', snapshot: false });
  });

  test('模型设置里的代理只给 claude（同 VC_CLAUDE_PROXY）', async () => {
    await boot({ model: { ...OFFICIAL, proxy: 'http://127.0.0.1:3128' } });
    const { options } = await turn();
    assert.deepEqual([options.env!.HTTPS_PROXY, options.env!.HTTP_PROXY, options.env!.NO_PROXY], ['http://127.0.0.1:3128', 'http://127.0.0.1:3128', 'localhost,127.0.0.1']);
    assert.match(options.env!.CLAUDE_ENV_FILE!, /no-proxy\.sh$/);
  });

  test('第三方接口时压缩阈值缺省 100000；设了 VC_COMPACT_TOKENS 按设的', async () => {
    const big = say('好', { input_tokens: 20_000, cache_read_input_tokens: 100_000 });
    await boot({ model: OTHER, compactTokens: null });
    await turn('一', [big, result()]);
    await r!.runner.sessions.idle();
    assert.equal(sdk.calls.length, 2);
    assert.match(sdk.calls[1].prompt, /^\/compact /);
    assert.equal(sdk.calls[1].options.model, 'kimi-k9', '压缩也用当前的模型');

    sdk.calls = [];
    await boot({ model: OFFICIAL, compactTokens: null });
    await turn('一', [big, result()]);
    await r!.runner.sessions.idle();
    assert.equal(sdk.calls.length, 1, '官方接口 120000 还不到 150000');

    sdk.calls = [];
    await boot({ model: OTHER, compactTokens: 0 });
    await turn('一', [big, result()]);
    await r!.runner.sessions.idle();
    assert.equal(sdk.calls.length, 1);
  });
});

describe('只看工作区自己的规则（claude-home.ts）', () => {
  test('工作区以外每一层父目录的 CLAUDE.md、CLAUDE.local.md、.claude/CLAUDE.md、.claude/rules 都排除；工作区自己的不排除；特殊字符转义', () => {
    const ex = outsideRules('/Users/li/code/video-core/var/desktop/workspace');
    for (const p of ['/Users/li/code/video-core/CLAUDE.md', '/Users/li/code/video-core/.claude/CLAUDE.md', '/Users/li/code/video-core/.claude/rules/**', '/Users/li/CLAUDE.local.md', '/CLAUDE.md']) {
      assert.ok(ex.includes(p), p);
    }
    assert.ok(!ex.some((p) => p.startsWith('/Users/li/code/video-core/var/desktop/workspace/')), '工作区自己的不排除');
    assert.ok(outsideRules('/Users/li/项目 (1)/[ws]/工作区').includes('/Users/li/项目 \\(1\\)/\\[ws\\]/CLAUDE.md'));
  });
});

describe('信任列表（claude-home.ts）', () => {
  test('启动时写进 <配置目录>/.claude.json：保留原有内容；已经信任过不重写；文件坏了不覆盖', async () => {
    const env = makeWorkspace();
    try {
      const file = join(env.claudeDir, '.claude.json');
      writeFileSync(file, JSON.stringify({ userID: 'u1', projects: { '/other': { allowedTools: [] } } }));
      let r = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query });
      await r.close();
      const cfg = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(cfg.userID, 'u1');
      assert.equal(cfg.hasCompletedOnboarding, true);
      assert.deepEqual(cfg.projects['/other'], { allowedTools: [] });
      assert.deepEqual(cfg.projects[env.ws], { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true });

      writeFileSync(file, '{坏');
      r = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query });
      await r.close();
      assert.equal(readFileSync(file, 'utf8'), '{坏');
    } finally {
      env.cleanup();
    }
  });

  test('配置目录还不存在时建出来', async () => {
    const env = makeWorkspace();
    try {
      const dir = join(env.claudeDir, 'fresh');
      const r = await startRunner(testConfig(env.ws, dir), { query: new FakeSdk().query });
      await r.close();
      assert.equal(JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')).projects[env.ws].hasTrustDialogAccepted, true);
    } finally {
      env.cleanup();
    }
  });
});

describe('HTTP：Host 头、托管前端、浏览器令牌', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let r: Started;
  let port: number;
  let dist: string;

  async function boot(extra: Partial<Config> = {}) {
    if (r) await r.close();
    r = await startRunner(testConfig(env.ws, env.claudeDir, { webDist: dist, ...extra }), { query: new FakeSdk().query });
    port = Number(new URL(r.url).port);
  }

  beforeEach(async () => {
    env = makeWorkspace();
    const root = tmpDir('vc-web-');
    dist = join(root, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>数字员工</title>');
    writeFileSync(join(dist, 'assets/app-abc123.js'), 'console.log(1)');
    writeFileSync(join(dist, 'favicon.svg'), '<svg/>');
    writeFileSync(join(root, 'secret.txt'), '不该被读到');
    await boot();
  });
  afterEach(async () => {
    await r.close();
    env.cleanup();
  });

  test('Host 头只认 127.0.0.1:<端口> 和 localhost:<端口>，否则 403（/health、静态文件也查）', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    assert.equal((await rawGet(port, '/api/sessions', { ...auth, Host: `127.0.0.1:${port}` })).status, 200);
    assert.equal((await rawGet(port, '/api/sessions', { ...auth, Host: `localhost:${port}` })).status, 200);
    assert.equal((await rawGet(port, '/api/sessions', { ...auth, Host: `LOCALHOST:${port}` })).status, 200);
    for (const host of ['evil.example.com', `evil.example.com:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `0.0.0.0:${port}`, `127.0.0.1.nip.io:${port}`]) {
      for (const path of ['/api/sessions', '/health', '/', '/assets/app-abc123.js']) {
        const res = await rawGet(port, path, { ...auth, Host: host });
        assert.equal(res.status, 403, `${host} ${path}`);
        assert.ok(!res.body.includes('数字员工'));
      }
    }
  });

  test('托管前端：不要令牌；/assets/* 长缓存；页面路径回 index.html；带扩展名找不到 404；出不了 dist', async () => {
    const index = await r.api('/', { auth: false });
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type')!, /text\/html/);
    assert.equal(index.headers.get('cache-control'), 'no-cache');
    assert.match(await index.text(), /数字员工/);
    for (const path of ['/c/abc', '/videos/CNT-0001?panel=video', '/settings/']) {
      const res = await r.api(path, { auth: false });
      assert.equal(res.status, 200, path);
      assert.match(await res.text(), /数字员工/);
    }
    const js = await r.api('/assets/app-abc123.js', { auth: false });
    assert.equal(js.status, 200);
    assert.equal(js.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(js.headers.get('content-type')!, /javascript/);
    assert.equal((await r.api('/favicon.svg', { auth: false })).headers.get('content-type'), 'image/svg+xml');
    assert.equal((await r.api('/assets/missing.js', { auth: false })).status, 404);
    assert.equal((await r.api('/missing.png', { auth: false })).status, 404);
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt']) {
      const res = await rawGet(port, path, { Host: `127.0.0.1:${port}` });
      assert.ok(!res.body.includes('不该被读到'), path);
    }
    assert.equal((await r.api('/', { auth: false, method: 'POST' })).status, 405);
    // /api/* 照旧要令牌
    assert.equal((await r.api('/api/sessions', { auth: false })).status, 401);
    assert.equal((await r.api('/api', { auth: false })).status, 401);
    assert.equal((await r.api('/api/nope')).status, 404);
  });

  test('没设 VC_WEB_DIST 时不托管（其余路径要令牌、404）；dist 里没有 index.html 时 503', async () => {
    await boot({ webDist: null });
    assert.equal((await r.api('/', { auth: false })).status, 401);
    assert.equal((await r.api('/')).status, 404);
    await boot({ webDist: join(dist, 'nope') });
    assert.equal((await r.api('/', { auth: false })).status, 503);
  });

  test('浏览器令牌：打开 /?token=<令牌> 写 HttpOnly cookie 并跳回去掉令牌的地址；之后 /api/* 带 cookie 就行；令牌不对 401', async () => {
    const host = { Host: `127.0.0.1:${port}` };
    const ok = await rawGet(port, `/videos/CNT-0001?token=${TOKEN}&panel=video`, host);
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.location, '/videos/CNT-0001?panel=video');
    const cookie = String(ok.headers['set-cookie']);
    assert.match(cookie, new RegExp(`^vc_token_${port}=`));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    const pair = cookie.split(';')[0];
    assert.equal((await rawGet(port, '/api/sessions', { ...host, Cookie: `other=1; ${pair}` })).status, 200);
    assert.equal((await rawGet(port, '/api/sessions', { ...host, Cookie: `vc_token_${port + 1}=${encodeURIComponent(TOKEN)}` })).status, 401, '别的端口的 cookie 不算');
    assert.equal((await rawGet(port, '/api/sessions', { ...host, Cookie: `vc_token_${port}=wrong` })).status, 401);
    const bad = await rawGet(port, '/?token=wrong', host);
    assert.equal(bad.status, 401);
    assert.ok(!bad.headers['set-cookie']);
    assert.equal((await rawGet(port, '/?token=', host)).status, 401);
  });
});

describe('找浏览器（fetch/browser.ts）', () => {
  test('VC_BROWSER_EXECUTABLE 优先；App 构建时备好的只读缓存里的 Chrome Headless Shell（.exe 名字也认）', () => {
    const root = tmpDir('vc-browser-');
    const exe = join(root, 'my-chrome');
    writeFileSync(exe, '#!/bin/sh\n');
    chmodSync(exe, 0o755);
    assert.equal(findBrowser({ VC_BROWSER_EXECUTABLE: exe }), exe);
    assert.throws(() => findBrowser({ VC_BROWSER_EXECUTABLE: join(root, 'nope') }), /不是可执行文件/);

    const shellDir = join(root, 'ro', 'chrome-headless-shell', '131.0', 'win64', 'chrome-headless-shell-win64');
    mkdirSync(shellDir, { recursive: true });
    const shell = join(shellDir, 'chrome-headless-shell.exe');
    writeFileSync(shell, '');
    chmodSync(shell, 0o755);
    const empty = join(root, 'empty');
    assert.equal(findBrowser({ VC_RENDER_CACHE_READONLY: join(root, 'ro'), HOME: empty, XDG_CACHE_HOME: empty }, 'linux'), shell);
  });
});
