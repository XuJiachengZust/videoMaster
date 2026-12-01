// 工作区里的路径：库里一律存相对工作区根目录、用 / 分隔的路径。
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { VcError } from './db.ts';

function real(path: string): string {
  // 文件可能还不存在：解析最近一层存在的上级目录，再接上剩下的部分
  let head = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...rest.reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return path;
      rest.push(head.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      head = parent;
    }
  }
}

/** 命令行给的路径（相对当前目录或绝对）→ 相对工作区的路径；出了工作区就报错。 */
export function workspaceRel(workspace: string, given: string, cwd: string, what = '文件'): string {
  if (!given.trim()) throw new VcError(`${what}路径为空`);
  const abs = real(isAbsolute(given) ? given : resolve(cwd, given));
  const rel = relative(real(workspace), abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new VcError(`${what}要在工作区里：${given}`);
  return rel.split(sep).join('/');
}

export function abs(workspace: string, rel: string): string {
  return join(workspace, ...rel.split('/'));
}

/** 先写临时文件再改名。 */
export function writeFileAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function exists(workspace: string, rel: string): boolean {
  return existsSync(abs(workspace, rel));
}
