// vc workspace init|upgrade：从模板建工作区、按模板更新工作区。改写自旧本机插件 vc.py 的 init、upgrade：
//
//   vc workspace init <目录>                 从模板建工作区（目录要是空的或不存在）
//   vc workspace upgrade [目录] [--force]     按模板更新规则、Skill 和脚本；不碰 operations/ data/ reports/ .video-core/，
//                                            你改过的文件默认跳过并列出来；--force 用模板版本覆盖
//
// 和 vc.py 的不同：不建 git 仓库；模板目录取 VC_TEMPLATE_DIR，缺省是仓库里的 template/；
// video-core.json 多一个 workspaceId（init 时生成的 uuid，upgrade 保留，没有就补上）。清单的其余格式不变
// （文件 → sha1、符号链接 → "link:<目标>"），vc.py 建的工作区可以直接用这里升级。
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isoTime } from '../util.ts';
import { emitJson, guard, parseToolArgs, pyCompare, ToolError, usageError, type Io } from './cli.ts';

export const MARKER = 'video-core.json';
/** 工作区自己的东西：operations/ 和 README.md 只在 init 时放一份，之后归工作区；其余从不由模板写。 */
export const OWNED = ['operations/', 'README.md', 'data/', 'reports/', '.video-core/'];
export const SKIP = ['__pycache__', '.DS_Store'];
const DEFAULT_TEMPLATE = fileURLToPath(new URL('../../../../template', import.meta.url));

export const USAGE = 'vc workspace init <目录> | vc workspace upgrade [目录] [--force]';

/** 模板目录：VC_TEMPLATE_DIR（相对 cwd），缺省是仓库里的 template/。 */
export function templateDir(env: NodeJS.ProcessEnv, cwd = process.cwd()): string {
  const given = env.VC_TEMPLATE_DIR?.trim();
  return given ? resolve(cwd, expandHome(given, env)) : DEFAULT_TEMPLATE;
}

/** 模板版本：模板旁边 ../package.json（仓库根目录）的 version，读不到是 unknown。 */
export function pluginVersion(template: string): string {
  try {
    const v = JSON.parse(readFileSync(join(template, '..', 'package.json'), 'utf8')).version;
    return v === undefined ? 'unknown' : String(v);
  } catch {
    return 'unknown';
  }
}

/** 模板里的一项：普通文件（源路径）或符号链接（链接目标）。 */
export type Entry = { kind: 'file'; path: string } | { kind: 'link'; target: string };

const link = (target: string): Entry => ({ kind: 'link', target });

function walk(base: string, rel: string, out: Map<string, Entry>): void {
  const dir = rel ? join(base, rel) : base;
  let list;
  try {
    list = readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // os.walk 也是读不了的目录就跳过
  }
  for (const d of list) {
    if (SKIP.includes(d.name)) continue;
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isSymbolicLink()) out.set(r, link(readlinkSync(join(dir, d.name))));
    else if (d.isDirectory()) walk(base, r, out);
    else out.set(r, { kind: 'file', path: join(dir, d.name) });
  }
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * 模板里的文件和符号链接，按相对路径（按码点排序）。.claude/skills/<名> 是指向 .agents/skills/<名> 的链接
 * （Claude Code 从这里找项目 Skill）；有的安装副本会丢掉符号链接，所以这些链接按 .agents/skills 下的目录推出来。
 */
export function entries(base: string): Map<string, Entry> {
  const out = new Map<string, Entry>();
  walk(base, '', out);
  const skills = join(base, '.agents/skills');
  let names: string[] = [];
  try {
    names = readdirSync(skills);
  } catch {
    names = [];
  }
  for (const name of names.sort(pyCompare)) {
    if (isDir(join(skills, name)) && existsSync(join(skills, name, 'SKILL.md'))) out.set(`.claude/skills/${name}`, link(`../../.agents/skills/${name}`));
  }
  return new Map([...out].sort((a, b) => pyCompare(a[0], b[0])));
}

const sha1 = (data: Buffer) => createHash('sha1').update(data).digest('hex');

export function entryFingerprint(e: Entry): string {
  return e.kind === 'link' ? `link:${e.target}` : sha1(readFileSync(e.path));
}

/** 工作区里一个路径的指纹：符号链接是 link:<目标>，文件是 sha1，不存在是 null。 */
export function pathFingerprint(p: string): string | null {
  let st;
  try {
    st = lstatSync(p);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) return `link:${readlinkSync(p)}`;
  if (st.isDirectory()) throw new ToolError(`${p} 是目录，模板里这里是文件；挪开再升级`);
  return sha1(readFileSync(p));
}

function exists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** 放一项：先删掉原来的，再建链接或复制文件（保留权限和时间，同 shutil.copy2）。 */
function place(e: Entry, dst: string): void {
  mkdirSync(dirname(dst), { recursive: true });
  if (exists(dst)) unlinkSync(dst);
  if (e.kind === 'link') {
    symlinkSync(e.target, dst);
    return;
  }
  copyFileSync(e.path, dst);
  const st = statSync(e.path);
  chmodSync(dst, st.mode & 0o7777);
  utimesSync(dst, st.atime, st.mtime);
}

export function owned(rel: string): boolean {
  return OWNED.some((p) => rel.startsWith(p)) || OWNED.includes(rel);
}

function expandHome(p: string, env: NodeJS.ProcessEnv): string {
  if (p === '~' || p.startsWith('~/')) return join(env.HOME || homedir(), p.slice(1));
  return p;
}

/** 绝对路径，解开已存在部分的符号链接（同 Path.resolve()）。 */
function resolveReal(p: string): string {
  const abs = resolve(p);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return join(realpathSync(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return abs;
      rest.push(basename(cur));
      cur = up;
    }
  }
}

export type Manifest = {
  plugin: string;
  plugin_version: string;
  workspaceId: string;
  created: string;
  updated: string;
  files: Record<string, string>;
};

function writeManifest(ws: string, template: string, files: Map<string, string>, workspaceId: string, created?: string): Manifest {
  const now = isoTime();
  const sorted = Object.fromEntries([...files].sort((a, b) => pyCompare(a[0], b[0])));
  const data: Manifest = { plugin: 'video-core', plugin_version: pluginVersion(template), workspaceId, created: created || now, updated: now, files: sorted };
  writeFileSync(join(ws, MARKER), JSON.stringify(data, null, 2) + '\n', 'utf8');
  return data;
}

function templateOrFail(env: NodeJS.ProcessEnv, cwd: string): string {
  const t = templateDir(env, cwd);
  if (!isDir(t)) throw new ToolError(`找不到模板目录：${t}（设 VC_TEMPLATE_DIR）`);
  return t;
}

export type InitResult = { workspace: string; workspaceId: string; pluginVersion: string; files: number };

export function initWorkspace(target: string, opts: { env: NodeJS.ProcessEnv; cwd: string }): InitResult {
  const template = templateOrFail(opts.env, opts.cwd);
  const ws = resolveReal(resolve(opts.cwd, expandHome(target, opts.env)));
  if (exists(ws)) {
    if (!isDir(ws)) throw new ToolError(`${ws} 不是目录。换一个目录。`);
    if (readdirSync(ws).some((n) => n !== '.DS_Store')) throw new ToolError(`${ws} 不是空目录。换一个目录，或在已有工作区里用 vc workspace upgrade。`);
  }
  mkdirSync(ws, { recursive: true });
  const files = new Map<string, string>();
  for (const [rel, e] of entries(template)) {
    place(e, join(ws, rel));
    if (!owned(rel)) files.set(rel, entryFingerprint(e));
  }
  mkdirSync(join(ws, '.video-core'), { recursive: true });
  const m = writeManifest(ws, template, files, randomUUID());
  return { workspace: ws, workspaceId: m.workspaceId, pluginVersion: m.plugin_version, files: files.size };
}

/** 有 video-core.json 的工作区：给了目录就用它；否则 VC_WORKSPACE；再否则从 cwd 往上找。 */
export function findManifestDir(arg: string | undefined, opts: { env: NodeJS.ProcessEnv; cwd: string }): string {
  const given = arg ?? (opts.env.VC_WORKSPACE?.trim() || undefined);
  if (given) {
    const ws = resolveReal(resolve(opts.cwd, expandHome(given, opts.env)));
    if (!isFile(join(ws, MARKER))) {
      throw new ToolError(`${ws} 不是 video-core 工作区（没有 ${MARKER}）。新建用：vc workspace init ${ws}`);
    }
    return ws;
  }
  let dir = resolve(opts.cwd);
  for (;;) {
    if (isFile(join(dir, MARKER))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new ToolError('当前目录不在 video-core 工作区里。给出工作区目录，或用 vc workspace init <目录> 新建。');
}

export const REPORT_LABELS = ['新增', '更新', '删除', '跳过（你改过）'] as const;
export type Report = Record<(typeof REPORT_LABELS)[number], string[]>;

export type UpgradeResult = { workspace: string; workspaceId: string; pluginVersion: string; previousVersion: string | null; report: Report };

export function upgradeWorkspace(ws: string, opts: { env: NodeJS.ProcessEnv; cwd: string; force?: boolean }): UpgradeResult {
  const template = templateOrFail(opts.env, opts.cwd);
  let manifest: Partial<Manifest>;
  try {
    manifest = JSON.parse(readFileSync(join(ws, MARKER), 'utf8'));
  } catch (err) {
    throw new ToolError(`${join(ws, MARKER)} 读不了：${err instanceof Error ? err.message : String(err)}`);
  }
  const recorded = new Map(Object.entries(manifest.files ?? {}));
  const force = Boolean(opts.force);
  const tpl = new Map([...entries(template)].filter(([rel]) => !owned(rel)));
  const files = new Map<string, string>();
  const report: Report = { 新增: [], 更新: [], 删除: [], '跳过（你改过）': [] };
  for (const [rel, src] of tpl) {
    const dst = join(ws, rel);
    const fresh = entryFingerprint(src);
    const cur = pathFingerprint(dst);
    if (cur === fresh) {
      files.set(rel, fresh);
    } else if (cur === null) {
      place(src, dst);
      files.set(rel, fresh);
      report['新增'].push(rel);
    } else if (cur === recorded.get(rel) || force) {
      place(src, dst);
      files.set(rel, fresh);
      report['更新'].push(rel);
    } else {
      files.set(rel, recorded.get(rel) ?? cur);
      report['跳过（你改过）'].push(rel);
    }
  }
  for (const [rel, old] of recorded) {
    if (tpl.has(rel)) continue;
    const dst = join(ws, rel);
    const cur = pathFingerprint(dst);
    if (cur === old || cur === null || force) {
      if (exists(dst)) unlinkSync(dst);
      pruneEmptyDirs(ws, dirname(dst));
      report['删除'].push(rel);
    } else {
      files.set(rel, old);
      report['跳过（你改过）'].push(rel);
    }
  }
  mkdirSync(join(ws, '.video-core'), { recursive: true });
  const m = writeManifest(ws, template, files, manifest.workspaceId || randomUUID(), manifest.created);
  return { workspace: ws, workspaceId: m.workspaceId, pluginVersion: m.plugin_version, previousVersion: manifest.plugin_version ?? null, report };
}

/** 删掉模板里拿掉的文件后，往上清掉因此空了的目录（拿掉的 Skill 不留空目录）；到工作区根目录为止，不空就停。 */
function pruneEmptyDirs(ws: string, dir: string): void {
  const root = resolve(ws);
  let d = resolve(dir);
  while (d !== root && d.startsWith(root + '/')) {
    try {
      const names = readdirSync(d);
      if (names.some((n) => n !== '.DS_Store')) return;
      if (names.length) unlinkSync(join(d, '.DS_Store'));
      rmdirSync(d);
    } catch {
      return;
    }
    d = dirname(d);
  }
}

export function run(args: string[], io: Io): Promise<number> {
  return guard(io, () => {
    const [cmd, ...rest] = args;
    const opts = { env: io.env, cwd: io.cwd };
    if (cmd === 'init') {
      const a = parseToolArgs(rest);
      if (a.pos.length !== 1) throw usageError(`用法：vc workspace init <目录>`);
      const r = initWorkspace(a.pos[0], opts);
      io.out(`已建工作区：${r.workspace}\n`);
      io.out('下一步：在工作区里跑 vc doctor 检查环境。\n');
      emitJson(io, r);
      return 0;
    }
    if (cmd === 'upgrade') {
      const a = parseToolArgs(rest, { bools: ['force'] });
      if (a.pos.length > 1) throw usageError(`用法：vc workspace upgrade [目录] [--force]`);
      const ws = findManifestDir(a.pos[0], opts);
      const r = upgradeWorkspace(ws, { ...opts, force: a.flags.has('force') });
      io.out(`工作区 ${ws} 已按插件 ${r.pluginVersion} 更新。\n`);
      for (const label of REPORT_LABELS) {
        const items = r.report[label];
        if (items.length) io.out(`${label} ${items.length}：${items.slice(0, 20).join('、')}${items.length > 20 ? '…' : ''}\n`);
      }
      if (r.report['跳过（你改过）'].length) io.out('跳过的文件保留了你的改动；要用插件版本覆盖，加 --force。\n');
      emitJson(io, {
        workspace: r.workspace,
        workspaceId: r.workspaceId,
        pluginVersion: r.pluginVersion,
        previousVersion: r.previousVersion,
        added: r.report['新增'],
        updated: r.report['更新'],
        removed: r.report['删除'],
        skipped: r.report['跳过（你改过）'],
      });
      return 0;
    }
    throw usageError(`用法：${USAGE}`);
  });
}
