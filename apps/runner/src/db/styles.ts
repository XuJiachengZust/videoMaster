// 动画风格：内置四种（vc-render 自带）和客户自己的模板（style 表，STY-0001 起）。
// 模板文件 operations/styles/<STY>.json（{"name","base","overrides"}，vc-render 校验和读取），说明 operations/styles/<STY>.md。
// IP 的默认风格在 ip.style，单条视频指定的在 content.style；实际用哪个：内容上的 → IP 的 → clean。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { findExecutable } from '../proc.ts';
import { isoTime } from '../util.ts';
import { allocateId, VcError, type Db } from './db.ts';
import { abs } from './paths.ts';
import { BUILTIN_STYLES } from './schema.ts';

export type StyleKind = 'builtin' | 'custom';
export type Style = {
  id: string;
  name: string;
  kind: StyleKind;
  /** 自定义模板基于哪个内置风格；内置的为 null。 */
  base: string | null;
  /** 模板文件、说明文件（相对工作区）；内置的为 null。 */
  file: string | null;
  doc: string | null;
  /** 来源（对标视频链接或文件）。 */
  source: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export const DEFAULT_STYLE = 'clean';
export const STYLES_DIR = 'operations/styles';
export const PREVIEW_DIR = 'data/media/_styles';
const CUSTOM_ID = /^STY-\d{4,}$/;
const BUILTIN_IDS = new Set<string>(BUILTIN_STYLES.map((s) => s.id));

type R = Record<string, any>;

const builtin = (s: (typeof BUILTIN_STYLES)[number]): Style => ({
  id: s.id,
  name: s.name,
  kind: 'builtin',
  base: null,
  file: null,
  doc: null,
  source: null,
  createdAt: null,
  updatedAt: null,
});

const customOf = (r: R): Style => ({
  id: r.id,
  name: r.name,
  kind: 'custom',
  base: r.base,
  file: r.file,
  doc: r.doc ?? null,
  source: r.source ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function previewPath(id: string, layout?: PreviewLayout): string {
  return `${PREVIEW_DIR}/${id}${layout ? `-${layout}` : ''}.jpg`;
}

export function listStyles(db: Db): Style[] {
  return [...BUILTIN_STYLES.map(builtin), ...db.all<R>('SELECT * FROM style ORDER BY id').map(customOf)];
}

export function getStyle(db: Db, id: string): Style | null {
  const b = BUILTIN_STYLES.find((s) => s.id === id);
  if (b) return builtin(b);
  const r = CUSTOM_ID.test(id) ? db.get<R>('SELECT * FROM style WHERE id = ?', id) : undefined;
  return r ? customOf(r) : null;
}

/** 写 ip.style、content.style 前校验：空字符串表示清空（返回 null），否则要是内置编号或库里有的 STY。 */
export function checkStyleId(db: Db, value: string): string | null {
  const id = value.trim();
  if (!id) return null;
  if (!getStyle(db, id)) {
    throw new VcError(`没有 ${id} 这个风格（内置：${[...BUILTIN_IDS].join('、')}；自定义的用 vc style list 查）`);
  }
  return id;
}

function mustStyle(db: Db, id: string): Style {
  const s = getStyle(db, id);
  if (!s) throw new VcError(`没有 ${id} 这个风格（vc style list 看有哪些）`);
  return s;
}

/** 用了这个风格的 IP（默认风格）和内容。 */
export function styleUsers(db: Db, id: string): { ips: string[]; contents: string[] } {
  return {
    ips: db.all<R>('SELECT id FROM ip WHERE style = ? ORDER BY id', id).map((r) => r.id),
    contents: db.all<R>('SELECT id FROM content WHERE style = ? ORDER BY id', id).map((r) => r.id),
  };
}

/** /api/styles：preview、doc 只在文件存在时给。 */
/** 专属主题（vc theme 给某条视频或某个 IP 建的 STY，source 记 theme:<目标>）的目标编号；不是专属主题返回 null。 */
export function themeOwner(s: Style): string | null {
  return s.source?.startsWith('theme:') ? s.source.slice('theme:'.length) || null : null;
}

export function stylesForApi(db: Db, workspace: string): { id: string; name: string; kind: StyleKind; base?: string; owner?: string; preview?: string; doc?: string }[] {
  return listStyles(db).map((s) => {
    const preview = previewPath(s.id);
    const owner = themeOwner(s);
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      ...(s.base ? { base: s.base } : {}),
      ...(owner ? { owner } : {}),
      ...(existsSync(abs(workspace, preview)) ? { preview } : {}),
      ...(s.doc && existsSync(abs(workspace, s.doc)) ? { doc: s.doc } : {}),
    };
  });
}

// ---------- vc-render ----------

const tail = (text: string, n = 600) => text.trim().slice(-n);

function vcRender(env: NodeJS.ProcessEnv): string {
  const bin = findExecutable('vc-render', env);
  if (!bin) throw new VcError('PATH 上没有 vc-render（包装模板 packages/remotion-kit/bin），没法校验或预览风格');
  return bin;
}

function runVcRender(workspace: string, env: NodeJS.ProcessEnv, args: string[], timeoutMs: number): { ok: boolean; why: string } {
  const out = spawnSync(vcRender(env), args, {
    cwd: workspace,
    env: { ...env, VC_WORKSPACE: workspace },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (out.error) return { ok: false, why: out.error.message };
  if (out.status !== 0) return { ok: false, why: tail(out.stderr || out.stdout || `退出码 ${out.status}`) };
  return { ok: true, why: '' };
}

/** vc-render --print-style：合并到 base 上的完整风格（拆模板时照着填 overrides）。没有 vc-render 或失败时返回 null 和原因。 */
export function printStyle(workspace: string, env: NodeJS.ProcessEnv, id: string): { style: unknown; why: string } {
  let bin: string;
  try {
    bin = vcRender(env);
  } catch (e) {
    return { style: null, why: (e as Error).message };
  }
  const out = spawnSync(bin, ['--print-style', id], {
    cwd: workspace,
    env: { ...env, VC_WORKSPACE: workspace },
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (out.error || out.status !== 0) return { style: null, why: tail(out.stderr || out.error?.message || `退出码 ${out.status}`) };
  try {
    const last = out.stdout.trim().split('\n').pop() ?? '';
    return { style: (JSON.parse(last) as { style?: unknown }).style ?? null, why: '' };
  } catch {
    return { style: null, why: 'vc-render --print-style 的输出不是 JSON' };
  }
}

/**
 * 内置风格的预览图：包装模板包里自带（packages/remotion-kit/previews/<编号>.jpg，容器构建时用 Noto 字体重新生成过），
 * 工作区里还没有就复制一份到 data/media/_styles/，风格页和选风格卡片一开始就有图。找不到 vc-render 或包里没有图就跳过。
 */
export function ensureBuiltinPreviews(workspace: string, env: NodeJS.ProcessEnv): string[] {
  const bin = findExecutable('vc-render', env);
  if (!bin) return [];
  // 仓库和旧容器里 vc-render 在包的 bin/ 下，图在包的 previews/
  let dirs: string[];
  try {
    const binDir = dirname(realpathSync(bin));
    dirs = [join(binDir, '..', 'previews'), join(binDir, '..', 'remotion', 'previews')];
  } catch {
    return [];
  }
  const copied: string[] = [];
  for (const { id } of BUILTIN_STYLES) {
    const src = dirs.map((d) => join(d, `${id}.jpg`)).find((f) => existsSync(f)) ?? join(dirs[0], `${id}.jpg`);
    const dst = abs(workspace, previewPath(id));
    if (existsSync(dst) || !existsSync(src)) continue;
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    copied.push(previewPath(id));
  }
  return copied;
}

const resolvePath = (cwd: string, p: string) => (isAbsolute(p) ? p : resolve(cwd, p));

function readableFile(path: string, what: string, given: string): void {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new VcError(`${what}不存在：${given}`);
  }
  if (!st.isFile()) throw new VcError(`${what}要是文件：${given}`);
}

// ---------- 登记模板 ----------

export type AddStyleInput = { name: string; file: string; doc?: string; source?: string; cwd: string; env: NodeJS.ProcessEnv };

/**
 * 登记客户自己的模板：先 vc-render --check-style 校验风格文件，通过了才分配编号、存成
 * operations/styles/<STY>.json（name 换成 --name）和 .md（给了 --doc 才有）。校验不过不登记、不占号。
 */
export function addStyle(db: Db, workspace: string, input: AddStyleInput): Style {
  const name = input.name?.trim();
  if (!name) throw new VcError('缺少 --name');
  if (!input.file?.trim()) throw new VcError('缺少 --file');
  const file = resolvePath(input.cwd, input.file);
  readableFile(file, '风格文件', input.file);
  const doc = input.doc?.trim() ? resolvePath(input.cwd, input.doc) : null;
  if (doc) readableFile(doc, '模板说明', input.doc!);
  let spec: Record<string, unknown>;
  try {
    spec = JSON.parse(readFileSync(file, 'utf8'));
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('不是 JSON 对象');
  } catch (err) {
    throw new VcError(`风格文件不是合法的 JSON 对象：${input.file}（${err instanceof Error ? err.message : err}）`);
  }
  if (typeof spec.base !== 'string' || !BUILTIN_IDS.has(spec.base)) {
    throw new VcError(`风格文件的 base 要是内置风格之一（${[...BUILTIN_IDS].join('、')}）：${JSON.stringify(spec.base ?? null)}`);
  }
  const base = spec.base;
  const check = runVcRender(workspace, input.env, ['--check-style', file], 120_000);
  if (!check.ok) throw new VcError(`风格文件没通过 vc-render --check-style：\n${check.why}`);

  return registerStyle(db, workspace, { spec: { ...spec, name }, name, base, docFile: doc, source: input.source });
}

export type RegisterInput = {
  /** 存进 operations/styles/<STY>.json 的内容（{name, base, overrides}）。 */
  spec: Record<string, unknown>;
  name: string;
  base: string;
  /** 模板说明的源文件（复制成 <STY>.md）；没有就不写。 */
  docFile?: string | null;
  source?: string | null;
  /** 和插入记录在同一个事务里做的事（比如让 content.style 指过去）。 */
  then?: (id: string) => void;
};

/** 取号、登记、写文件（调用方先校验过）：先写临时文件，事务里取号，提交后改名；中途失败把临时文件删掉。 */
export function registerStyle(db: Db, workspace: string, input: RegisterInput): Style {
  const dir = abs(workspace, STYLES_DIR);
  mkdirSync(dir, { recursive: true });
  const stage = `${dir}/.incoming-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(`${stage}.json`, JSON.stringify(input.spec, null, 2) + '\n');
  if (input.docFile) copyFileSync(input.docFile, `${stage}.md`);
  const cleanup = () => {
    for (const ext of ['.json', '.md']) {
      try {
        unlinkSync(stage + ext);
      } catch {
        // 没有
      }
    }
  };
  let style: Style;
  try {
    const now = isoTime();
    style = db.tx(() => {
      const id = allocateId(db, 'STY', 'style', (candidate) => existsSync(abs(workspace, `${STYLES_DIR}/${candidate}.json`)));
      db.run(
        'INSERT INTO style (id, name, base, file, doc, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id,
        input.name,
        input.base,
        `${STYLES_DIR}/${id}.json`,
        input.docFile ? `${STYLES_DIR}/${id}.md` : null,
        input.source?.trim() || null,
        now,
        now,
      );
      input.then?.(id);
      return getStyle(db, id)!;
    });
  } catch (err) {
    cleanup();
    throw err;
  }
  renameSync(`${stage}.json`, abs(workspace, style.file!));
  if (input.docFile) renameSync(`${stage}.md`, abs(workspace, style.doc!));
  return style;
}

// ---------- 预览 ----------

export type PreviewLayout = 'avatar' | 'split';
export type PreviewInput = { id: string; frame?: string; atMs?: string; layout?: string; cwd: string; env: NodeJS.ProcessEnv };

/** vc-render --preview 出一张静帧到 data/media/_styles/<编号>.jpg（网页能直接显示）；--layout 出头像版式、上下分屏版式的样子，存成 <编号>-<版式>.jpg。 */
export function previewStyle(db: Db, workspace: string, input: PreviewInput): { style: string; preview: string; layout?: PreviewLayout } {
  const style = mustStyle(db, input.id);
  if (input.atMs !== undefined && input.frame === undefined) throw new VcError('--at-ms 要和 --frame 一起给');
  if (input.atMs !== undefined && !/^\d+$/.test(input.atMs.trim())) throw new VcError(`--at-ms 要是非负整数（毫秒）：${input.atMs}`);
  const layout = input.layout?.trim();
  if (layout !== undefined && layout !== 'avatar' && layout !== 'split') throw new VcError(`--layout 要是 avatar（头像版式）或 split（上下分屏）：${input.layout}`);
  const out = previewPath(style.id, layout);
  const args = ['--preview', '--style', style.id, '--out', abs(workspace, out)];
  if (layout) args.push('--layout', layout);
  if (input.frame !== undefined) {
    const frame = resolvePath(input.cwd, input.frame);
    readableFile(frame, '底图', input.frame);
    args.push('--frame', frame);
    if (input.atMs !== undefined) args.push('--at-ms', input.atMs.trim());
  }
  mkdirSync(abs(workspace, PREVIEW_DIR), { recursive: true });
  const run = runVcRender(workspace, input.env, args, 10 * 60_000);
  if (!run.ok) throw new VcError(`vc-render --preview 失败：\n${run.why}`);
  if (!existsSync(abs(workspace, out))) throw new VcError(`vc-render 说成功了，但没有生成 ${out}`);
  return { style: style.id, preview: out, ...(layout ? { layout } : {}) };
}

// ---------- 实际用哪个 ----------

export type Resolved = { style: string; name: string; from: 'content' | 'ip' | 'default'; file?: string };

/** 内容上的 → IP 的 → clean。 */
export function resolveStyle(db: Db, contentId: string): Resolved {
  const row = db.get<R>('SELECT c.style AS content_style, i.style AS ip_style FROM content c LEFT JOIN ip i ON i.id = c.ip_id WHERE c.id = ?', contentId);
  if (!row) throw new VcError(`没有 ${contentId} 这条内容`);
  const [id, from]: [string, Resolved['from']] = row.content_style
    ? [row.content_style, 'content']
    : row.ip_style
      ? [row.ip_style, 'ip']
      : [DEFAULT_STYLE, 'default'];
  const style = getStyle(db, id);
  return { style: id, name: style?.name ?? id, from, ...(style?.file ? { file: style.file } : {}) };
}
