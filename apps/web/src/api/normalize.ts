// 档案类接口（内容、决策、IP、账号）的字段名在 runner 实现前只在 docs/mvp.md 里有中文描述，
// 这里把几种可能的写法规整成前端用的形状，接口定下来以后也不怕小的命名出入。
import type {
  AccountRecord,
  ContentDetail,
  ContentFile,
  ContentItem,
  DecisionRecord,
  FinalVersion,
  FontRecord,
  IpRecord,
  KnowledgeText,
  Material,
  MaterialStep,
  ModeSwitch,
  SessionMeta,
  StudioReadiness,
  StudioSelection,
  StudioState,
  StudioVersion,
  StyleFrom,
  StyleRecord,
  ThemeField,
  ThemeInfo,
  VideoMode,
} from './types.ts';

type Raw = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

function pick(r: Raw, ...keys: string[]): unknown {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== '') return r[k];
  return null;
}

/** 值可能是编号字符串，也可能是 {id, name} 这样的对象。 */
function ref(v: unknown, nameKeys: string[] = ['name']): { id: string | null; name: string | null } {
  if (v && typeof v === 'object') {
    const o = v as Raw;
    return { id: str(o.id), name: str(pick(o, ...nameKeys)) };
  }
  return { id: str(v), name: null };
}

/** 快速还是专家：只有明确是 expert 才算专家，别的（没给、老 runner）都当快速。 */
export function videoMode(v: unknown): VideoMode {
  return v === 'expert' ? 'expert' : 'fast';
}

/** 专家工程准备到哪了：只认 ready／preparing／none，别的当没给。 */
export function studioReadiness(v: unknown): StudioReadiness | undefined {
  return v === 'ready' || v === 'preparing' || v === 'none' ? v : undefined;
}

/** `POST /api/contents/:cnt/mode` 的返回 {id, mode, studio}；studio 没给时按模式猜（快速的没有工程）。 */
export function normalizeModeSwitch(raw: unknown, id: string): ModeSwitch {
  const r = raw && typeof raw === 'object' ? (raw as Raw) : {};
  const mode = videoMode(r.mode);
  return { id: str(r.id) || id, mode, studio: studioReadiness(r.studio) ?? 'none' };
}

export function normalizeContent(raw: unknown): ContentItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const id = str(r.id);
  if (!id) return null;
  const ip = ref(pick(r, 'ip', 'ipId', 'ip_id'));
  const account = ref(pick(r, 'account', 'accountId', 'account_id'), ['handle', 'name']);
  return {
    id,
    title: str(pick(r, 'title', 'planned_title')),
    stage: str(r.stage),
    status: str(pick(r, 'status', 'stage_status')),
    next: str(pick(r, 'next', 'next_action', 'nextAction')),
    ip: ip.id,
    ipName: ip.name ?? str(r.ipName),
    account: account.id,
    accountName: account.name ?? str(r.accountName),
    platform: str(r.platform),
    // 列表接口里是这条视频指定的风格编号；详情接口里是 {id, name, from}，另存在 styleInfo
    style: typeof r.style === 'string' ? r.style : null,
    mode: videoMode(r.mode),
    ...(studioReadiness(r.studio) ? { studio: studioReadiness(r.studio) } : {}),
    createdAt: str(pick(r, 'createdAt', 'created_at')),
    updatedAt: str(pick(r, 'updatedAt', 'updated_at')),
  };
}

const FILE_KINDS = ['topics', 'brief', 'script', 'recording-guide', 'storyboard', 'production-plan', 'final'];

/** 按文件名认成果类型（runner 给了 kind 就用它的）。 */
export function fileKind(name: string): string {
  const base = name.replace(/^.*\//, '').replace(/\.[^.]+$/, '').toLowerCase();
  return FILE_KINDS.includes(base) ? base : 'other';
}

function normalizeFile(raw: unknown): ContentFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const path = str(r.path);
  if (!path) return null;
  const name = str(r.name) || path.replace(/^.*\//, '');
  return { name, path, kind: str(r.kind) || fileKind(name), updatedAt: str(pick(r, 'updatedAt', 'mtime', 'updated_at')) };
}

function normalizeFinal(raw: unknown, i: number): FinalVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const video = str(r.video);
  const cover = str(r.cover);
  if (!video && !cover) return null;
  return { version: str(r.version) || `v${String(i + 1).padStart(3, '0')}`, video, cover };
}

const FROM: Record<string, StyleFrom> = { content: 'content', ip: 'ip', default: 'default' };

export function normalizeContentDetail(raw: unknown): ContentDetail | null {
  const base = normalizeContent(raw);
  if (!base) return null;
  const r = raw as Raw;
  const s = r.style && typeof r.style === 'object' ? (r.style as Raw) : null;
  const sid = s ? str(s.id) : null;
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    ...base,
    style: s ? (s.from === 'content' ? sid : null) : base.style,
    styleInfo: s && sid ? { id: sid, name: str(s.name) || sid, from: FROM[String(s.from)] || 'default' } : null,
    files: normalizeList(arr(r.files), normalizeFile),
    uploads: normalizeList(arr(r.uploads), normalizeMaterial),
    roughCut: str(pick(r, 'roughCut', 'rough_cut')),
    finals: arr(r.finals).map(normalizeFinal).filter((x): x is FinalVersion => x !== null),
    decisions: normalizeList(arr(r.decisions), normalizeDecision),
    sessions: arr(r.sessions).filter((x): x is SessionMeta => !!x && typeof x === 'object' && typeof (x as SessionMeta).id === 'string'),
  };
}

export function normalizeStyle(raw: unknown): StyleRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const id = str(r.id);
  if (!id) return null;
  return { id, name: str(r.name) || id, kind: str(r.kind) || (/^STY-/.test(id) ? 'custom' : 'builtin'), base: str(r.base), owner: str(r.owner), preview: str(r.preview), doc: str(r.doc) };
}

export function normalizeDecision(raw: unknown): DecisionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const id = str(pick(r, 'id', 'decisionId', 'decision_id'));
  if (!id) return null;
  return {
    id,
    kind: str(pick(r, 'kind', 'type')) || '其他',
    title: str(r.title) || '',
    status: str(r.status) || '',
    content: ref(pick(r, 'content', 'contentId', 'content_id')).id,
    createdAt: str(pick(r, 'createdAt', 'openedAt', 'created_at', 'opened_at', 'ts')),
    decidedAt: str(pick(r, 'decidedAt', 'closedAt', 'decided_at', 'closed_at')),
    page: str(pick(r, 'page', 'pagePath', 'page_path', 'path')),
  };
}

export function normalizeIp(raw: unknown): IpRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const id = str(r.id);
  return id ? { id, name: str(pick(r, 'name', 'title')) || id, doc: str(r.doc), style: str(r.style) } : null;
}

export function normalizeAccount(raw: unknown): AccountRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const id = str(r.id);
  if (!id) return null;
  return {
    id,
    ip: ref(pick(r, 'ip', 'ipId', 'ip_id')).id,
    platform: str(r.platform) || '',
    handle: str(pick(r, 'handle', 'name')) || id,
    url: str(r.url),
  };
}

export function normalizeList<T>(list: unknown[], fn: (r: unknown) => T | null): T[] {
  return list.map(fn).filter((x): x is T => x !== null);
}

const PLATFORM: Record<string, string> = { douyin: '抖音', xiaohongshu: '小红书', shipinhao: '视频号' };

export function platformName(p: string): string {
  return PLATFORM[p] || p;
}

/* ---------- 素材／知识库条目 ---------- */

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null);

/** 发布时间：ISO、yt-dlp 的 upload_date（20261020）或秒级时间戳都收，统一成 ISO。 */
function dateOf(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const s = str(v);
  if (!s) return null;
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
}

/** 按文件名认文字的类型：平台字幕、转写、网页正文、分析笔记。 */
export function textKind(path: string): KnowledgeText['kind'] {
  const base = path.replace(/^.*\//, '').toLowerCase();
  if (/^(captions?|subtitles?)[^/]*\.(srt|vtt)$/.test(base)) return 'captions';
  if (/^(transcript|words)[^/]*\.(srt|vtt|txt|md|json)$/.test(base)) return 'transcript';
  if (/^(article|body|content|正文)[^/]*\.(md|txt|html?)$/.test(base)) return 'article';
  if (/^evidence[^/]*\.md$/.test(base)) return 'evidence';
  if (/\.(srt|vtt)$/.test(base)) return 'transcript';
  return 'other';
}

const TEXT_KINDS = ['captions', 'transcript', 'article', 'evidence', 'other'];

function normalizeTexts(r: Raw, origin: string): KnowledgeText[] {
  const out: KnowledgeText[] = [];
  const add = (path: string | null, kind: unknown, text: unknown) => {
    const k = typeof kind === 'string' && TEXT_KINDS.includes(kind) ? (kind as KnowledgeText['kind']) : path ? textKind(path) : origin === 'article' ? 'article' : 'transcript';
    const t = typeof text === 'string' ? text : null;
    if (!path && t === null) return;
    if (path && out.some((x) => x.path === path)) return;
    out.push({ path: path || '', kind: k, ...(t !== null ? { text: t } : {}) });
  };
  const raw = r.texts;
  if (Array.isArray(raw)) {
    for (const t of raw) {
      if (typeof t === 'string') add(t, null, null);
      else if (obj(t)) {
        const o = t as Raw;
        add(str(pick(o, 'path', 'file')), pick(o, 'kind', 'type'), pick(o, 'text', 'content', 'body'));
      }
    }
  } else if (obj(raw)) {
    // {captions: "…/captions.srt", transcript: "…"} 这种按类型给路径的写法
    for (const [k, v] of Object.entries(raw as Raw)) {
      if (typeof v === 'string') add(v, k === 'body' ? 'article' : k, null);
      else if (obj(v)) add(str((v as Raw).path), k, pick(v as Raw, 'text', 'content'));
    }
  }
  const outputs = obj(r.outputs);
  if (outputs) for (const k of ['captions', 'transcript', 'article', 'evidence']) if (typeof outputs[k] === 'string') add(outputs[k] as string, k, null);
  // 详情接口另给一份全文（runner：字幕、转写按“[01:02] …”一行一句，文章是正文）：有文本文件路径时按文件显示（字幕带时间、正文按 Markdown），
  // 没有路径（比如只有简介）才用这份全文
  const full = pick(r, 'text', 'fullText', 'full_text');
  if (typeof full === 'string' && full && !out.some((t) => t.text || (t.path && t.kind !== 'evidence'))) add(null, origin === 'article' ? 'article' : 'transcript', full);
  return out;
}

function normalizeStats(r: Raw): Material['stats'] {
  const s = obj(r.stats) || {};
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const v = num(s[k] ?? r[k]);
      if (v !== null) return v;
    }
    return null;
  };
  const out: NonNullable<Material['stats']> = {};
  const views = get('views', 'view_count', 'play_count', 'plays');
  const likes = get('likes', 'like_count', 'digg_count');
  const comments = get('comments', 'comment_count');
  const collects = get('collects', 'collect_count', 'favorites', 'favorite_count');
  const shares = get('shares', 'share_count', 'repost_count', 'reposts');
  if (views !== null) out.views = views;
  if (likes !== null) out.likes = likes;
  if (comments !== null) out.comments = comments;
  if (collects !== null) out.collects = collects;
  if (shares !== null) out.shares = shares;
  return Object.keys(out).length ? out : null;
}

const STATUS_ALIAS: Record<string, string> = { needs_upload: 'needs_upload', 'needs-upload': 'needs_upload', 需要客户上传: 'needs_upload', failed: 'error', 出错: 'error', 排队中: 'queued', 处理中: 'processing', 完成: 'done', running: 'processing', pending: 'queued' };

function normalizeCustomerUpload(v: unknown): Material['customerUpload'] {
  const o = obj(v);
  const file = o ? str(pick(o, 'file', 'path')) : null;
  if (!o || !file) return null;
  return { name: str(o.name) || file.replace(/^.*\//, ''), file, size: num(o.size) ?? 0, uploadedAt: str(pick(o, 'uploadedAt', 'uploaded_at')) };
}

/** 素材记录（也是知识库条目）：`/api/materials`、`/api/knowledge`、上传返回、视频详情里的 uploads 都走这里。 */
export function normalizeMaterial(raw: unknown): Material | null {
  const r = obj(raw);
  if (!r) return null;
  const id = str(r.id);
  if (!id) return null;
  const outputs = obj(r.outputs) || {};
  const sourceUrl = str(pick(r, 'sourceUrl', 'source_url', 'webpage_url', 'url'));
  const platform = str(pick(r, 'platform', 'extractor'));
  const rawOrigin = str(r.origin);
  // runner 早期的 origin 是上传渠道（upload／scan／legacy），都算上传
  let origin = 'upload';
  if (rawOrigin === 'link' || rawOrigin === 'article') origin = rawOrigin;
  else if (!rawOrigin && sourceUrl) origin = platform && /douyin|xiaohongshu|bilibili|youtube/i.test(platform) ? 'link' : 'article';
  const path = str(r.path) || '';
  const title = str(r.title);
  const status = str(r.status) || 'done';
  const meta = obj(r.meta);
  const steps: MaterialStep[] = list(r.steps)
    .map((x) => obj(x))
    .filter((x): x is Raw => !!x && !!str(x.name))
    .map((x) => ({ name: str(x.name)!, status: str(x.status) || 'pending', detail: str(x.detail) }));
  const sheets = list(pick(r, 'sheets', 'contactSheets', 'contact_sheets'))
    .map((x) => (typeof x === 'string' ? x : obj(x) ? str((x as Raw).path) : null))
    .filter((x): x is string => !!x);
  if (!sheets.length && typeof outputs.sheet === 'string') sheets.push(outputs.sheet);
  const usedBy = list(pick(r, 'usedBy', 'used_by'))
    .map((x) => (typeof x === 'string' ? x : obj(x) ? str((x as Raw).id) : null))
    .filter((x): x is string => !!x);
  const duration = num(pick(r, 'duration', 'duration_s')) ?? (meta ? num(meta.duration) : null);
  return {
    id,
    name: str(r.name) || title || path.replace(/^.*\//, '') || sourceUrl || id,
    scope: str(r.scope) || '_inbox',
    kind: str(r.kind) || (origin === 'link' ? 'video' : origin === 'article' ? 'doc' : 'other'),
    path,
    size: num(r.size) ?? 0,
    status: STATUS_ALIAS[status] || status,
    steps,
    thumbnail: str(pick(r, 'thumbnail', 'thumb')) || str(outputs.thumb) || undefined,
    meta: meta ? { duration: num(meta.duration), width: num(meta.width), height: num(meta.height) } : undefined,
    error: str(r.error),
    createdAt: str(pick(r, 'createdAt', 'created_at', 'created', 'addedAt', 'fetchedAt', 'fetched_at')),
    origin,
    platform,
    sourceUrl,
    title,
    uploader: str(pick(r, 'uploader', 'author', 'siteName', 'site_name', 'site')),
    publishedAt: dateOf(pick(r, 'publishedAt', 'published_at', 'upload_date', 'timestamp')),
    duration,
    stats: normalizeStats(r),
    cover: str(pick(r, 'cover', 'coverPath', 'cover_path')) || str(outputs.cover),
    texts: normalizeTexts(r, origin),
    sheets,
    videoDeleted: r.videoDeleted === true || r.video_deleted === true,
    usedBy,
    chars: num(pick(r, 'chars', 'wordCount', 'word_count', 'words')),
    message: str(pick(r, 'customerMessage', 'customer_message', 'message', 'reason')),
    errorCode: str(pick(r, 'errorCode', 'error_code')),
    // 详情接口：原视频现在的路径（重新导入后还没删时有）
    videoPath: str(r.video) || (typeof outputs.video === 'string' ? outputs.video : null),
    customerUpload: normalizeCustomerUpload(pick(r, 'customerUpload', 'customer_upload')),
  };
}

/* ---------- 主题、字体库、视频工作台 ---------- */

export const THEME_FIELDS: ThemeField[] = ['fonts.title', 'fonts.body', 'colors.accent', 'colors.accent2'];

/** 按字段路径取值：扁平写法（{"fonts.title": …}）和嵌套写法（{fonts: {title: …}}）都认。 */
export function valueAt(o: unknown, path: string): unknown {
  const r = obj(o);
  if (!r) return undefined;
  if (r[path] !== undefined) return r[path];
  let cur: unknown = r;
  for (const k of path.split('.')) {
    const c = obj(cur);
    if (!c) return undefined;
    cur = c[k];
  }
  return cur;
}

/** `GET /api/themes/:target`、PATCH 的返回（`vc theme show`：{target, mode, style, from, file?, base, overrides}）。合并后的值（resolved）是可选的。 */
export function normalizeTheme(raw: unknown, target = ''): ThemeInfo | null {
  const r0 = obj(raw);
  if (!r0) return null;
  // 有的写法包一层 {theme: {...}}
  const r = obj(r0.theme) && !r0.overrides ? (r0.theme as Raw) : r0;
  const style = r.style;
  const so = obj(style);
  const overrides = obj(r.overrides) || {};
  const resolved = obj(pick(r, 'resolved', 'effective', 'values', 'merged'));
  const fields = {} as ThemeInfo['fields'];
  for (const f of THEME_FIELDS) {
    const own = str(valueAt(overrides, f));
    fields[f] = { value: own ?? str(valueAt(resolved, f)), overridden: own !== null };
  }
  return {
    target: str(r.target) || target,
    mode: videoMode(r.mode),
    style: so ? str(so.id) : str(style),
    styleName: so ? str(so.name) : str(pick(r, 'styleName', 'name')),
    from: str(r.from),
    file: str(r.file),
    base: str(r.base),
    fields,
  };
}

/** `GET /api/fonts` 的一项。use 可能是一句话，也可能是几个用处的列表。 */
export function normalizeFont(raw: unknown): FontRecord | null {
  const r = obj(raw);
  const id = r ? str(r.id) : null;
  if (!r || !id) return null;
  const use = Array.isArray(r.use) ? r.use.filter((x): x is string => typeof x === 'string').join('、') || null : str(r.use);
  return {
    id,
    name: str(r.name) || id,
    use,
    license: str(r.license),
    available: r.available !== false,
    preview: str(pick(r, 'preview', 'image', 'sample')),
  };
}

function normalizeSelection(raw: unknown): StudioSelection | null {
  const r = obj(raw);
  if (!r) return null;
  const seq = num(r.seq);
  const frame = num(r.frame);
  if (seq === null || frame === null) return null;
  const element = str(r.element);
  return {
    seq,
    frame: Math.max(0, Math.round(frame)),
    composition: str(r.composition),
    element,
    label: str(r.label) || element || '画面',
    source: str(r.source),
    image: str(pick(r, 'image', 'path', 'screenshot')),
  };
}

/** `GET /api/studio/:cnt` → {running, starting?, url?, selection?}。 */
export function normalizeStudio(raw: unknown): StudioState {
  const r = obj(raw) || {};
  return { running: r.running === true, starting: r.starting === true, url: str(r.url), selection: normalizeSelection(r.selection) };
}

/** `GET /api/studio/:cnt/versions` 的一项：{version, at, files}，files 是文件列表或个数。 */
export function normalizeVersion(raw: unknown): StudioVersion | null {
  const r = obj(raw);
  if (!r) return null;
  const version = str(r.version);
  if (!version) return null;
  const names = Array.isArray(r.files) ? r.files.map((x) => (typeof x === 'string' ? x : obj(x) ? str((x as Raw).path) : null)).filter((x): x is string => !!x) : [];
  return { version, at: str(pick(r, 'at', 'createdAt', 'created_at', 'time')), files: names, fileCount: Array.isArray(r.files) ? names.length : (num(r.files) ?? 0) };
}
