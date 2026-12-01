// 发消息带的引用（refs）：校验类型和必填字段，编号要在客户库里有，路径只放行工作区 data/media/、operations/ 下的文件
// （frame 的同帧截图只放行 data/media/）。
// 格式见 docs/mvp.md“一键加入对话”；写进提示词的方式在 prompt.ts；动作标签（intent）在 intents.ts。
import { getContent, getIp } from './db/archive.ts';
import type { Db } from './db/db.ts';
import { getDecision } from './db/decisions.ts';
import { getMaterial } from './db/records.ts';
import { getStyle } from './db/styles.ts';
import type { Ref, RefType } from './events.ts';
import { resolveWorkspaceFile } from './files.ts';
import { HttpError } from './util.ts';

export const REF_TYPES: readonly RefType[] = ['knowledge', 'content', 'file', 'media', 'decision', 'style', 'ip', 'quote', 'frame'];
/** 文件类引用只能指这两处（成果文件、素材和成片）。 */
export const REF_ROOTS = ['data/media/', 'operations/'];
/** frame 引用的同帧截图只能在素材目录里（studio/.selection/ 之类）。 */
export const FRAME_ROOTS = ['data/media/'];
const MAX_SOURCE_CHARS = 300;
const MAX_COMPOSITION_CHARS = 100;
export const MAX_REFS = 20;
export const MAX_QUOTE_CHARS = 2000;
const MAX_LABEL_CHARS = 200;
const MAX_ID_CHARS = 100;
const MAX_PATH_CHARS = 500;

const bad = (i: number, why: string) => new HttpError(400, `refs[${i}]：${why}`);

/** 编号类引用：在客户库里查得到才行。 */
const EXISTS: Record<'knowledge' | 'content' | 'decision' | 'style' | 'ip', (db: Db, id: string) => unknown> = {
  knowledge: getMaterial,
  content: getContent,
  decision: getDecision,
  style: getStyle,
  ip: getIp,
};

function label(raw: unknown, i: number): { label?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') throw bad(i, 'label 要是字符串');
  const text = [...raw.replace(/\s+/g, ' ').trim()];
  return text.length ? { label: text.slice(0, MAX_LABEL_CHARS).join('') } : {};
}

function token(raw: unknown, i: number, name: string, max: number): string {
  if (typeof raw !== 'string' || !raw.trim()) throw bad(i, `缺少 ${name}`);
  const v = raw.trim();
  if (v.length > max || /[\r\n]/.test(v)) throw bad(i, `${name} 不对`);
  return v;
}

/** 可选的一行短文字（source、composition）：要是字符串、不换行、不超长。 */
function short(raw: unknown, i: number, name: string, max: number): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw bad(i, `${name} 要是字符串`);
  const v = raw.trim();
  if (!v) return undefined;
  if ([...v].length > max || /[\r\n]/.test(v)) throw bad(i, `${name} 不对（一行，最多 ${max} 字）`);
  return v;
}

/** 视频工作台点选的画面：id 是库里有的视频，frame 是非负整数；同帧截图只放行 data/media/ 下的文件。 */
function frameRef(o: Record<string, unknown>, i: number, ctx: { db: Db; workspace: string }): Ref {
  const id = token(o.id, i, 'id', MAX_ID_CHARS);
  if (!/^CNT-\d{4,}$/.test(id) || !getContent(ctx.db, id)) throw bad(i, `没有 ${id} 这条视频`);
  if (typeof o.frame !== 'number' || !Number.isInteger(o.frame) || o.frame < 0) throw bad(i, 'frame 要是非负整数（第几帧）');
  // label 写进引用行，“ · ”是分隔符，换成别的
  const name = label(o.label, i);
  if (name.label) name.label = name.label.replaceAll(' · ', '・');
  const source = short(o.source, i, 'source', MAX_SOURCE_CHARS)?.replaceAll(' · ', '・');
  const composition = short(o.composition, i, 'composition', MAX_COMPOSITION_CHARS);
  let path: string | undefined;
  if (o.path !== undefined && o.path !== null && o.path !== '') {
    path = token(o.path, i, 'path', MAX_PATH_CHARS);
    try {
      resolveWorkspaceFile(ctx.workspace, path, FRAME_ROOTS);
    } catch (err) {
      throw bad(i, `${path}：${err instanceof Error ? err.message : String(err)}（同帧截图只能是 ${FRAME_ROOTS.join('、')} 下的文件）`);
    }
  }
  return { type: 'frame', id, frame: o.frame, ...name, ...(source ? { source } : {}), ...(composition ? { composition } : {}), ...(path ? { path } : {}) };
}

/** 校验并整理成干净的引用列表；不合规抛 400。 */
export function checkRefs(raw: unknown, ctx: { db: Db; workspace: string }): Ref[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, 'refs 要是列表');
  if (raw.length > MAX_REFS) throw new HttpError(400, `refs 最多 ${MAX_REFS} 个`);
  return raw.map((r, i): Ref => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw bad(i, '要是对象');
    const o = r as Record<string, unknown>;
    const type = o.type as RefType;
    if (!REF_TYPES.includes(type)) throw bad(i, `不认识的类型 ${JSON.stringify(o.type)}（${REF_TYPES.join('、')}）`);
    if (type === 'file' || type === 'media' || type === 'quote') {
      const path = token(o.path, i, 'path', MAX_PATH_CHARS);
      try {
        resolveWorkspaceFile(ctx.workspace, path, REF_ROOTS);
      } catch (err) {
        throw bad(i, `${path}：${err instanceof Error ? err.message : String(err)}（只能引用 ${REF_ROOTS.join('、')} 下的文件）`);
      }
      if (type === 'file') return { type, path, ...label(o.label, i) };
      if (type === 'media') {
        if (o.atMs !== undefined && o.atMs !== null && !(typeof o.atMs === 'number' && Number.isInteger(o.atMs) && o.atMs >= 0)) throw bad(i, 'atMs 要是非负整数（毫秒）');
        return { type, path, ...label(o.label, i), ...(typeof o.atMs === 'number' ? { atMs: o.atMs } : {}) };
      }
      if (typeof o.text !== 'string' || !o.text.trim()) throw bad(i, 'quote 缺少 text');
      const text = o.text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
      if ([...text].length > MAX_QUOTE_CHARS) throw bad(i, `引用的原文太长（最多 ${MAX_QUOTE_CHARS} 字）`);
      return { type, path, ...label(o.label, i), text };
    }
    if (type === 'frame') return frameRef(o, i, ctx);
    const id = token(o.id, i, 'id', MAX_ID_CHARS);
    if (!EXISTS[type](ctx.db, id)) throw bad(i, `没有 ${id}`);
    return { type, id, ...label(o.label, i) };
  });
}
