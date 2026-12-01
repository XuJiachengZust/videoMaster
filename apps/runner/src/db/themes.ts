// 统一改主题（docs/mvp.md“统一改主题：vc theme”）：一条视频或一个 IP 的字体、配色、字号……
// - 快速模式的视频和 IP：主题就是风格。目标有自己的专属主题（style.source 为 theme:<目标编号>、只有它在用的 STY）就直接改那个文件；
//   没有就新建一个 STY（名字“<目标名>的主题”，base 和已有 overrides 取自当前实际用的风格），再让 content.style／ip.style 指过去。
// - 专家模式、已经有专家工程（data/media/<CNT>/studio/project.json 在）的视频：改 studio/theme.json（格式同 STY 文件 {name, base, overrides}）。
//   专家模式但还没有工程的（先切了专家、还没到剪辑）照快速模式改专属主题 STY，不建 studio/：vc-studio new 看到 studio/ 在就当已经有工程，
//   而它建工程时从这条视频现在的风格取主题，改动就带过去了。
// 值按风格 schema（vc-render --print-style-schema）解析；合并后先 vc-render --check-style，不通过不写、报每个字段的原因。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitJson, runKit } from '../kit.ts';
import { tail } from '../proc.ts';
import { getContent, getIp, hasStudioProject, studioDir, type ContentMode } from './archive.ts';
import { VcError, type Db } from './db.ts';
import { abs, writeFileAtomic } from './paths.ts';
import { DEFAULT_STYLE, getStyle, PREVIEW_DIR, registerStyle, resolveStyle, styleUsers, type Style } from './styles.ts';
import { isoTime } from '../util.ts';

export type ThemeFrom = 'content' | 'ip' | 'default' | 'studio';

/** vc theme show、GET /api/themes/:target。 */
export type Theme = {
  target: string;
  /** 主题改在哪：expert 改专家工程的 theme.json（专家模式且已经有工程）；其余（快速模式、还没有工程的专家模式、IP）是风格，记 fast。 */
  mode: ContentMode;
  /** 快速模式：实际用的风格编号（内置或 STY）；专家模式为 null（主题在工程的 theme.json 里）。 */
  style: string | null;
  /** 主题从哪来：视频自己指定的风格、IP 的默认风格、缺省 clean、专家工程的 theme.json。 */
  from: ThemeFrom;
  /** 主题文件（相对工作区）：STY 文件或 theme.json；内置风格、还没建的 theme.json 没有。 */
  file?: string;
  name: string;
  base: string;
  overrides: Record<string, unknown>;
};

/** 改主题的结果：第一次建专属主题时，props.json 里还写着旧风格编号的改成了新的，列在 updatedProps 里。 */
export type ThemeChanged = Theme & { updatedProps?: string[] };

/** 加上 resolved：合并好的完整主题（vc-render --print-style），给下拉框显示当前值；取不到为 null，原因在 resolvedError。 */
export type ThemeView = Theme & { resolved?: Record<string, unknown> | null; resolvedError?: string };

export type FieldError = { field: string; reason: string };

/** 改主题没通过：每个字段一条原因。runner 转成 400 {error, fields}。 */
export class ThemeError extends VcError {
  fields: FieldError[];
  constructor(fields: FieldError[], head = '主题没改') {
    super(`${head}：\n${fields.map((f) => `  ${f.field ? `${f.field}：` : ''}${f.reason}`).join('\n')}`);
    this.fields = fields;
  }
}

export { studioDir };
export const studioTheme = (cnt: string) => `${studioDir(cnt)}/theme.json`;
/** vc theme fonts 出的字体预览图。 */
export const FONT_SHEET = `${PREVIEW_DIR}/fonts.jpg`;

type R = Record<string, unknown>;
const isObj = (v: unknown): v is R => typeof v === 'object' && v !== null && !Array.isArray(v);

/** studio：主题在专家工程里（专家模式、已经有工程）。 */
type Target = { kind: 'content'; id: string; name: string; studio: boolean } | { kind: 'ip'; id: string; name: string };

/** 这条视频的主题在不在专家工程里：专家模式、而且 studio/project.json 在（只有 studio/ 目录、theme.json 不算）。 */
export function themeInStudio(ws: string, content: { id: string; mode: ContentMode }): boolean {
  return content.mode === 'expert' && hasStudioProject(ws, content.id);
}

function findTarget(db: Db, ws: string, raw: string): Target {
  const id = (raw ?? '').trim();
  if (/^CNT-\d{4,}$/.test(id)) {
    const c = getContent(db, id);
    if (!c) throw new VcError(`没有 ${id} 这条视频`);
    return { kind: 'content', id, name: c.title, studio: themeInStudio(ws, c) };
  }
  if (/^IP-\d{4,}$/.test(id)) {
    const ip = getIp(db, id);
    if (!ip) throw new VcError(`没有 ${id} 这个 IP`);
    return { kind: 'ip', id, name: ip.name };
  }
  throw new VcError(`主题的目标要是视频编号 CNT-XXXX 或 IP 编号 IP-XXXX：${raw}`);
}

/** 新建的主题叫“<目标名>的主题”（名字最多 60 字）。 */
const themeName = (t: Target) => `${[...t.name.trim()].slice(0, 50).join('')}的主题`;

type Spec = { name: string; base: string; overrides: R };

function readSpec(ws: string, rel: string, what: string): Spec {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(abs(ws, rel), 'utf8'));
  } catch (err) {
    throw new VcError(`${what}读不了：${rel}（${err instanceof Error ? err.message : err}）`);
  }
  if (!isObj(data) || typeof data.base !== 'string') throw new VcError(`${what}格式不对（要是 {name, base, overrides}）：${rel}`);
  return { name: typeof data.name === 'string' ? data.name : '', base: data.base, overrides: isObj(data.overrides) ? data.overrides : {} };
}

/** 一个风格（内置或 STY）的 base 和 overrides。 */
function styleSpec(ws: string, style: Style): Spec {
  if (style.kind === 'builtin') return { name: style.name, base: style.id, overrides: {} };
  const spec = readSpec(ws, style.file!, `风格 ${style.id} 的文件`);
  return { ...spec, name: spec.name || style.name };
}

/** 这个 STY 是不是目标的专属主题：来源是 theme:<目标>，而且只有目标直接在用。 */
function isOwnTheme(db: Db, t: Target, style: Style | null): boolean {
  if (!style || style.kind !== 'custom' || style.source !== `theme:${t.id}`) return false;
  const users = styleUsers(db, style.id);
  return t.kind === 'content'
    ? users.ips.length === 0 && users.contents.length === 1 && users.contents[0] === t.id
    : users.contents.length === 0 && users.ips.length === 1 && users.ips[0] === t.id;
}

type Current = { t: Target; theme: Theme; own: Style | null };

function current(db: Db, ws: string, raw: string): Current {
  const t = findTarget(db, ws, raw);
  if (t.kind === 'content' && t.studio) {
    const file = studioTheme(t.id);
    if (existsSync(abs(ws, file))) {
      const spec = readSpec(ws, file, '专家工程的主题');
      return { t, own: null, theme: { target: t.id, mode: 'expert', style: null, from: 'studio', file, name: spec.name || themeName(t), base: spec.base, overrides: spec.overrides } };
    }
    // 工程里还没有 theme.json：先按现在的风格显示，改的时候建出来
    const r = resolveStyle(db, t.id);
    const style = getStyle(db, r.style);
    if (!style) throw new VcError(`${t.id} 用的风格 ${r.style} 不在了（vc style list 看有哪些）`);
    const spec = styleSpec(ws, style);
    return { t, own: null, theme: { target: t.id, mode: 'expert', style: null, from: 'studio', name: themeName(t), base: spec.base, overrides: spec.overrides } };
  }
  let id: string;
  let from: ThemeFrom;
  if (t.kind === 'content') {
    const r = resolveStyle(db, t.id);
    [id, from] = [r.style, r.from];
  } else {
    const ip = getIp(db, t.id)!;
    [id, from] = ip.style ? [ip.style, 'ip'] : [DEFAULT_STYLE, 'default'];
  }
  const style = getStyle(db, id);
  if (!style) throw new VcError(`${t.id} 用的风格 ${id} 不在了（vc style list 看有哪些）`);
  const spec = styleSpec(ws, style);
  return {
    t,
    own: isOwnTheme(db, t, style) ? style : null,
    theme: { target: t.id, mode: 'fast', style: id, from, ...(style.file ? { file: style.file } : {}), name: spec.name, base: spec.base, overrides: spec.overrides },
  };
}

/** vc theme show <CNT|IP>：不调 vc-render。 */
export function getTheme(db: Db, ws: string, target: string): Theme {
  return current(db, ws, target).theme;
}

/** 加上合并好的完整主题（vc-render --print-style；专家工程传 theme.json 的路径）。取不到不报错，resolved 为 null。 */
export async function viewTheme(db: Db, ws: string, env: NodeJS.ProcessEnv, target: string): Promise<ThemeView> {
  const theme = getTheme(db, ws, target);
  // 内置风格、STY 按编号取；专家工程取 theme.json；theme.json 还没建、或改过的风格不是 STY 时按 base 加 overrides 临时校验合并
  const ref = theme.from === 'studio' ? (theme.file ? abs(ws, theme.file) : null) : theme.style;
  try {
    if (ref) {
      const out = await kitJson<{ style?: unknown }>('vc-render', ['--print-style', ref], { workspace: ws, env, timeoutMs: 60_000 });
      return { ...theme, resolved: isObj(out.style) ? out.style : null };
    }
    const resolved = await withTempSpec(ws, { name: theme.name, base: theme.base, overrides: theme.overrides }, (file) =>
      kitJson<{ style?: unknown }>('vc-render', ['--print-style', file], { workspace: ws, env, timeoutMs: 60_000 }),
    );
    return { ...theme, resolved: isObj(resolved.style) ? resolved.style : null };
  } catch (err) {
    return { ...theme, resolved: null, resolvedError: err instanceof Error ? err.message : String(err) };
  }
}

// ---------- 风格 schema ----------

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  description?: string;
};

const SCHEMA_TTL_MS = 60_000;
let schemaCache: { key: string; at: number; schema: JsonSchema } | null = null;

/** vc-render --print-style-schema（runner 里缓存一分钟）。 */
export async function styleSchema(ws: string, env: NodeJS.ProcessEnv): Promise<JsonSchema> {
  const key = env.PATH ?? '';
  if (schemaCache && schemaCache.key === key && Date.now() - schemaCache.at < SCHEMA_TTL_MS) return schemaCache.schema;
  const schema = await kitJson<JsonSchema>('vc-render', ['--print-style-schema'], { workspace: ws, env, timeoutMs: 60_000 });
  if (!isObj(schema)) throw new VcError('vc-render --print-style-schema 的输出不是 JSON Schema');
  schemaCache = { key, at: Date.now(), schema };
  return schema;
}

/** 测试用：清掉 schema 缓存。 */
export function clearSchemaCache(): void {
  schemaCache = null;
}

function members(node: JsonSchema): JsonSchema[] {
  return [node, ...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])].flatMap((n) => (n === node ? [n] : members(n)));
}

/** 字段路径在 schema 里对应的节点；没有这个字段返回 null。 */
export function fieldSchema(schema: JsonSchema, path: string[]): JsonSchema | null {
  let node: JsonSchema = schema;
  for (const key of path) {
    const next = members(node)
      .map((n) => (n.properties && Object.hasOwn(n.properties, key) ? n.properties[key] : null))
      .find(Boolean);
    if (!next) return null;
    node = next;
  }
  return node;
}

type JsonType = 'null' | 'boolean' | 'number' | 'integer' | 'string' | 'array' | 'object';

const jsonType = (v: unknown): JsonType =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string';

function allowedTypes(node: JsonSchema): Set<JsonType> {
  const out = new Set<JsonType>();
  for (const n of members(node)) {
    for (const t of Array.isArray(n.type) ? n.type : n.type ? [n.type] : []) out.add(t as JsonType);
    if (n.const !== undefined) out.add(jsonType(n.const));
    for (const v of n.enum ?? []) out.add(jsonType(v));
  }
  return out;
}

const TYPE_NAMES: Record<JsonType, string> = { null: 'null', boolean: '布尔（true／false）', number: '数字', integer: '整数', string: '文字', array: '列表（JSON）', object: '对象（JSON）' };

/** 命令行给的值按 schema 解析：数字、布尔、对象和列表（写 JSON）；字段能写文字时，不是这些就原样当文字（颜色、枚举）。 */
export function parseValue(node: JsonSchema, raw: string, field = ''): unknown {
  const allowed = allowedTypes(node);
  const text = raw.trim();
  let parsed: unknown;
  let isJson = false;
  try {
    parsed = JSON.parse(text);
    isJson = true;
  } catch {
    isJson = false;
  }
  if (isJson) {
    const t = jsonType(parsed);
    if (allowed.size === 0 || allowed.has(t) || (t === 'number' && allowed.has('integer'))) return parsed;
  }
  if (allowed.size === 0 || allowed.has('string')) return text;
  const want = [...allowed].map((t) => TYPE_NAMES[t]).join('或');
  // 一组字段：提示写到下一层
  const children = members(node).flatMap((n) => Object.keys(n.properties ?? {}));
  const hint = allowed.size === 1 && allowed.has('object') && children.length && field ? `，或者写到下一层：${children.slice(0, 4).map((k) => `${field}.${k}`).join('、')}` : '';
  throw new Error(`要写${want}${hint}（现在是 ${JSON.stringify(raw)}）`);
}

// ---------- 改 overrides ----------

const SEGMENT = /^[A-Za-z_$][\w$]*$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

function splitField(field: string): string[] | null {
  const parts = field.trim().split('.');
  return parts.every((p) => SEGMENT.test(p) && !FORBIDDEN.has(p)) ? parts : null;
}

function deepMerge(base: unknown, over: unknown): unknown {
  if (!isObj(base) || !isObj(over)) return over;
  const out: R = { ...base };
  for (const [k, v] of Object.entries(over)) if (!FORBIDDEN.has(k)) out[k] = deepMerge(base[k], v);
  return out;
}

function setPath(obj: R, path: string[], value: unknown): void {
  let node = obj;
  for (const key of path.slice(0, -1)) {
    if (!isObj(node[key])) node[key] = {};
    node = node[key] as R;
  }
  const last = path[path.length - 1];
  node[last] = isObj(value) && isObj(node[last]) ? deepMerge(node[last], value) : value;
}

/** 去掉一个字段的覆盖，顺手删掉因此变空的上级对象。 */
function deletePath(obj: R, path: string[]): void {
  const [head, ...rest] = path;
  if (!Object.hasOwn(obj, head)) return;
  if (!rest.length) {
    delete obj[head];
    return;
  }
  const child = obj[head];
  if (!isObj(child)) return;
  deletePath(child, rest);
  if (!Object.keys(child).length) delete obj[head];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 校验 ----------

async function withTempSpec<T>(ws: string, spec: Spec, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = abs(ws, '.video-core/tmp');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `theme-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
  writeFileSync(file, JSON.stringify(spec, null, 2) + '\n');
  try {
    return await fn(file);
  } finally {
    rmSync(file, { force: true });
  }
}

/** vc-render --check-style 的 stderr → 每个字段一条（“overrides.fonts.title：原因（现在是 …）”）。认不出就整段当一条。 */
export function parseCheckErrors(text: string): FieldError[] {
  const fields: FieldError[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*overrides(?:\.([^：\s]+))?：(.+)$/.exec(line);
    if (m) fields.push({ field: m[1] ?? '', reason: m[2].trim() });
    else {
      const top = /^\s*(name|base)：(.+)$/.exec(line);
      if (top) fields.push({ field: top[1], reason: top[2].trim() });
    }
  }
  if (!fields.length) fields.push({ field: '', reason: tail(text.replace(/^vc-render：(失败：)?/gm, ''), 600) || '没通过 vc-render --check-style' });
  return fields;
}

async function checkSpec(ws: string, env: NodeJS.ProcessEnv, spec: Spec): Promise<void> {
  const out = await withTempSpec(ws, spec, (file) => runKit('vc-render', ['--check-style', file], { workspace: ws, env, timeoutMs: 120_000 }));
  if (out.code !== 0) throw new ThemeError(parseCheckErrors(out.stderr || out.stdout));
}

// ---------- 改主题 ----------

/** set：字段 → 值（命令行是字符串，按 schema 解析；接口给的已经是 JSON 值时原样用）；reset：要去掉覆盖的字段，true 全去掉。先 reset 再 set。 */
export type ThemeChange = { set?: Record<string, unknown>; reset?: string[] | true };

/**
 * 风格编号换了（第一次建专属主题、指过去）：vc-render 按 props.json 的 style 出片（vc-studio new --from props 也按它取主题），
 * 所以受影响的、主题不在专家工程里的视频（目标视频；IP 的话是它没单独设风格的视频）的 data/media/<CNT>/edit/props.json
 * 还写着旧编号（没写算 clean）的，改成新编号。
 */
function syncProps(db: Db, ws: string, t: Target, oldId: string, newId: string): string[] {
  const contents =
    t.kind === 'content'
      ? [t.id]
      : db
          .all<{ id: string; mode: ContentMode }>('SELECT id, mode FROM content WHERE ip_id = ? AND style IS NULL ORDER BY id', t.id)
          .filter((c) => !themeInStudio(ws, c))
          .map((r) => r.id);
  const out: string[] = [];
  for (const cnt of contents) {
    const rel = `data/media/${cnt}/edit/props.json`;
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(abs(ws, rel), 'utf8'));
    } catch {
      continue;
    }
    if (!isObj(data) || (data.style ?? DEFAULT_STYLE) !== oldId) continue;
    data.style = newId;
    try {
      writeFileAtomic(abs(ws, rel), JSON.stringify(data, null, 2) + '\n');
      out.push(rel);
    } catch (err) {
      console.error(`[vc theme] ${rel} 的 style 没改成 ${newId}：${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}

/** 改主题；没通过校验抛 ThemeError（每个字段的原因），什么都不写。返回改完的主题。 */
export async function changeTheme(db: Db, ws: string, env: NodeJS.ProcessEnv, target: string, change: ThemeChange): Promise<ThemeChanged> {
  const cur = current(db, ws, target);
  const errors: FieldError[] = [];
  let overrides = structuredClone(cur.theme.overrides);
  if (change.reset === true) overrides = {};
  else {
    for (const field of change.reset ?? []) {
      const path = splitField(field);
      if (!path) errors.push({ field, reason: '字段名不对（写风格 schema 的路径，如 fonts.title）' });
      else deletePath(overrides, path);
    }
  }
  const sets = Object.entries(change.set ?? {});
  if (sets.length) {
    const schema = await styleSchema(ws, env);
    for (const [field, raw] of sets) {
      const path = splitField(field);
      if (!path) {
        errors.push({ field, reason: '字段名不对（写风格 schema 的路径，如 fonts.title、colors.accent）' });
        continue;
      }
      if (path.length === 1 && path[0] === 'name') {
        errors.push({ field, reason: '主题的名字不在这里改（要存成模板用 vc theme save --name）' });
        continue;
      }
      const node = fieldSchema(schema, path);
      if (!node) {
        errors.push({ field, reason: '没有这个字段（能改的字段见 vc-render --print-style-schema）' });
        continue;
      }
      try {
        setPath(overrides, path, typeof raw === 'string' ? parseValue(node, raw, field) : raw);
      } catch (err) {
        errors.push({ field, reason: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  if (errors.length) throw new ThemeError(errors);
  if (same(overrides, cur.theme.overrides)) return cur.theme;

  const { t } = cur;
  if (cur.theme.from === 'studio') {
    const spec = { name: cur.theme.name, base: cur.theme.base, overrides };
    await checkSpec(ws, env, spec);
    writeFileAtomic(abs(ws, studioTheme(t.id)), JSON.stringify(spec, null, 2) + '\n');
    return getTheme(db, ws, t.id);
  }
  if (cur.own) {
    const spec = { name: cur.theme.name, base: cur.theme.base, overrides };
    await checkSpec(ws, env, spec);
    writeFileAtomic(abs(ws, cur.own.file!), JSON.stringify(spec, null, 2) + '\n');
    db.run('UPDATE style SET updated_at = ? WHERE id = ?', isoTime(), cur.own.id);
    return getTheme(db, ws, t.id);
  }
  // 还没有专属主题：新建一个 STY，让这条视频（或 IP）指过去
  const name = themeName(t);
  const spec = { name, base: cur.theme.base, overrides };
  await checkSpec(ws, env, spec);
  const created = registerStyle(db, ws, {
    spec,
    name,
    base: spec.base,
    source: `theme:${t.id}`,
    then: (id) => db.run(`UPDATE ${t.kind === 'content' ? 'content' : 'ip'} SET style = ?, updated_at = ? WHERE id = ?`, id, isoTime(), t.id),
  });
  const updatedProps = cur.theme.style ? syncProps(db, ws, t, cur.theme.style, created.id) : [];
  return { ...getTheme(db, ws, t.id), ...(updatedProps.length ? { updatedProps } : {}) };
}

/** vc theme save：把现在的主题存成新的客户模板（STY），别的视频和 IP 可以直接用；目标自己的主题不变。 */
export async function saveTheme(db: Db, ws: string, env: NodeJS.ProcessEnv, target: string, rawName: string): Promise<Style> {
  const name = (rawName ?? '').trim();
  if (!name) throw new VcError('缺少 --name');
  if ([...name].length > 60) throw new VcError('名字最多 60 个字');
  const { t, theme } = current(db, ws, target);
  const spec = { name, base: theme.base, overrides: theme.overrides };
  await checkSpec(ws, env, spec);
  return registerStyle(db, ws, { spec, name, base: spec.base, source: `存自 ${t.id} 的主题` });
}

// ---------- 字体库 ----------

export type Font = { id: string; name: string; use?: unknown; license?: string; available: boolean };

/** vc-render --list-fonts → [{id, name, use, license, available}]。 */
export async function listFonts(ws: string, env: NodeJS.ProcessEnv): Promise<Font[]> {
  const list = await kitJson<unknown>('vc-render', ['--list-fonts'], { workspace: ws, env, timeoutMs: 60_000 });
  if (!Array.isArray(list)) throw new VcError('vc-render --list-fonts 的输出不是列表');
  return list.filter(isObj).map((f) => ({ ...f, id: String(f.id), name: String(f.name ?? f.id), available: Boolean(f.available) })) as Font[];
}

/** vc-render --font-sheet 出字体预览图 data/media/_styles/fonts.jpg，返回相对路径。 */
export async function makeFontSheet(ws: string, env: NodeJS.ProcessEnv): Promise<string> {
  mkdirSync(abs(ws, PREVIEW_DIR), { recursive: true });
  await kitJson('vc-render', ['--font-sheet', '--out', abs(ws, FONT_SHEET)], { workspace: ws, env, timeoutMs: 10 * 60_000 });
  if (!existsSync(abs(ws, FONT_SHEET))) throw new VcError(`vc-render 说成功了，但没有生成 ${FONT_SHEET}`);
  return FONT_SHEET;
}
