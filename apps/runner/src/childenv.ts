// 子进程的环境变量按白名单拼（docs/mvp.md“环境变量白名单”）：claude 进程和 runner 起的工具（素材处理、知识库导入、
// vc-render 预览）都不继承 runner 的整个环境，runner 令牌、设备令牌、平台库地址这类东西进不去。
// claude 进程另加模型设置（密钥只在这里）、只给它的代理、CLAUDE_CONFIG_DIR；数字员工在 Bash 里跑的命令继承 claude 的环境。
import type { Config } from './config.ts';
import { modelEnv, proxyEnv } from './model.ts';

/** 原样带上的变量。 */
const KEEP = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TZ', 'TEARDOWN_WHISPER_MODEL', 'npm_config_registry', 'PIP_INDEX_URL', 'XDG_CACHE_HOME']);

/** VC_* 里不带的：密钥、令牌、平台库地址，代理（只给 claude，另由 proxyEnv 设），启动用的。 */
const VC_SECRET = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|DATABASE_URL/i;
const VC_SKIP = new Set(['VC_CLAUDE_PROXY']);

/** 没设 VC_MODEL_* 时原样给 claude 的登录变量（API key 或订阅令牌）。 */
const LOGIN = /^(ANTHROPIC_[A-Z_]+|CLAUDE_CODE_OAUTH_TOKEN)$/;

function pick(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const keep =
      KEEP.has(k) ||
      k.startsWith('LC_') ||
      (k.startsWith('VC_') && !VC_SECRET.test(k) && !VC_SKIP.has(k));
    if (keep) out[k] = v;
  }
  // 没有 LANG 时：中文文件名、Python 输出要 UTF-8
  if (!out.LANG && !out.LC_ALL && !out.LC_CTYPE) out.LANG = 'en_US.UTF-8';
  return out;
}

/** runner 起的工具用的环境变量（素材处理、知识库导入、vc-render 预览）。 */
export function toolEnv(config: Config): Record<string, string> {
  return { ...pick(config.env), VC_WORKSPACE: config.workspace };
}

/**
 * claude 进程的环境变量：白名单 + 模型设置（没有模型设置时原样给 ANTHROPIC_*、CLAUDE_CODE_OAUTH_TOKEN）
 * + 只给 claude 的代理 + CLAUDE_CONFIG_DIR（显式设了才写，
 * 没设时 claude 用 ~/.claude 和 ~/.claude.json，本机登录照旧）。
 */
export function claudeEnv(config: Config): Record<string, string> {
  const env = pick(config.env);
  const model = config.model;
  if (model) Object.assign(env, modelEnv(model));
  else {
    for (const [k, v] of Object.entries(config.env)) if (v !== undefined && LOGIN.test(k)) env[k] = v;
  }
  Object.assign(env, proxyEnv(model?.proxy || config.env.VC_CLAUDE_PROXY));
  if (config.claudeConfigExplicit) env.CLAUDE_CONFIG_DIR = config.claudeConfigDir;
  env.OPS_NO_OPEN = '1';
  env.VC_WORKSPACE = config.workspace;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `video-core-runner/${config.version}`;
  return env;
}
