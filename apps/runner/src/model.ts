// 模型设置（docs/mvp.md“模型”）：环境变量 VC_MODEL_* 给的接口地址、密钥、模型名和能力，
// 换成 claude 进程的环境变量和 SDK 选项。都没设时用本机 Claude Code 的登录。
import { fileURLToPath } from 'node:url';
import type { HookCallback, HookCallbackMatcher, HookEvent } from '@anthropic-ai/claude-agent-sdk';

export type ModelCaps = { vision: boolean; webSearch: boolean };

export type ModelConfig = {
  /** 空串 = 官方 Claude。 */
  baseUrl: string;
  apiKey: string;
  /** 空串 = 接口的默认模型。 */
  model: string;
  caps: ModelCaps;
  maxOutputTokens?: number;
  /** 连模型用的代理，只给 claude 进程。 */
  proxy?: string;
};

export const ANTHROPIC_URL = 'https://api.anthropic.com';

/** 压缩阈值缺省值（VC_COMPACT_TOKENS 没设时）：官方接口 150000，别的接口 100000。 */
export const DEFAULT_COMPACT_TOKENS = 150_000;
export const OTHER_API_COMPACT_TOKENS = 100_000;

const NO_PROXY_SHELL = fileURLToPath(new URL('./no-proxy.sh', import.meta.url));

/** 规整接口地址：去掉首尾空白、结尾的 / 和 /v1（客户常照着文档把 /v1 也填上，claude 自己会加）。 */
export function normalizeBaseUrl(url: string): string {
  let s = url.trim().replace(/\/+$/, '');
  if (/\/v1$/i.test(s)) s = s.slice(0, -3).replace(/\/+$/, '');
  return s;
}

/** 接口地址为空或是 https://api.anthropic.com（官方 Claude）。 */
export function isAnthropicApi(baseUrl: string): boolean {
  const s = normalizeBaseUrl(baseUrl);
  if (!s) return true;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname.toLowerCase() === 'api.anthropic.com' && !u.port && (u.pathname === '/' || u.pathname === '');
  } catch {
    return false;
  }
}

/**
 * 只给 claude 进程的代理（同原来的 VC_CLAUDE_PROXY）：作为它的 HTTPS_PROXY／HTTP_PROXY；
 * 数字员工在 Bash 里跑的命令每条先 source no-proxy.sh 去掉，npm、pip、curl 都直连。没给就不设。
 */
export function proxyEnv(proxy: string | null | undefined): Record<string, string> {
  const p = proxy?.trim();
  if (!p) return {};
  return { HTTPS_PROXY: p, HTTP_PROXY: p, NO_PROXY: 'localhost,127.0.0.1', CLAUDE_ENV_FILE: NO_PROXY_SHELL };
}

/** 模型设置对应的 claude 进程环境变量（表见 docs/mvp.md）。代理另由 proxyEnv 给。 */
export function modelEnv(model: ModelConfig): Record<string, string> {
  const env: Record<string, string> = {};
  const base = normalizeBaseUrl(model.baseUrl);
  const key = model.apiKey.trim();
  if (isAnthropicApi(base)) {
    if (key) env.ANTHROPIC_API_KEY = key;
  } else {
    env.ANTHROPIC_BASE_URL = base;
    if (key) env.ANTHROPIC_AUTH_TOKEN = key;
    env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = '1';
    env.API_TIMEOUT_MS = '600000';
    if (model.maxOutputTokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(model.maxOutputTokens);
  }
  const name = model.model.trim();
  if (name) {
    for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) {
      env[k] = name;
    }
  }
  env.DISABLE_AUTOUPDATER = '1';
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  env.DISABLE_TELEMETRY = '1';
  return env;
}

/** 压缩阈值：VC_COMPACT_TOKENS 设了用它；没设时官方接口 150000，别的接口 100000。 */
export function compactThreshold(explicit: number | null, model: ModelConfig | null): number {
  if (explicit !== null) return explicit;
  return model && !isAnthropicApi(model.baseUrl) ? OTHER_API_COMPACT_TOKENS : DEFAULT_COMPACT_TOKENS;
}

// ---------- 模型能力 ----------

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;
export const NO_VISION_TEXT = '当前模型看不了图片，改用 ffprobe 和文字核对';

/** 看不了图时的 PreToolUse hook：拦住 Read 读图片文件（子代理的 Read 也会经过它）。 */
export const denyImageRead: HookCallback = async (input) => {
  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Read') return {};
  const file = (input.tool_input as { file_path?: unknown } | null)?.file_path;
  if (typeof file !== 'string' || !IMAGE_RE.test(file.trim())) return {};
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: NO_VISION_TEXT } };
};

/**
 * 系统提示词末尾的“[模型能力]”一段（工作区 AGENTS.md“模型能力”一节要和它一致）。
 * 两样都能时不加（null），免得改动官方模型的系统提示词。
 */
export function capabilityNote(caps: ModelCaps): string | null {
  if (caps.vision && caps.webSearch) return null;
  const lines = ['[模型能力]'];
  lines.push(
    caps.vision
      ? '- 看图：能。'
      : `- 看图：不能。当前模型看不了图片，不要用 Read 打开 ${IMAGE_EXTENSIONS.join(' ')} 文件（会被拦下）；画面、尺寸、时长用 ffprobe 核对，内容用转写、字幕、抽出来的文字和文件说明核对；要客户看图时给路径，请客户自己看。`,
  );
  lines.push(
    caps.webSearch
      ? '- 联网搜索：能。'
      : '- 联网搜索：不能（没有 WebSearch）。找主题只用知识库（vc knowledge list、vc knowledge text）、客户给的资料和链接；客户给的链接照常用 vc knowledge add 导入或 WebFetch 读。不要说“我去搜一下”。',
  );
  return lines.join('\n');
}

/** 按模型能力要加的 SDK 选项。没有模型设置（用本机 Claude Code 的登录）时什么都不加。 */
export function capabilityOptions(model: ModelConfig | null): {
  model?: string;
  disallowedTools?: string[];
  hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  append?: string;
} {
  if (!model) return {};
  const out: ReturnType<typeof capabilityOptions> = {};
  const name = model.model.trim();
  if (name) out.model = name;
  if (!model.caps.webSearch) out.disallowedTools = ['WebSearch'];
  if (!model.caps.vision) out.hooks = { PreToolUse: [{ matcher: 'Read', hooks: [denyImageRead] }] };
  const note = capabilityNote(model.caps);
  if (note) out.append = note;
  return out;
}

// ---------- 校验 ----------

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** 校验 ModelConfig；null 照原样返回。不对就抛错（中文原因）。 */
export function parseModel(value: unknown): ModelConfig | null {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) throw new Error('model 要是对象或 null');
  const str = (k: string): string => {
    const v = value[k] ?? '';
    if (typeof v !== 'string') throw new Error(`model.${k} 要是字符串`);
    return v;
  };
  const caps = value.caps;
  if (!isObject(caps) || typeof caps.vision !== 'boolean' || typeof caps.webSearch !== 'boolean') {
    throw new Error('model.caps 要是 {vision: boolean, webSearch: boolean}');
  }
  const out: ModelConfig = { baseUrl: str('baseUrl'), apiKey: str('apiKey'), model: str('model'), caps: { vision: caps.vision, webSearch: caps.webSearch } };
  const base = normalizeBaseUrl(out.baseUrl);
  if (base && !/^https?:\/\/[^/\s]+/i.test(base)) throw new Error(`model.baseUrl 不是 http(s) 地址：${out.baseUrl}`);
  if (value.maxOutputTokens !== undefined && value.maxOutputTokens !== null) {
    const n = value.maxOutputTokens;
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) throw new Error('model.maxOutputTokens 要是正整数');
    out.maxOutputTokens = n;
  }
  if (value.proxy !== undefined && value.proxy !== null && value.proxy !== '') {
    if (typeof value.proxy !== 'string') throw new Error('model.proxy 要是字符串');
    out.proxy = value.proxy.trim();
  }
  return out;
}

function flag(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const v = env[name]?.trim();
  if (!v) return fallback;
  if (v === '1') return true;
  if (v === '0') return false;
  throw new Error(`${name} 只能是 0 或 1：${v}`);
}

/**
 * 模型设置：VC_MODEL_BASE_URL、VC_MODEL_API_KEY、VC_MODEL_NAME、VC_MODEL_VISION、
 * VC_MODEL_WEB_SEARCH（0／1）、VC_MODEL_MAX_OUTPUT_TOKENS 都没设时返回 null（用本机 Claude Code 的登录，和原来一样）。
 * 能力缺省：官方接口都能，别的接口都不能（设 1 打开）。
 */
export function modelFromEnv(env: NodeJS.ProcessEnv): ModelConfig | null {
  const names = ['VC_MODEL_BASE_URL', 'VC_MODEL_API_KEY', 'VC_MODEL_NAME', 'VC_MODEL_VISION', 'VC_MODEL_WEB_SEARCH', 'VC_MODEL_MAX_OUTPUT_TOKENS'];
  if (!names.some((k) => env[k]?.trim())) return null;
  const baseUrl = env.VC_MODEL_BASE_URL?.trim() ?? '';
  const official = isAnthropicApi(baseUrl);
  const max = env.VC_MODEL_MAX_OUTPUT_TOKENS?.trim();
  return parseModel({
    baseUrl,
    apiKey: env.VC_MODEL_API_KEY?.trim() ?? '',
    model: env.VC_MODEL_NAME?.trim() ?? '',
    caps: { vision: flag(env, 'VC_MODEL_VISION', official), webSearch: flag(env, 'VC_MODEL_WEB_SEARCH', official) },
    ...(max ? { maxOutputTokens: Number(max) } : {}),
  });
}
