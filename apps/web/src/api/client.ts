// 只和同源的 /api/* 打交道；server 按 cookie 转发到客户自己的 runner。
import { normalizeIntentLabels } from '../lib/intents.ts';
import { fileUrl } from '../lib/paths.ts';
import { themeErrors } from '../lib/theme.ts';
import {
  normalizeAccount,
  normalizeContent,
  normalizeContentDetail,
  normalizeDecision,
  normalizeFont,
  normalizeIp,
  normalizeList,
  normalizeMaterial,
  normalizeModeSwitch,
  normalizeStudio,
  normalizeStyle,
  normalizeTheme,
  normalizeVersion,
} from './normalize.ts';
import type {
  AccountRecord,
  ContentDetail,
  ContentItem,
  DecisionRecord,
  FontRecord,
  IpRecord,
  Material,
  ModeSwitch,
  SendBody,
  SessionEvent,
  SessionMeta,
  StudioState,
  StudioVersion,
  StyleRecord,
  ThemeInfo,
  ThemePatch,
  Usage,
} from './types.ts';

export interface KnowledgeFilter {
  origin?: string;
  scope?: string;
  q?: string;
}

export class ApiError extends Error {
  status: number;
  /** 逐项的原因（改主题失败时每个字段一行），没有就是空表 */
  reasons: string[];
  constructor(status: number, message: string, reasons: string[] = []) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

/** 几种要让客户看懂的状态码，统一一句话。 */
export function errorText(status: number, fallback?: string): string {
  switch (status) {
    case 401:
      // 令牌对不上：用工作台启动时打印的链接重新打开
      return '链接失效了，请用工作台启动时打印的链接重新打开';
    case 409:
      // runner 在网页这边一轮没跑完、或别处（终端里）正在跑这个会话时都回 409，正文里有具体原因
      return fallback || '这个会话正在处理中';
    case 413:
      return '文件太大';
    case 0:
      return '连不上服务器，请稍后再试';
    default:
      if (fallback) return fallback;
      if (status === 502) return '工作台暂时连不上，请稍后再试';
      if (status === 504) return '工作台响应超时，请稍后再试';
      return `请求失败（${status}）`;
  }
}

type Listener = () => void;
const unauthorized = new Set<Listener>();

/** 任何请求拿到 401 都通知一次，App 据此整页提示换链接。 */
export function onUnauthorized(fn: Listener): () => void {
  unauthorized.add(fn);
  return () => unauthorized.delete(fn);
}

export function reportStatus(status: number): void {
  if (status === 401) unauthorized.forEach((fn) => fn());
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError(0, errorText(0));
  }
  if (!res.ok) {
    reportStatus(res.status);
    let detail: string | undefined;
    try {
      const body = (await res.json()) as { error?: unknown; customerMessage?: unknown };
      // 有给客户的话（如导入失败的 customerMessage）就用它，比 error 更好懂
      if (typeof body.customerMessage === 'string' && body.customerMessage) detail = body.customerMessage;
      else if (typeof body.error === 'string') detail = body.error;
    } catch {
      /* 没有 JSON 正文 */
    }
    throw new ApiError(res.status, errorText(res.status, detail));
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** 列表接口可能直接返回数组，也可能包一层对象；两种都收。 */
function list<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const inner = (data as Record<string, unknown>)[key] ?? (data as Record<string, unknown>).items;
    if (Array.isArray(inner)) return inner as T[];
  }
  return [];
}

const seg = (id: string) => encodeURIComponent(id);

/** 切回快速被拒（409）而 runner 没给原因时的说法，同 docs/mvp.md。 */
const MODE_LOCKED = '这条视频已经在视频工作台里精修过，不能退回快速模式';

/** 发一个 JSON 请求，失败时把正文也带回来（改主题的 400 里有逐项原因）。 */
async function requestBody(path: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError(0, errorText(0));
  }
  let body: unknown = null;
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    /* 没有 JSON 正文 */
  }
  if (!res.ok) reportStatus(res.status);
  return { status: res.status, body };
}

export const api = {
  sessions: async (content?: string) =>
    list<SessionMeta>(await request<unknown>(content ? `/api/sessions?content=${encodeURIComponent(content)}` : '/api/sessions'), 'sessions'),
  /** 新建网页会话；在视频详情页里建的绑到这条视频。 */
  createSession: (content?: string | null) => request<{ id: string }>('/api/sessions', json('POST', content ? { content } : {})),
  events: async (id: string, after = 0) =>
    list<SessionEvent>(await request<unknown>(`/api/sessions/${seg(id)}/events?after=${after}`), 'events'),
  send: (id: string, body: SendBody) => request<unknown>(`/api/sessions/${seg(id)}/messages`, json('POST', body)),
  stop: (id: string) => request<{ ok?: boolean; stopping?: boolean } | null>(`/api/sessions/${seg(id)}/stop`, json('POST', {})),
  materials: async (): Promise<Material[]> => normalizeList(list<unknown>(await request<unknown>('/api/materials'), 'materials'), normalizeMaterial),
  /**
   * 知识库列表（GET /api/knowledge?origin=&scope=&q=）。runner 还没有这个接口（404）时退回 /api/materials，
   * 返回 fallback: true，筛选和搜索由前端自己做。
   */
  knowledge: async (filter: KnowledgeFilter = {}): Promise<{ items: Material[]; fallback: boolean }> => {
    const q = new URLSearchParams();
    if (filter.origin) q.set('origin', filter.origin);
    if (filter.scope) q.set('scope', filter.scope);
    if (filter.q) q.set('q', filter.q);
    const qs = q.toString();
    try {
      return { items: normalizeList(list<unknown>(await request<unknown>(`/api/knowledge${qs ? `?${qs}` : ''}`), 'items'), normalizeMaterial), fallback: false };
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      return { items: await api.materials(), fallback: true };
    }
  },
  /** 一条知识库条目的详情（带全文文本）；接口还没有时从列表里找。 */
  knowledgeItem: async (id: string): Promise<Material> => {
    try {
      const raw = await request<unknown>(`/api/knowledge/${seg(id)}`);
      const r = raw && typeof raw === 'object' && 'item' in (raw as object) ? (raw as { item: unknown }).item : raw;
      const m = normalizeMaterial(r);
      if (!m) throw new ApiError(404, '没有这条资料');
      return m;
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      const m = (await api.materials()).find((x) => x.id === id);
      if (!m) throw new ApiError(404, '知识库里没有这条');
      return m;
    }
  },
  /** 贴链接导入：后台流水线，不经过数字员工。去重时返回已有的那条。 */
  addKnowledge: async (url: string, scope?: string | null): Promise<{ id: string; status: string; existing: boolean; item: Material | null }> => {
    let res: Response;
    try {
      res = await fetch('/api/knowledge', { credentials: 'same-origin', ...json('POST', scope ? { url, scope } : { url }) });
    } catch {
      throw new ApiError(0, errorText(0));
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      /* 没有 JSON 正文 */
    }
    if (!res.ok) {
      reportStatus(res.status);
      const msg = typeof body?.customerMessage === 'string' && body.customerMessage ? body.customerMessage : typeof body?.error === 'string' ? body.error : undefined;
      throw new ApiError(res.status, errorText(res.status, msg));
    }
    // runner 返回整条记录：新建 201，去重（已经在知识库里）200
    const item = normalizeMaterial(body && 'item' in body ? body.item : body);
    const id = item?.id || (typeof body?.id === 'string' ? body.id : '');
    if (!id) throw new ApiError(500, '导入请求发出去了，但没拿到编号');
    return { id, status: item?.status || (typeof body?.status === 'string' ? body.status : 'queued'), existing: res.status === 200 || body?.existing === true, item };
  },
  contents: async (): Promise<ContentItem[]> => normalizeList(list<unknown>(await request<unknown>('/api/contents'), 'contents'), normalizeContent),
  decisions: async (filter: { content?: string; status?: string } = {}): Promise<DecisionRecord[]> => {
    const q = new URLSearchParams();
    if (filter.content) q.set('content', filter.content);
    if (filter.status) q.set('status', filter.status);
    const qs = q.toString();
    return normalizeList(list<unknown>(await request<unknown>(`/api/decisions${qs ? `?${qs}` : ''}`), 'decisions'), normalizeDecision);
  },
  content: async (id: string): Promise<ContentDetail> => {
    const d = normalizeContentDetail(await request<unknown>(`/api/contents/${seg(id)}`));
    if (!d) throw new ApiError(404, '没有这条视频');
    return d;
  },
  /**
   * 切换这条视频的模式（视频面板上点，不经过数字员工）：返回 {id, mode, studio}。
   * 切回快速时这条视频已经有专家工程，runner 回 409，ApiError.message 是 runner 给的原因。
   */
  setMode: async (id: string, mode: 'fast' | 'expert'): Promise<ModeSwitch> => {
    const r = await requestBody(`/api/contents/${seg(id)}/mode`, json('POST', { mode }));
    if (r.status < 200 || r.status >= 300) {
      const msg = r.body && typeof (r.body as { error?: unknown }).error === 'string' ? (r.body as { error: string }).error : undefined;
      throw new ApiError(r.status, r.status === 409 ? msg || MODE_LOCKED : errorText(r.status, msg));
    }
    return normalizeModeSwitch(r.body, id);
  },
  styles: async (): Promise<StyleRecord[]> => normalizeList(list<unknown>(await request<unknown>('/api/styles'), 'styles'), normalizeStyle),
  ips: async (): Promise<IpRecord[]> => normalizeList(list<unknown>(await request<unknown>('/api/ips'), 'ips'), normalizeIp),
  accounts: async (): Promise<AccountRecord[]> => normalizeList(list<unknown>(await request<unknown>('/api/accounts'), 'accounts'), normalizeAccount),
  /** 读工作区里的文本文件（决策页）。 */
  text: async (path: string): Promise<string> => {
    let res: Response;
    try {
      res = await fetch(fileUrl(path), { credentials: 'same-origin' });
    } catch {
      throw new ApiError(0, errorText(0));
    }
    if (!res.ok) {
      reportStatus(res.status);
      throw new ApiError(res.status, res.status === 404 ? '文件还没生成' : errorText(res.status));
    }
    return res.text();
  },
  usage: () => request<Usage>('/api/usage'),
  /* ---------- 主题、字体库、视频工作台（docs/mvp.md“统一改主题”“视频工作台”） ---------- */
  /** 这条视频（或 IP）的主题，同 `vc theme show`。 */
  theme: async (target: string): Promise<ThemeInfo> => {
    const t = normalizeTheme(await request<unknown>(`/api/themes/${seg(target)}`), target);
    if (!t) throw new ApiError(500, '主题没取到');
    return t;
  },
  /** 改主题：{set: {字段: 值}, reset: [字段]}，返回改后的主题。不通过（400）时 ApiError.reasons 里是每个字段的原因。 */
  patchTheme: async (target: string, patch: ThemePatch): Promise<ThemeInfo> => {
    const body: ThemePatch = {};
    if (patch.set && Object.keys(patch.set).length) body.set = patch.set;
    if (patch.reset?.length) body.reset = patch.reset;
    const r = await requestBody(`/api/themes/${seg(target)}`, json('PATCH', body));
    if (r.status < 200 || r.status >= 300) {
      const reasons = r.status === 400 ? themeErrors(r.body) : [];
      const msg = r.body && typeof (r.body as { error?: unknown }).error === 'string' ? (r.body as { error: string }).error : undefined;
      throw new ApiError(r.status, reasons[0] || errorText(r.status, msg), reasons);
    }
    const t = normalizeTheme(r.body, target);
    if (!t) throw new ApiError(500, '改好了，但没拿到新的主题');
    return t;
  },
  /** 字体库 [{id, name, use, license, available, preview}]；接口包一层时外层的 preview 当作所有字体共用的字体表。 */
  fonts: async (): Promise<FontRecord[]> => {
    const raw = await request<unknown>('/api/fonts');
    const fonts = normalizeList(list<unknown>(raw, 'fonts'), normalizeFont);
    const sheet = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { preview?: unknown }).preview : null;
    return typeof sheet === 'string' && sheet ? fonts.map((f) => ({ ...f, preview: f.preview || sheet })) : fonts;
  },
  /** 起（或复用）这条视频的 Studio，返回它的地址。 */
  studioOpen: async (cnt: string): Promise<{ url: string; port: number | null }> => {
    const r = await request<{ url?: unknown; port?: unknown } | null>(`/api/studio/${seg(cnt)}/open`, json('POST', {}));
    if (!r || typeof r.url !== 'string' || !r.url) throw new ApiError(500, '工作台没打开');
    return { url: r.url, port: typeof r.port === 'number' ? r.port : null };
  },
  studioClose: (cnt: string) => request<unknown>(`/api/studio/${seg(cnt)}/close`, json('POST', {})),
  /** 工作台开着时每秒查一次：还在不在、选中了什么。 */
  studio: async (cnt: string): Promise<StudioState> => normalizeStudio(await request<unknown>(`/api/studio/${seg(cnt)}`)),
  studioSeek: (cnt: string, frame: number) => request<unknown>(`/api/studio/${seg(cnt)}/seek`, json('POST', { frame: Math.max(0, Math.round(frame)) })),
  studioVersions: async (cnt: string): Promise<StudioVersion[]> => normalizeList(list<unknown>(await request<unknown>(`/api/studio/${seg(cnt)}/versions`), 'versions'), normalizeVersion),
  /** 动作的显示名 [{type, label}]（runner 的表）；还没有这个接口时返回空表，用本地兜底。 */
  intents: async (): Promise<Map<string, string>> => {
    try {
      return normalizeIntentLabels(await request<unknown>('/api/intents'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return new Map();
      throw err;
    }
  },
};

export function streamUrl(id: string, after: number): string {
  return `/api/sessions/${seg(id)}/stream?after=${after}`;
}
