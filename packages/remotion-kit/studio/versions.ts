// 专家工程的版本：.versions/NNN/ 存 src/ 和 theme.json 的一份副本，外加 version.json {version, at, files}。
// snapshot 只在和最近一版不一样时才存；files 是比上一版改了的文件（新增、改动、删掉的都算，删掉的前面带 -）。
// restore 先把现在的存一版，再把那一版的 src/ 和 theme.json 拷回来。
import {createHash} from 'node:crypto';
import {cp, readdir, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {isoBeijing} from '../cli/usage.ts';
import {listFiles} from './bundle.ts';
import {StudioError, ensureDir, exists, readJson, writeJson, type Paths} from './project.ts';

export type VersionInfo = {version: number; at: string; files: string[]};

const dirName = (version: number) => String(version).padStart(3, '0');

// 工程现在的文件（相对工程目录）→ 内容指纹
const fingerprint = async (root: string): Promise<Map<string, string>> => {
  const files = [...(await listFiles(path.join(root, 'src'))), path.join(root, 'theme.json')];
  const map = new Map<string, string>();
  for (const file of files) {
    const data = await readFile(file).catch(() => null);
    if (data === null) continue;
    map.set(path.relative(root, file).split(path.sep).join('/'), createHash('sha256').update(data).digest('hex'));
  }
  return map;
};

export const listVersions = async (p: Paths): Promise<VersionInfo[]> => {
  const names = (await readdir(p.versions).catch(() => [])).filter((name) => /^\d{3,}$/.test(name)).sort();
  const out: VersionInfo[] = [];
  for (const name of names) {
    const info = await readJson<VersionInfo>(path.join(p.versions, name, 'version.json'), '版本记录').catch(() => null);
    if (info) out.push(info);
  }
  return out.sort((a, b) => a.version - b.version);
};

const diff = (before: Map<string, string> | null, after: Map<string, string>) => {
  const changed: string[] = [];
  for (const [file, hash] of after) if (before?.get(file) !== hash) changed.push(file);
  if (before) for (const file of before.keys()) if (!after.has(file)) changed.push(`-${file}`);
  return changed.sort();
};

export const snapshot = async (p: Paths): Promise<{version: number; changed: boolean}> => {
  const current = await fingerprint(p.project);
  const versions = await listVersions(p);
  const last = versions.at(-1);
  const lastPrints = last ? await fingerprint(path.join(p.versions, dirName(last.version))) : null;
  const files = diff(lastPrints, current);
  if (last && files.length === 0) return {version: last.version, changed: false};
  const version = (last?.version ?? 0) + 1;
  const dir = path.join(p.versions, dirName(version));
  await ensureDir(dir);
  await cp(p.src, path.join(dir, 'src'), {recursive: true});
  if (await exists(p.theme)) await cp(p.theme, path.join(dir, 'theme.json'));
  await writeJson(path.join(dir, 'version.json'), {version, at: isoBeijing(new Date()), files} satisfies VersionInfo);
  return {version, changed: true};
};

export const parseVersion = (text: string): number => {
  const match = /^v?0*(\d+)$/i.exec(text.trim());
  if (!match) throw new StudioError(`版本号不对：${text}（写 3、003 或 v003）`);
  return Number(match[1]);
};

export const restore = async (p: Paths, version: number): Promise<{version: number; saved: number}> => {
  const dir = path.join(p.versions, dirName(version));
  if (!(await exists(path.join(dir, 'version.json')))) throw new StudioError(`没有这一版：${dirName(version)}（vc-studio versions 看有哪些）`);
  const saved = await snapshot(p);
  await rm(p.src, {recursive: true, force: true});
  await cp(path.join(dir, 'src'), p.src, {recursive: true});
  if (await exists(path.join(dir, 'theme.json'))) await cp(path.join(dir, 'theme.json'), p.theme);
  return {version, saved: saved.version};
};
