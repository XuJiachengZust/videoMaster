// 网页工作台的接口：一条视频的全部成果（GET /api/contents/<CNT>）。
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getContent, type Content } from './db/archive.ts';
import type { Db } from './db/db.ts';
import { listDecisions, type Decision } from './db/decisions.ts';
import { resolveStyle } from './db/styles.ts';
import type { Material } from './material.ts';
import type { SessionInfo } from './sessions.ts';
import { isoTime } from './util.ts';

/** 成果文件按文件名认的种类（不含扩展名，完全一致才算），顺序也是列表里的顺序。 */
export const FILE_KINDS = ['topics', 'brief', 'script', 'recording-guide', 'storyboard', 'production-plan', 'final'] as const;
export type FileKind = (typeof FILE_KINDS)[number] | 'other';

export type ContentFile = { name: string; path: string; kind: FileKind; updatedAt: string };
export type FinalVersion = { version: number; video?: string; cover?: string };
export type ContentDetail = Omit<Content, 'style'> & {
  style: { id: string; name: string; from: 'content' | 'ip' | 'default' };
  files: ContentFile[];
  uploads: Material[];
  roughCut?: string;
  finals: FinalVersion[];
  decisions: Decision[];
  sessions: SessionInfo[];
};

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export function kindOf(name: string): FileKind {
  const base = name.replace(/\.md$/i, '');
  return (FILE_KINDS as readonly string[]).includes(base) ? (base as FileKind) : 'other';
}

/** operations/contents/<CNT>/ 下的 .md（往下最多三层，不进 decisions/，不看隐藏文件）。name 相对内容目录。 */
export function contentFiles(workspace: string, dir: string): ContentFile[] {
  const out: ContentFile[] = [];
  const walk = (rel: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(workspace, dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!(rel === '' && e.name === 'decisions') && depth > 0) walk(child, depth - 1);
      } else if (e.isFile() && /\.md$/i.test(e.name)) {
        const st = statSync(join(workspace, dir, child));
        out.push({ name: child, path: `${dir}/${child}`, kind: rel ? 'other' : kindOf(e.name), updatedAt: isoTime(st.mtimeMs) });
      }
    }
  };
  walk('', 3);
  const order = (f: ContentFile) => (f.kind === 'other' ? FILE_KINDS.length : FILE_KINDS.indexOf(f.kind));
  return out.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

const FINAL = /^(成片|封面)-v(\d+)\.(mp4|jpg|jpeg|png)$/i;

/** data/media/<CNT>/final/ 里的 成片-vNNN.mp4、封面-vNNN.jpg 按版本号配对，新版本在前。 */
export function finals(workspace: string, contentId: string): FinalVersion[] {
  const dir = `data/media/${contentId}/final`;
  let names: string[];
  try {
    names = readdirSync(join(workspace, dir));
  } catch {
    return [];
  }
  const byVersion = new Map<number, FinalVersion>();
  for (const name of names.sort()) {
    const m = FINAL.exec(name);
    if (!m || !isFile(join(workspace, dir, name))) continue;
    const isVideo = m[1] === '成片';
    if (isVideo !== (m[3].toLowerCase() === 'mp4')) continue; // 成片要 mp4，封面要图片
    const version = Number(m[2]);
    const v = byVersion.get(version) ?? { version };
    if (isVideo) v.video ??= `${dir}/${name}`;
    else v.cover ??= `${dir}/${name}`;
    byVersion.set(version, v);
  }
  return [...byVersion.values()].sort((a, b) => b.version - a.version);
}

/** 一条视频的全部成果；没有这条视频返回 null。 */
export function contentDetail(
  db: Db,
  workspace: string,
  id: string,
  opts: { materials: Material[]; sessions: SessionInfo[] },
): ContentDetail | null {
  const content = getContent(db, id);
  if (!content) return null;
  const style = resolveStyle(db, id);
  const roughCut = `data/media/${id}/edit/cut/a-roll.mp4`;
  return {
    ...content,
    style: { id: style.style, name: style.name, from: style.from },
    files: contentFiles(workspace, content.dir),
    uploads: opts.materials.filter((m) => m.scope === id),
    ...(isFile(join(workspace, roughCut)) ? { roughCut } : {}),
    finals: finals(workspace, id),
    decisions: listDecisions(db, { content: id }),
    sessions: opts.sessions.filter((s) => s.videos.includes(id)),
  };
}
