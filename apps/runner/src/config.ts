// 配置：都从环境变量来（configFromEnv），工作区也可以由命令行第一个参数给（main.ts）。见 README。
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultToolCommands, type ToolCommands } from './toolcmd.ts';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { modelFromEnv, type ModelConfig } from './model.ts';

export { DEFAULT_COMPACT_TOKENS } from './model.ts';

export type Config = {
  token: string;
  /** 工作区根目录（已解析成真实路径，Claude Code 按真实路径给会话目录编码）。 */
  workspace: string;
  port: number;
  host: string;
  permissionMode: PermissionMode;
  /**
   * 一轮最后一次调用的上下文到这么多 token 就在后台压缩（docs/mvp.md“会话压缩”）；0 不按大小压。
   * null：没设 VC_COMPACT_TOKENS，按模型取缺省（官方 150000，别的接口 100000，见 model.ts compactThreshold）。
   */
  compactTokens: number | null;
  /** Claude Code 配置目录，会话文件在它的 projects/ 下。 */
  claudeConfigDir: string;
  /**
   * claude 进程的环境变量里显式写 CLAUDE_CONFIG_DIR、启动时把工作区写进 <配置目录>/.claude.json 的信任列表：
   * 设了 CLAUDE_CONFIG_DIR 才是（没设时 claude 用 ~/.claude，本机登录照旧，不去改 ~/.claude.json）。
   */
  claudeConfigExplicit: boolean;
  /** 指定 Claude Code 可执行文件；不设就用 SDK 自带的。 */
  claudeExecutable: string | null;
  /** runner 自己调的工具（vc teardown、vc extract-text）的命令行前缀。 */
  tools: ToolCommands;
  version: string;
  /** runner 自己的环境变量；子进程（claude、素材处理）按白名单从里面挑（childenv.ts），不整个传。 */
  env: NodeJS.ProcessEnv;
  /** 模型设置（VC_MODEL_*）。null：用本机 Claude Code 的登录。 */
  model: ModelConfig | null;
  /** 前端构建产物目录（VC_WEB_DIST）；null 不托管。 */
  webDist: string | null;
};

/** 缺省监听的端口。 */
export const DEFAULT_PORT = 18787;

/** 仓库根目录（apps/runner/src 往上三层）。 */
export const REPO = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
/** 数字员工要用的命令（vc、vc-render、vc-studio）所在目录，启动时加到 PATH 前面。 */
export const BIN_DIRS = [join(REPO, 'apps/runner/bin'), join(REPO, 'packages/remotion-kit/bin')];
/** 前端构建产物的缺省位置。 */
export const DEFAULT_WEB_DIST = join(REPO, 'apps/web/dist');
/** 浏览器访问令牌存在工作区里（RUNNER_TOKEN 没设时），重启后链接照旧能用。 */
export const TOKEN_FILE = '.video-core/web-token';

const MODES: PermissionMode[] = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'];

export const VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;
  } catch {
    return '0.0.0';
  }
})();

export function realWorkspace(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function checkWorkspace(path: string): string {
  const workspace = realWorkspace(path);
  if (!existsSync(workspace) || !statSync(workspace).isDirectory()) throw new Error(`工作区不存在：${workspace}`);
  return workspace;
}

function checkPort(value: unknown, raw: unknown): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`端口不对：${raw}`);
  return port;
}

/** PATH 前面加上仓库里的命令目录（已经有的不重复加）。 */
export function withBinPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const parts = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const add = BIN_DIRS.filter((d) => !parts.includes(d));
  return add.length ? { ...env, PATH: [...add, ...parts].join(delimiter) } : env;
}

/** 令牌：RUNNER_TOKEN；没设就读工作区里的 .video-core/web-token，没有就生成一个存进去（只有自己能读）。 */
export function workspaceToken(workspace: string, env: NodeJS.ProcessEnv): string {
  const given = env.RUNNER_TOKEN?.trim();
  if (given) return given;
  const file = join(workspace, TOKEN_FILE);
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved.length >= 16) return saved;
  } catch {
    // 没有就生成
  }
  const token = randomBytes(24).toString('base64url');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, token + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/** 从环境变量读的几项。 */
function common(env: NodeJS.ProcessEnv) {
  const mode = (env.VC_PERMISSION_MODE?.trim() || 'acceptEdits') as PermissionMode;
  if (!MODES.includes(mode)) throw new Error(`VC_PERMISSION_MODE 不认识：${mode}`);
  const compact = env.VC_COMPACT_TOKENS?.trim();
  const compactTokens = compact ? Number(compact) : null;
  if (compactTokens !== null && (!Number.isInteger(compactTokens) || compactTokens < 0)) throw new Error(`VC_COMPACT_TOKENS 不是非负整数：${compact}`);
  const dist = env.VC_WEB_DIST?.trim();
  return {
    permissionMode: mode,
    compactTokens,
    webDist: dist ? resolve(dist) : existsSync(join(DEFAULT_WEB_DIST, 'index.html')) ? DEFAULT_WEB_DIST : null,
    claudeExecutable: env.VC_CLAUDE_EXECUTABLE || null,
    tools: defaultToolCommands(),
    version: VERSION,
    env,
  };
}

/** 读配置。工作区：参数 workspace（命令行给的）> VC_WORKSPACE。 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env, workspace?: string): Config {
  const dir = workspace || env.VC_WORKSPACE?.trim();
  if (!dir) throw new Error('没指定工作区：node src/main.ts <工作区目录>，或设 VC_WORKSPACE');
  const ws = checkWorkspace(dir);
  const claudeDir = env.CLAUDE_CONFIG_DIR?.trim();
  return {
    ...common(withBinPath(env)),
    token: workspaceToken(ws, env),
    workspace: ws,
    port: checkPort(env.PORT || DEFAULT_PORT, env.PORT),
    host: env.HOST?.trim() || '127.0.0.1',
    claudeConfigDir: claudeDir || join(homedir(), '.claude'),
    claudeConfigExplicit: Boolean(claudeDir),
    model: modelFromEnv(env),
  };
}
