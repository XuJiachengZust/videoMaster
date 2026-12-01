// HTTP 接口（原生 node:http）。只认 Host 头是 127.0.0.1:<端口> 或 localhost:<端口> 的请求（防 DNS rebinding，/health 和静态文件也查）；
// /api/* 都要令牌：Authorization: Bearer <令牌>，或浏览器里的 vc_token cookie（打开 /?token=<令牌> 时写下，见 auth.ts）；
// 视频工作台里 Studio 的桥接 /api/studio-bridge/* 例外，用 X-VC-Bridge 一次性令牌，见 studio.ts。
// 设了 VC_WEB_DIST 时其余路径托管前端（不要令牌）。
import { existsSync } from 'node:fs';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { authorized, tokenLogin } from './auth.ts';
import { toolEnv } from './childenv.ts';
import { trustWorkspace } from './claude-home.ts';
import type { Config } from './config.ts';
import { getContent, listAccounts, listContents, listIps, ModeLockedError, setContent } from './db/archive.ts';
import { openDb, VcError, type Db } from './db/db.ts';
import { closeDecision, getDecision, listDecisions } from './db/decisions.ts';
import { migrateLegacyFiles } from './db/legacy.ts';
import { abs } from './db/paths.ts';
import { stylesForApi } from './db/styles.ts';
import { changeTheme, FONT_SHEET, listFonts, makeFontSheet, ThemeError, viewTheme, type Font, type ThemeChange } from './db/themes.ts';
import { importUsageFile, summarizeUsage } from './db/usage.ts';
import type { Attachment } from './events.ts';
import { resolveWorkspaceFile, sendFile } from './files.ts';
import { addKnowledge, KnowledgeError } from './knowledge/add.ts';
import type { KnowledgeDeps } from './knowledge/common.ts';
import { knowledgeDetail } from './knowledge/view.ts';
import { Materials } from './materials.ts';
import { checkIntent, intentList } from './intents.ts';
import { isAnthropicApi } from './model.ts';
import { checkRefs } from './refs.ts';
import { Sessions, type DecisionClick, type QueryFn, type RecordDecision } from './sessions.ts';
import { serveStatic } from './static.ts';
import { mustVideo, Studios, studioTurnHooks, studioVersions } from './studio.ts';
import { HttpError, errorText } from './util.ts';
import { contentDetail } from './workbench.ts';

export type RunnerDeps = {
  /** SDK 的 query；测试里注入假的。 */
  query?: QueryFn;
  pollMs?: number;
  maxUploadBytes?: number;
  /** 多久扫一次 uploads/、导一次 usage.jsonl、接一次 vc knowledge add 排的队，缺省 5000；0 不定时（测试里手动 tick）。 */
  scanMs?: number;
  /** 知识库导入联网的地方（平台视频、网页文章），测试里注入假的。 */
  knowledge?: KnowledgeDeps;
};

export type Runner = {
  server: Server;
  db: Db;
  config: Config;
  sessions: Sessions;
  materials: Materials;
  /** 实际监听的端口（listen 之前是 config.port）。 */
  port(): number;
  /** 扫一次素材、导一次用量、接上别的进程排的知识库队列、删保留期到了的视频（定时器也是调它）。 */
  tick(): void;
  /** 专家模式的视频工作台（runner 起的 Remotion Studio）。 */
  studios: Studios;
  listen(): Promise<number>;
  close(): Promise<void>;
};

const SCAN_MS = 5000;

const JSON_LIMIT = 1 << 20;
/** 桥接报选中的元件可以带同帧截图（data URL）。 */
const BRIDGE_JSON_LIMIT = 16 << 20;
const SESSION_ID = /^[A-Za-z0-9-]{1,80}$/;
/** 字体清单缓存多久；字体预览图出失败后多久再试。 */
const FONTS_TTL_MS = 60_000;
const FONT_SHEET_RETRY_MS = 10 * 60_000;

function json(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function fail(req: IncomingMessage, res: ServerResponse, err: unknown): void {
  const status = err instanceof HttpError ? err.status : err instanceof VcError ? 400 : 500;
  if (status === 500) console.error('[runner]', err);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  // 请求体还没读完（比如上传被拒）就关掉连接，免得白收几个 G
  if (!req.complete) res.setHeader('Connection', 'close');
  json(res, status, { error: status === 500 ? `内部错误：${errorText(err)}` : errorText(err) });
  if (!req.complete) res.on('finish', () => req.destroy());
}

async function readJsonBody(req: IncomingMessage, limit = JSON_LIMIT): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, '请求体太大');
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data as Record<string, unknown>;
  } catch {
    throw new HttpError(400, '请求体不是 JSON 对象');
  }
}

/** Host 头是不是 127.0.0.1:<端口> 或 localhost:<端口>（DNS rebinding 的页面发来的 Host 是攻击者的域名）。 */
function localHost(req: IncomingMessage, port: number): boolean {
  const host = (req.headers.host ?? '').trim().toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function intParam(value: string | null, name: string): number | null {
  if (value === null || value === '') return null;
  if (!/^\d+$/.test(value)) throw new HttpError(400, `${name} 要是非负整数`);
  return Number(value);
}

export function createRunner(config: Config, deps: RunnerDeps = {}): Runner {
  const query: QueryFn = deps.query ?? sdkQuery;
  const ws = config.workspace;
  const db = openDb(ws);
  const legacy = migrateLegacyFiles(db, ws);
  for (const w of legacy.warnings) console.error(`[runner] ${w}`);
  if (legacy.materials || legacy.sessions) console.log(`[runner] 旧文件已迁进客户库：素材 ${legacy.materials} 条，会话 ${legacy.sessions} 个`);

  /** 网页点了决策卡：决策待决定就记下（来源网页、原话是发出的文字、谁先填“客户”）；记不了返回原因。 */
  const recordDecision: RecordDecision = (click, words, sessionId) => {
    const d = getDecision(db, click.id);
    if (!d) return `没有 ${click.id} 这个决策`;
    if (d.status !== '待决定') return `${d.id} 已经是“${d.status}”`;
    const option = click.optionId ? d.options.find((o) => o.id === click.optionId) : null;
    if (click.optionId && !option) return `${d.id} 没有选项 ${click.optionId}`;
    const said = words || option?.label || '';
    if (!said) return '没有原话';
    try {
      const out = closeDecision(db, ws, { id: d.id, words: said, option: option?.id ?? null, source: '网页', actor: '客户', session: sessionId });
      if (out.pageError) console.error(`[runner] ${d.id} 已记进库，决策页没写成：${out.pageError}`);
      return null;
    } catch (err) {
      if (err instanceof VcError) return err.message;
      throw err;
    }
  };

  // 单独的 Claude 配置目录（设了 CLAUDE_CONFIG_DIR）：先把工作区写进信任列表
  if (config.claudeConfigExplicit) {
    try {
      trustWorkspace(config.claudeConfigDir, ws);
    } catch (err) {
      console.error(`[runner] 写信任列表失败：${errorText(err)}`);
    }
  }
  // 工具（素材处理、知识库导入）的环境变量按白名单拼，不带令牌和密钥
  const tools = toolEnv(config);
  let boundPort = config.port;
  // 专家模式的视频工作台：Studio 里的桥接回连 runner 自己（只认 127.0.0.1:<端口> 的 Host）
  const studios = new Studios({ workspace: ws, env: () => tools, bridgeUrl: () => `http://127.0.0.1:${boundPort}` });
  const hooks = studioTurnHooks({ db, workspace: ws, env: () => tools, studios });
  const sessions = new Sessions(config, query, { db, pollMs: deps.pollMs, recordDecision, hooks });
  const materials = new Materials(ws, { db, tools: config.tools, env: tools, maxBytes: deps.maxUploadBytes, deps: deps.knowledge }).start();
  const streams = new Set<ServerResponse>();

  const importUsage = () => {
    try {
      importUsageFile(db, ws);
    } catch (err) {
      console.error('[runner] 导入 usage.jsonl 出错', err);
    }
  };
  const tick = () => {
    if (db.closed) return;
    try {
      materials.scan();
      materials.tick();
    } catch (err) {
      console.error('[runner] 扫描素材出错', err);
    }
    importUsage();
  };
  importUsage();
  const scanMs = deps.scanMs ?? SCAN_MS;
  const timer = scanMs > 0 ? setInterval(tick, scanMs) : null;
  timer?.unref();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://runner');
    // 路由用原样的路径：URL 解析会把 ./、../ 规整掉，文件接口要自己挡
    const path = (req.url ?? '/').split('?')[0];
    const method = req.method ?? 'GET';

    if (!localHost(req, boundPort)) throw new HttpError(403, '只接受本机地址的请求');
    if (path === '/health' && (method === 'GET' || method === 'HEAD')) {
      return json(res, 200, { ok: true, version: config.version });
    }
    if (path !== '/api' && !path.startsWith('/api/')) {
      // 打开 /?token=<令牌>：令牌对就写 cookie、跳回不带令牌的地址
      if (tokenLogin(req, res, url, path, config.token)) return;
      if (config.webDist) return serveStatic(req, res, config.webDist, path);
    }
    // Studio 页面里的桥接：用一次性令牌（X-VC-Bridge），不用 Bearer
    if (path.startsWith('/api/studio-bridge/')) return bridge(req, res, path, method, url);
    if (!authorized(req, config.token)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, '没有令牌或令牌不对，请用 runner 启动时打印的链接打开');
    }

    if (path === '/api/sessions') {
      if (method === 'GET') {
        const content = url.searchParams.get('content');
        const list = sessions.list();
        return json(res, 200, content ? list.filter((s) => s.videos.includes(content)) : list);
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        return json(res, 201, sessions.create({ content: contentParam(body.content, 'content') }));
      }
      throw new HttpError(405, '不支持的方法');
    }

    const sm = /^\/api\/sessions\/([^/]+)\/(events|stream|messages|stop)$/.exec(path);
    if (sm) {
      const id = decodeURIComponent(sm[1]);
      if (!SESSION_ID.test(id)) throw new HttpError(404, '没有这个会话');
      const action = sm[2];
      if (action === 'events' && method === 'GET') {
        return json(res, 200, sessions.events(id, intParam(url.searchParams.get('after'), 'after') ?? 0));
      }
      if (action === 'stream' && method === 'GET') return stream(req, res, id, url);
      if (action === 'messages' && method === 'POST') return message(req, res, id);
      if (action === 'stop' && method === 'POST') {
        if (!sessions.exists(id)) throw new HttpError(404, '没有这个会话');
        return json(res, 200, { ok: true, stopping: sessions.stop(id) });
      }
      throw new HttpError(405, '不支持的方法');
    }

    if (path === '/api/uploads') {
      if (method !== 'PUT') throw new HttpError(405, '不支持的方法');
      const name = url.searchParams.get('name');
      if (!name) throw new HttpError(400, '缺少 name');
      const length = req.headers['content-length'];
      const declared = length === undefined ? null : Number(length);
      if (declared !== null && !Number.isFinite(declared)) throw new HttpError(400, 'Content-Length 不对');
      const replaces = url.searchParams.get('replaces');
      if (replaces) return json(res, 200, await materials.supply(replaces, name, url.searchParams.get('scope'), req, declared));
      const item = await materials.upload(name, url.searchParams.get('scope'), req, declared);
      return json(res, 201, item);
    }

    if (path === '/api/materials' && method === 'GET') return json(res, 200, materials.list());

    if (path === '/api/knowledge') {
      if (method === 'GET') {
        const origin = url.searchParams.get('origin');
        if (origin && !['upload', 'link', 'article'].includes(origin)) throw new HttpError(400, 'origin 只能是 upload、link 或 article');
        return json(res, 200, materials.list({ origin, scope: url.searchParams.get('scope'), q: url.searchParams.get('q') }));
      }
      if (method === 'POST') return knowledgeAdd(req, res);
      throw new HttpError(405, '不支持的方法');
    }
    const km = /^\/api\/knowledge\/([^/]+)$/.exec(path);
    if (km && method === 'GET') {
      let id: string;
      try {
        id = decodeURIComponent(km[1]);
      } catch {
        throw new HttpError(404, '没有这条资料');
      }
      const item = materials.get(id);
      if (!item) throw new HttpError(404, `没有 ${id} 这条资料`);
      return json(res, 200, knowledgeDetail(ws, item));
    }

    if (path.startsWith('/api/files/') && (method === 'GET' || method === 'HEAD')) {
      let rel: string;
      try {
        rel = decodeURIComponent(path.slice('/api/files/'.length));
      } catch {
        throw new HttpError(400, '路径不对');
      }
      return sendFile(req, res, resolveWorkspaceFile(config.workspace, rel));
    }

    const tm = /^\/api\/themes\/([^/]+)$/.exec(path);
    if (tm) {
      const target = themeTarget(tm[1]);
      if (method === 'GET') return json(res, 200, await viewTheme(db, ws, tools, target));
      if (method === 'PATCH') return patchTheme(req, res, target);
      throw new HttpError(405, '不支持的方法');
    }
    if (path === '/api/fonts') {
      if (method !== 'GET') throw new HttpError(405, '不支持的方法');
      return json(res, 200, await fontsForApi());
    }
    const stm = /^\/api\/studio\/([^/]+)(?:\/(open|close|seek|versions))?$/.exec(path);
    if (stm) return studio(req, res, stm[1], stm[2] ?? '', method);
    const mm = /^\/api\/contents\/([^/]+)\/mode$/.exec(path);
    if (mm) {
      if (method !== 'POST') throw new HttpError(405, '不支持的方法');
      return switchMode(req, res, mm[1]);
    }

    if (method === 'GET') {
      // 每条视频多一个 studio：专家工程 ready（已有）、preparing（切到专家模式后正在后台展开）、none（没有也没在展开）
      if (path === '/api/contents') return json(res, 200, listContents(db).map((c) => ({ ...c, studio: studios.projectState(c.id) })));
      const cm = /^\/api\/contents\/([^/]+)$/.exec(path);
      if (cm) {
        let id: string;
        try {
          id = decodeURIComponent(cm[1]);
        } catch {
          throw new HttpError(404, '没有这条视频');
        }
        const detail = contentDetail(db, ws, id, { materials: materials.list(), sessions: sessions.list() });
        if (!detail) throw new HttpError(404, `没有 ${id} 这条视频`);
        return json(res, 200, { ...detail, studio: studios.projectState(id) });
      }
      if (path === '/api/decisions') {
        return json(res, 200, listDecisions(db, { content: url.searchParams.get('content'), status: url.searchParams.get('status') }));
      }
      if (path === '/api/ips') return json(res, 200, listIps(db));
      if (path === '/api/styles') return json(res, 200, stylesForApi(db, ws));
      if (path === '/api/intents') return json(res, 200, intentList());
      if (path === '/api/accounts') return json(res, 200, listAccounts(db, url.searchParams.get('ip')));
      if (path === '/api/usage') {
        importUsage();
        // thirdParty：接的不是官方 Claude 接口，花费按 Claude 的价算不准，网页改看 token 数
        return json(res, 200, { ...summarizeUsage(db), thirdParty: config.model ? !isAnthropicApi(config.model.baseUrl) : false });
      }
    }

    throw new HttpError(404, '没有这个地址');
  }

  // ---------- 主题、字体 ----------

  /** 路径里的主题目标：库里有的视频或 IP，否则 404。 */
  function themeTarget(raw: string): string {
    let id: string;
    try {
      id = decodeURIComponent(raw).trim();
    } catch {
      throw new HttpError(404, '没有这个目标');
    }
    const found = /^CNT-\d{4,}$/.test(id) ? getContent(db, id) : /^IP-\d{4,}$/.test(id) ? db.get('SELECT id FROM ip WHERE id = ?', id) : null;
    if (!found) throw new HttpError(404, `没有 ${id} 这条视频或 IP`);
    return id;
  }

  // 改主题一次一个：两次 PATCH 挨着来（字体下拉、强调色）时，第二次要在第一次建好的专属主题上改
  let themeLock: Promise<unknown> = Promise.resolve();

  /** PATCH /api/themes/:target {set?: {字段: 值}, reset?: [字段]（true 全去掉）} → 新的主题；没通过 400 {error, fields: [{field, reason}]}。 */
  async function patchTheme(req: IncomingMessage, res: ServerResponse, target: string): Promise<void> {
    const body = await readJsonBody(req);
    const change: ThemeChange = {};
    if (body.set !== undefined && body.set !== null) {
      if (typeof body.set !== 'object' || Array.isArray(body.set)) throw new HttpError(400, 'set 要是 {字段: 值}');
      change.set = body.set as Record<string, unknown>;
    }
    if (body.reset !== undefined && body.reset !== null) {
      if (body.reset === true) change.reset = true;
      else if (Array.isArray(body.reset) && body.reset.every((f) => typeof f === 'string')) change.reset = body.reset as string[];
      else throw new HttpError(400, 'reset 要是字段名列表');
    }
    if (!Object.keys(change.set ?? {}).length && !change.reset) throw new HttpError(400, '没有要改的（set 或 reset）');
    const job = themeLock.then(() => changeTheme(db, ws, tools, target, change));
    themeLock = job.catch(() => {});
    let changed;
    try {
      changed = await job;
    } catch (err) {
      if (err instanceof ThemeError) return json(res, 400, { error: err.message, fields: err.fields });
      throw err;
    }
    const view = await viewTheme(db, ws, tools, target);
    return json(res, 200, changed.updatedProps ? { ...view, updatedProps: changed.updatedProps } : view);
  }

  let fontsCache: { at: number; list: Font[] } | null = null;
  let sheetJob: Promise<void> | null = null;
  let sheetFailedAt = 0;

  /** GET /api/fonts：字体库（缓存一分钟），每项带 preview（字体预览图，还没有就在后台出一张）。 */
  async function fontsForApi(): Promise<(Font & { preview?: string })[]> {
    if (!fontsCache || Date.now() - fontsCache.at > FONTS_TTL_MS) fontsCache = { at: Date.now(), list: await listFonts(ws, tools) };
    const preview = existsSync(abs(ws, FONT_SHEET)) ? FONT_SHEET : null;
    if (!preview && !sheetJob && Date.now() - sheetFailedAt > FONT_SHEET_RETRY_MS) {
      sheetJob = makeFontSheet(ws, tools).then(
        () => {
          sheetJob = null;
        },
        (err) => {
          sheetJob = null;
          sheetFailedAt = Date.now();
          console.error(`[runner] 字体预览图没出成：${errorText(err)}`);
        },
      );
    }
    return fontsCache.list.map((f) => ({ ...f, ...(preview ? { preview } : {}) }));
  }

  // ---------- 视频工作台 ----------

  async function studio(req: IncomingMessage, res: ServerResponse, rawId: string, action: string, method: string): Promise<void> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawId);
    } catch {
      throw new HttpError(404, '没有这条视频');
    }
    const cnt = mustVideo(db, decoded);
    if (!action && method === 'GET') return json(res, 200, studios.status(cnt));
    if (action === 'versions' && method === 'GET') return json(res, 200, await studioVersions(ws, tools, cnt));
    if (method !== 'POST' || !action || action === 'versions') throw new HttpError(405, '不支持的方法');
    if (action === 'open') return json(res, 200, await studios.open(cnt));
    if (action === 'close') return json(res, 200, { ok: true, closed: await studios.close(cnt) });
    const body = await readJsonBody(req);
    const frame = body.frame;
    if (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0) throw new HttpError(400, 'frame 要是非负整数');
    const composition = body.composition;
    if (composition !== undefined && composition !== null && (typeof composition !== 'string' || composition.length > 100 || /[\r\n]/.test(composition))) {
      throw new HttpError(400, 'composition 要是合成的名字');
    }
    if (!studios.seek(cnt, frame, (composition as string | null | undefined) || null)) throw new HttpError(409, '视频工作台没开');
    return json(res, 200, { ok: true });
  }

  /**
   * POST /api/contents/:cnt/mode {mode: "fast"|"expert"}：客户在视频面板里切这条视频的模式（docs/mvp.md“视频的模式：快速和专家”）。
   * 切到 expert：改 content.mode，有 edit/props.json、还没有工程时在后台展开（Studios.prepare）。
   * 切回 fast：已经有专家工程（或正在展开）的 409。返回 {id, mode, studio: "ready"|"preparing"|"none"}。
   */
  async function switchMode(req: IncomingMessage, res: ServerResponse, rawId: string): Promise<void> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawId);
    } catch {
      throw new HttpError(404, '没有这条视频');
    }
    const cnt = mustVideo(db, decoded);
    const body = await readJsonBody(req);
    const mode = body.mode;
    if (mode !== 'fast' && mode !== 'expert') throw new HttpError(400, 'mode 只能是 fast 或 expert');
    if (mode === 'fast' && studios.projectState(cnt) === 'preparing') throw new HttpError(409, '视频工作台正在准备，这时不能退回快速模式');
    try {
      setContent(db, ws, cnt, { mode });
    } catch (err) {
      if (err instanceof ModeLockedError) throw new HttpError(409, err.message);
      throw err;
    }
    const studio = mode === 'expert' ? studios.prepare(cnt) : studios.projectState(cnt);
    return json(res, 200, { id: cnt, mode, studio });
  }

  /** /api/studio-bridge/*：Studio 页面（另一个端口）跨域来，只放行开着的 Studio 的来源；令牌在 X-VC-Bridge 头里。 */
  async function bridge(req: IncomingMessage, res: ServerResponse, path: string, method: string, url: URL): Promise<void> {
    const origin = req.headers.origin;
    if (origin && studios.allowsOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'X-VC-Bridge, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const header = req.headers['x-vc-bridge'];
    const cnt = studios.byToken(Array.isArray(header) ? header[0] : header);
    if (!cnt) throw new HttpError(401, '桥接令牌不对');
    const action = path.slice('/api/studio-bridge/'.length);
    if (action === 'selection' && method === 'POST') {
      const body = await readJsonBody(req, BRIDGE_JSON_LIMIT);
      return json(res, 200, { ok: true, selection: studios.select(cnt, body) });
    }
    if (action === 'commands' && method === 'GET') {
      return json(res, 200, await studios.commands(cnt, intParam(url.searchParams.get('wait'), 'wait') ?? 0));
    }
    if (action === 'result' && method === 'POST') {
      studios.result(cnt, await readJsonBody(req));
      return json(res, 200, { ok: true });
    }
    throw new HttpError(404, '没有这个地址');
  }

  /** 贴链接进知识库：新建 201，已有（去重）200；都返回条目记录。文案里没有链接 400，带 errorCode 和给客户的话。 */
  async function knowledgeAdd(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    if (typeof body.url !== 'string' || !body.url.trim()) throw new HttpError(400, '缺少 url（链接或整段分享文案）');
    if (body.scope !== undefined && body.scope !== null && typeof body.scope !== 'string') throw new HttpError(400, 'scope 要是内容编号');
    try {
      const out = await addKnowledge(db, ws, { text: body.url, scope: body.scope as string | null | undefined, env: tools }, deps.knowledge);
      materials.kick();
      return json(res, out.created ? 201 : 200, out.item);
    } catch (err) {
      if (err instanceof KnowledgeError) return json(res, 400, { error: err.message, errorCode: err.errorCode, customerMessage: err.customerMessage });
      throw err;
    }
  }

  /** 请求里带的视频编号：没给为 null；给了要是字符串、库里有这条视频，否则 400。 */
  function contentParam(value: unknown, name: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') throw new HttpError(400, `${name} 要是视频编号`);
    if (!getContent(db, value.trim())) throw new HttpError(400, `没有 ${value.trim()} 这条视频`);
    return value.trim();
  }

  async function message(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const body = await readJsonBody(req);
    const text = typeof body.text === 'string' ? body.text : '';
    // body.mode（以前的全局 boss／流程开关）不再看：模式按对话绑定的视频的 content.mode 算，老网页发来的照收、忽略
    const ids = body.attachments ?? [];
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new HttpError(400, 'attachments 要是素材 id 列表');
    const attachments: Attachment[] = (ids as string[]).map((mid) => {
      const m = materials.get(mid);
      if (!m) throw new HttpError(400, `没有这个素材：${mid}`);
      return { id: m.id, name: m.name, path: m.path };
    });
    let decision: DecisionClick | null = null;
    if (body.decision !== undefined && body.decision !== null) {
      const d = body.decision as Record<string, unknown>;
      const optionId = d && typeof d === 'object' ? d.optionId : undefined;
      if (typeof d !== 'object' || Array.isArray(d) || typeof d.id !== 'string' || !d.id.trim() || (optionId != null && typeof optionId !== 'string')) {
        throw new HttpError(400, 'decision 要是 {id, optionId}');
      }
      decision = { id: d.id.trim(), optionId: (optionId as string | null | undefined) || null };
    }
    const contentId = contentParam(body.contentId, 'contentId');
    const refs = checkRefs(body.refs, { db, workspace: ws });
    const intent = checkIntent(body.intent);
    if (!text.trim() && !attachments.length && !decision && !refs.length && !intent) throw new HttpError(400, '输入为空');
    const { userSeq } = sessions.send(id, { text: text.trim(), attachments, refs, intent, decision, contentId });
    json(res, 202, { ok: true, userSeq });
  }

  function stream(req: IncomingMessage, res: ServerResponse, id: string, url: URL): void {
    const after = intParam(url.searchParams.get('after'), 'after') ?? intParam((req.headers['last-event-id'] as string) ?? null, 'Last-Event-ID');
    if (!sessions.exists(id)) throw new HttpError(404, '没有这个会话');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    streams.add(res);
    const unsubscribe = sessions.subscribe(id, after, (e) => {
      res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    const done = () => {
      clearInterval(ping);
      unsubscribe();
      streams.delete(res);
    };
    req.on('close', done);
    res.on('close', done);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => fail(req, res, err));
  });
  // 大文件上传和 SSE 都是长连接，不要整请求超时
  server.requestTimeout = 0;
  server.timeout = 0;

  return {
    server,
    db,
    config,
    sessions,
    materials,
    port: () => boundPort,
    tick,
    studios,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          boundPort = (server.address() as AddressInfo).port;
          resolve(boundPort);
        });
      });
    },
    async close() {
      if (timer) clearInterval(timer);
      sessions.close();
      for (const res of streams) res.end();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      // 等正在收尾的轮次写完库再关
      await sessions.idle(6000).catch(() => {});
      // 关掉开着的视频工作台（Studio 进程）
      await studios.closeAll();
      materials.close();
      db.close();
    },
  };
}
