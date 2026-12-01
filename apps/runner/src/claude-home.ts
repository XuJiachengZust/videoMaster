// Claude Code 的配置目录（设了 CLAUDE_CONFIG_DIR 时）：启动时把工作区写进
// <配置目录>/.claude.json 的信任列表，无人值守时也加载项目设置（项目 Skill、放行清单）。
// 照搬 deploy/lib/vc-config.mjs 的 trust()：文件坏了不覆盖；已经信任过就不写。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** CLAUDE_CONFIG_DIR 设了时 Claude Code 的全局配置文件在它下面（没设时是 ~/.claude.json，不归 runner 管）。 */
export function claudeGlobalConfig(claudeConfigDir: string): string {
  return join(claudeConfigDir, '.claude.json');
}

export type TrustResult = 'written' | 'already' | 'skipped';

/** 把 workspace 记为已信任（顺带 hasCompletedOnboarding）。返回写了、本来就有、还是文件坏了跳过（原因写 log）。 */
export function trustWorkspace(claudeConfigDir: string, workspace: string, log: (line: string) => void = console.error): TrustResult {
  const file = claudeGlobalConfig(claudeConfigDir);
  let cfg: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('不是 JSON 对象');
      cfg = data;
    } catch (err) {
      // 文件坏了不覆盖，留给人看；Claude Code 自己也会报错
      log(`[runner] 跳过写信任列表：${file} 读不了（${err instanceof Error ? err.message : err}）`);
      return 'skipped';
    }
  }
  const projects = (cfg.projects && typeof cfg.projects === 'object' ? cfg.projects : {}) as Record<string, Record<string, unknown>>;
  const project = projects[workspace] ?? {};
  if (project.hasTrustDialogAccepted === true && cfg.hasCompletedOnboarding === true) return 'already';
  cfg.hasCompletedOnboarding = true;
  cfg.projects = { ...projects, [workspace]: { ...project, hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return 'written';
}

// ---------- 数字员工只看工作区自己的规则 ----------

/** picomatch 里有特殊含义的字符转义掉（路径里可能有括号、方括号、星号）。 */
function globEscape(p: string): string {
  return p.replace(/[\\*?[\]{}()!+@|]/g, (c) => `\\${c}`);
}

/**
 * 工作区以外的项目规则（settings.claudeMdExcludes）：Claude Code 会往上找父目录里的 CLAUDE.md、CLAUDE.local.md、
 * .claude/CLAUDE.md、.claude/rules/，工作区放在别的项目里时（开发时在仓库的 var/ 下）会把那边的规则读进来。
 * 按工作区的每一层父目录逐个排除；工作区自己的不动。
 */
export function outsideRules(workspace: string): string[] {
  const out: string[] = [];
  let dir = dirname(workspace);
  for (;;) {
    const d = globEscape(dir === '/' ? '' : dir);
    out.push(`${d}/CLAUDE.md`, `${d}/CLAUDE.local.md`, `${d}/.claude/CLAUDE.md`, `${d}/.claude/rules/**`);
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return out;
}
