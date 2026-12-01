// 前端开发用的假 runner：实现 docs/mvp.md 里 runner API 的前端用到的部分，
// 预置两个 IP、几条处在不同阶段的视频和成果文件，带一段写好的快速模式主线剧本（CNT-0001）和一条专家模式的视频（CNT-0007，有工程、有对比图）。
// 视频的模式各自一个（docs/mvp.md“视频的模式：快速和专家”）：POST /api/contents/:cnt/mode 切换；有 props 没工程的切到专家时“准备”几秒，
// 有工程的切回快速回 409。启动：npm run mock（Node ≥ 23.6，直接跑 TS）。
//
// 环境变量：MOCK_PORT（缺省 8080，和真实 server 同端口，Vite 不用改代理）、MOCK_SPEED（剧本节奏倍数，缺省 1，0.2 更快）、
//           MOCK_WORKSPACE（缺省 apps/web/var/mock-workspace，每次启动清空重建）。
// 小机关：消息正文是 #401 时返回对应状态码，用来看前端提示；#slow 跑半分钟（看滚动跟随）。
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DecisionAnswer, DecisionOption, Material, SessionEvent, SessionMeta, StudioReadiness, StyleFrom, VideoMode } from '../src/api/types.ts';
import { inVideo } from '../src/lib/layout.ts';
import { sessionName } from '../src/lib/paths.ts';
import { Decisions, type Kind } from './decisions.ts';
import { STEPS, type Step, type TurnCtx } from './scenario.ts';
import { ACCOUNTS, BUILTIN_STYLES, CONTENTS, CUSTOM_STYLES, IPS } from './seed-data.ts';
import { KnowledgeMock } from './knowledge.ts';
import { FONTS, fontPreviewPath, frameSvg, StudioMock, ThemeStore, writeFontPreviews, type ThemeTarget } from './expert.ts';
import { kindOf, MIME, Workspace } from './workspace.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewEvent = DistributiveOmit<SessionEvent, 'seq' | 'ts'>;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const PORT = Number(process.env.MOCK_PORT || 8080);
const HOST = process.env.MOCK_HOST || '127.0.0.1';
const SPEED = Number(process.env.MOCK_SPEED ?? 1);
const wsRoot = path.resolve(process.env.MOCK_WORKSPACE || path.join(HERE, '../var/mock-workspace'));
// 每次启动重建档案（底片视频留着，省得每次 ffmpeg）
for (const d of ['operations', 'data/media/_inbox', 'data/media/_styles', 'data/media/_knowledge']) fs.rmSync(path.join(wsRoot, d), { recursive: true, force: true });
for (const d of fs.existsSync(path.join(wsRoot, 'data/media')) ? fs.readdirSync(path.join(wsRoot, 'data/media')) : [])
  if (/^CNT-/.test(d)) fs.rmSync(path.join(wsRoot, 'data/media', d), { recursive: true, force: true });
const ws = new Workspace(wsRoot);
ws.prepare();

class Stopped extends Error {}

interface Session {
  meta: SessionMeta & { content: string | null };
  events: SessionEvent[];
  subscribers: Set<ServerResponse>;
  step: number;
  /** 走主线剧本的会话（工作台里开的新视频、demo-web） */
  scripted: boolean;
  cid: string;
  stop: boolean;
  lastUserSeq: number;
  /** 这一轮结束后要补发的事件（专家模式改完一处的对比图） */
  after: NewEvent[];
}

interface ContentRec {
  id: string;
  title: string;
  stage: string;
  status: string;
  next: string | null;
  ip: string | null;
  account: string | null;
  platform: string | null;
  style: string | null;
  /** 快速（缺省）还是专家模式 */
  mode: VideoMode;
  /** 专家工程：ready 有了，preparing 正在后台展开（vc-studio new --from props），none 没有。只在 mock 里，不出接口（mvp 的列表接口没有这个字段） */
  studio: StudioReadiness;
  createdAt: string;
  updatedAt: string;
}

/** 列表和详情里给出去的字段：去掉 mock 自己记的 studio。 */
function publicContent(c: ContentRec) {
  const { studio: _studio, ...rest } = c;
  return rest;
}

/** 这条视频有没有包装参数（edit/props.json）：有了切到专家时才能当场展开工程。 */
const hasProps = (id: string) => fs.existsSync(ws.abs(`data/media/${id}/edit/props.json`));

const sessions = new Map<string, Session>();
const materials: Material[] = [];
const contents = new Map<string, ContentRec>();
const ips = IPS.map((i) => ({ id: i.id, name: i.name, doc: `operations/ips/${i.id}.md`, style: i.style as string | null }));
const customStyles: { id: string; name: string; base: string; doc: string }[] = [];
const usage = { totalCostUsd: 0, renderSeconds: 0, renderWallSeconds: 0, renders: 0, turns: 0 };
const decisions = new Decisions(ws);
let contentCounter = 0;
let sessionCounter = 0;
let materialCounter = 0;
const kb = new KnowledgeMock({
  ws,
  materials,
  nextId: () => `m${++materialCounter}`,
  speed: SPEED,
  previews: BUILTIN_STYLES.map((s) => path.join(REPO, 'packages/remotion-kit/previews', `${s.id}.jpg`)).filter((p) => fs.existsSync(p)),
  hasContent: (id) => contents.has(id),
});
let turnCounter = 0;

const iso = (ms: number) => new Date(ms).toISOString();

function newSession(source: 'web' | 'feishu', title: string, at: number, opts: { id?: string; content?: string | null; scripted?: boolean } = {}): Session {
  const sid = opts.id || `s${Date.now().toString(36)}${(++sessionCounter).toString(36)}`;
  const s: Session = {
    meta: { id: sid, title, source, createdAt: iso(at), updatedAt: iso(at), running: false, content: opts.content ?? null },
    events: [],
    subscribers: new Set(),
    step: 0,
    scripted: !!opts.scripted,
    cid: opts.content || '',
    stop: false,
    lastUserSeq: 0,
    after: [],
  };
  sessions.set(sid, s);
  return s;
}

function emit(s: Session, ev: NewEvent, at: number): SessionEvent {
  const full = { ...ev, seq: s.events.length + 1, ts: iso(at) } as SessionEvent;
  s.events.push(full);
  s.meta.updatedAt = full.ts;
  const line = `id: ${full.seq}\ndata: ${JSON.stringify(full)}\n\n`;
  for (const res of s.subscribers) res.write(line);
  return full;
}

interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

function liveClock(s: Session): Clock {
  return {
    now: () => Date.now(),
    // 分小段睡，按了停止能很快停下来
    sleep: (ms) =>
      new Promise((resolve, reject) => {
        const until = Date.now() + ms * SPEED;
        const tick = () => {
          if (s.stop) return reject(new Stopped());
          const left = until - Date.now();
          if (left <= 0) return resolve();
          setTimeout(tick, Math.min(left, 200));
        };
        tick();
      }),
  };
}

function fakeClock(start: number): Clock {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
}

function upsertContent(id: string, patch: Partial<ContentRec>, at: number): ContentRec {
  const cur = contents.get(id) || {
    id,
    title: '新视频',
    stage: '选题',
    status: '进行中',
    next: null,
    ip: 'IP-0001',
    account: 'ACC-0001',
    platform: 'douyin',
    style: null,
    mode: 'fast',
    studio: 'none',
    createdAt: iso(at),
    updatedAt: iso(at),
  };
  const next = { ...cur, ...patch, id, updatedAt: iso(at) } as ContentRec;
  contents.set(id, next);
  fs.mkdirSync(ws.abs(`operations/contents/${id}`), { recursive: true });
  return next;
}

function allStyles() {
  return [
    ...BUILTIN_STYLES.map((s) => ({ id: s.id, name: s.name, kind: 'builtin' as const, base: undefined as string | undefined, doc: undefined as string | undefined })),
    ...customStyles.map((s) => ({ id: s.id, name: s.name, kind: 'custom' as const, base: s.base, doc: s.doc })),
  ];
}
const styleName = (id: string) => allStyles().find((s) => s.id === id)?.name || id;
const previewPath = (id: string) => `data/media/_styles/${id}.jpg`;

function resolveStyle(c: ContentRec): { id: string; name: string; from: StyleFrom } {
  if (c.style) return { id: c.style, name: styleName(c.style), from: 'content' };
  const ipStyle = ips.find((i) => i.id === c.ip)?.style;
  if (ipStyle) return { id: ipStyle, name: styleName(ipStyle), from: 'ip' };
  return { id: 'clean', name: styleName('clean'), from: 'default' };
}

/** 生成一张风格预览图：内置的用包装模板自带的预览，自定义的截底片一帧。 */
function makePreview(id: string) {
  const builtin = path.join(REPO, 'packages/remotion-kit/previews', `${id}.jpg`);
  ws.copy(fs.existsSync(builtin) ? builtin : ws.baseCover, previewPath(id));
}

/* ---------- 主题、字体库、视频工作台（专家模式） ---------- */

const themes = new ThemeStore();

/** 主题的目标：视频（CNT）或 IP。快速模式的主题就是风格；专家模式改工程的 theme.json。 */
function themeTarget(id: string): ThemeTarget | null {
  const baseOf = (styleId: string) => customStyles.find((x) => x.id === styleId)?.base || styleId;
  const c = contents.get(id);
  if (c) {
    const st = resolveStyle(c);
    return { id, mode: c.mode, style: st.id, base: baseOf(st.id), from: st.from };
  }
  const ip = ips.find((i) => i.id === id);
  if (ip) return { id, mode: 'fast', style: ip.style || 'clean', base: baseOf(ip.style || 'clean'), from: ip.style ? 'ip' : 'default' };
  return null;
}

const studio = new StudioMock({
  ws,
  isExpert: (id) => contents.get(id)?.mode === 'expert',
  hasProject: (id) => contents.get(id)?.studio === 'ready',
  origin: `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`,
  speed: SPEED,
});

/** 专家工程里这一帧的画面（对比图、截图都用它）。 */
function studioFrame(cid: string, frame: number, o: { font?: string; size?: number } = {}): string {
  const t = themeTarget(cid)!;
  return frameSvg({ title: '一台设备的十年', titleFont: o.font || themes.titleFont(t), titleSize: o.size || 44, accent: themes.accent(t), caption: '我们修了十年，没让客户停过一天产', frame });
}

/* ---------- 一轮 ---------- */

type MockRef = TurnCtx['refs'][number];
type MockIntent = { type: string; label: string };

/** mock 当 runner：动作类型 → 动作名（真 runner 还有内置提示词，只在 runner 里）。 */
const INTENT_LABEL: Record<string, string> = {
  new_ip: '新建 IP',
  new_video: '开新视频',
  find_topics: '找选题',
  make_template: '拆成模板',
  use_as_reference: '写稿参考',
  change_style: '换风格',
  set_default_style: '设为默认风格',
  preview_style: '生成预览图',
  assign_to_video: '归到视频',
  continue: '继续下一步',
  revise: '这里要改',
  improve_ip: '补充定位',
};

/** 和 runner 一样：模式按这条输入所在对话绑定的视频算；飞书来的不记模式。 */
function turnMode(s: Session): VideoMode | undefined {
  if (s.meta.source === 'feishu') return undefined;
  return contents.get(s.meta.content || s.cid)?.mode === 'expert' ? 'expert' : 'fast';
}

/** 切模式（视频面板上点的，不经过数字员工）：切到专家时有 props 没工程就在后台“展开”几秒；有工程的不能切回快速。 */
function switchMode(c: ContentRec, mode: VideoMode): { status: number; body: unknown } {
  if (mode === 'fast') {
    if (c.mode === 'expert' && c.studio !== 'none') return { status: 409, body: { error: '这条视频已经在视频工作台里精修过，不能退回快速模式' } };
    upsertContent(c.id, { mode: 'fast' }, Date.now());
    return { status: 200, body: { id: c.id, mode: 'fast', studio: 'none' } };
  }
  let studioState: StudioReadiness = c.studio;
  if (studioState === 'none' && hasProps(c.id)) {
    studioState = 'preparing';
    setTimeout(() => {
      const cur = contents.get(c.id);
      if (cur && cur.studio === 'preparing') cur.studio = 'ready';
    }, 8000 * Math.max(SPEED, 0.5));
  }
  upsertContent(c.id, { mode: 'expert', studio: studioState }, Date.now());
  return { status: 200, body: { id: c.id, mode: 'expert', studio: studioState } };
}

async function runTurn(
  s: Session,
  text: string,
  attachments: string[],
  clock: Clock,
  opts: { decision?: DecisionAnswer; step?: Step; source?: string; contentId?: string; refs?: MockRef[]; intent?: MockIntent } = {},
) {
  const refs = opts.refs || [];
  s.meta.running = true;
  s.stop = false;
  const source = opts.source || 'web';
  if (opts.contentId && !s.meta.content) {
    s.meta.content = opts.contentId;
    s.cid = opts.contentId;
  }
  // 和 runner 一样：第一行有字的（去掉路径和链接）、动作名、引用的名字，都没有就等下一句
  if (s.meta.title === '新会话' || !s.meta.title) {
    const line = text.split('\n').map((l) => sessionName(l)).find((l) => l !== '新对话');
    s.meta.title = (line ? line.slice(0, 18) : '') || opts.intent?.label || refs[0]?.label || '新会话';
  }
  // 点卡片带了 decision：runner 先替数字员工记录；只打了字：mock 里替数字员工记到最近一个待决定的决策上
  const closed = opts.decision
    ? decisions.close(opts.decision.id, text, opts.decision.optionId ?? null, '网页', clock.now())
    : text
      ? decisions.closeLatestOpen(s.meta.id, text, clock.now())
      : null;
  const atts = attachments.map((id) => {
    const m = materials.find((x) => x.id === id);
    return { id, name: m?.name || id, path: m?.path || '' };
  });
  const mode = turnMode(s);
  const user = emit(
    s,
    { kind: 'user', text, ...(mode ? { mode } : {}), source, attachments: atts, ...(s.meta.content ? { content: s.meta.content } : {}), ...(refs.length ? { refs } : {}), ...(opts.intent ? { intent: opts.intent } : {}) },
    clock.now(),
  );
  s.lastUserSeq = user.seq;
  const start = clock.now();
  let lastAssistantSeq: number | null = null;
  let tools = 0;
  let agentN = 0;
  const say = (kind: 'assistant' | 'status' | 'system', t: string) => {
    const e = emit(s, { kind, text: t }, clock.now());
    if (kind === 'assistant') lastAssistantSeq = e.seq;
  };
  const ensureCid = () => {
    if (!s.cid) s.cid = `CNT-${String(++contentCounter).padStart(4, '0')}`;
    return s.cid;
  };
  const ctx: TurnCtx = {
    text,
    attachments,
    refs,
    intent: opts.intent,
    optionId: opts.decision?.optionId,
    get cid() {
      return ensureCid();
    },
    wait: (ms) => clock.sleep(ms),
    say: (t) => say('assistant', t),
    status: (t) => say('status', t),
    system: (t) => say('system', t),
    async tool(name, summary, result, isError) {
      const toolUseId = `t${++turnCounter}-${++tools}`;
      await clock.sleep(500 + Math.random() * 500);
      emit(s, { kind: 'tool', toolUseId, name, summary }, clock.now());
      await clock.sleep(700 + Math.random() * 700);
      emit(s, { kind: 'tool_result', toolUseId, isError: !!isError, summary: result || '完成' }, clock.now());
    },
    async agent(name, activities, summary, child) {
      const open = async (n: string, parentId?: string) => {
        const id = `a${++turnCounter}-${++agentN}`;
        await clock.sleep(400);
        emit(s, { kind: 'agent', id, status: 'running', name: n, ...(parentId ? { parentId } : {}) }, clock.now());
        return id;
      };
      const work = async (id: string, list: string[]) => {
        for (const t of list) {
          await clock.sleep(700 + Math.random() * 600);
          emit(s, { kind: 'agent_activity', agentId: id, text: t }, clock.now());
        }
      };
      const close = async (id: string, n: string, sum: string, parentId?: string) => {
        await clock.sleep(600);
        emit(s, { kind: 'agent', id, status: 'done', name: n, summary: sum, ...(parentId ? { parentId } : {}) }, clock.now());
      };
      const id = await open(name);
      await work(id, activities);
      if (child) {
        const cid = await open(child.name, id);
        await work(cid, child.activities);
        await close(cid, child.name, child.summary, id);
      }
      await close(id, name, summary);
    },
    decision(d) {
      const options: DecisionOption[] = d.options.slice(0, 8);
      const allowText = d.allowText !== false;
      const content = d.content === undefined ? ensureCid() : d.content;
      const rec = decisions.open({ kind: d.kind, title: d.title, question: d.question, options, allowText, content, snapshot: d.snapshot, session: s.meta.id, styleTarget: d.styleTarget }, clock.now());
      emit(s, { kind: 'decision', id: `d${s.events.length + 1}`, decisionId: rec.id, title: d.title, question: d.question, options, allowText }, clock.now());
    },
    writeFile: (rel, t) => ws.write(rel, t),
    content: (c) => void upsertContent(ensureCid(), c as Partial<ContentRec>, clock.now()),
    deliver: () => ws.deliver(ensureCid()),
    render: (sec) => {
      usage.renderSeconds += sec;
      usage.renderWallSeconds += Math.round(sec * 1.8);
      usage.renders += 1;
    },
    attachmentPath: (id) => materials.find((m) => m.id === id)?.path,
    compare: (frame, before, after) => {
      s.after.push({ kind: 'compare', content: ensureCid(), frame, before, after });
    },
  };
  let ok = true;
  try {
    // 选风格类的决策：mock 替数字员工把风格改上
    if (closed?.styleTarget && closed.result?.option) {
      const pick = closed.options.find((o) => o.label === closed.result!.option)?.id;
      if (pick) applyStyle(closed.styleTarget, pick, clock.now());
    }
    const step = opts.step || pickStep(s, text, opts.intent, refs);
    const advanced = await step(ctx);
    if (!opts.step && step === STEPS[s.step] && advanced !== false && s.step < STEPS.length) s.step += 1;
  } catch (err) {
    ok = false;
    if (err instanceof Stopped) say('system', '已停止');
    else emit(s, { kind: 'error', text: `出错了：${(err as Error).message}` }, clock.now());
  }
  const cost = Math.round((0.08 + Math.random() * 0.3) * 100) / 100;
  usage.totalCostUsd = Math.round((usage.totalCostUsd + cost) * 100) / 100;
  usage.turns += 1;
  emit(s, { kind: 'turn_end', ok, costUsd: cost, durationMs: clock.now() - start, lastAssistantSeq, denials: [] }, clock.now());
  // 和 runner 一样：带画面引用的一轮结束后，出改后的帧、发 compare 事件
  for (const ev of s.after.splice(0)) if (ok) emit(s, ev, clock.now());
  s.meta.running = false;
  s.stop = false;
}

function applyStyle(target: string, styleId: string, at: number) {
  const ip = ips.find((i) => i.id === target);
  if (ip) ip.style = styleId;
  else if (contents.has(target)) upsertContent(target, { style: styleId }, at);
}

/* ---------- 页面按钮会发的几句话 ---------- */

const styleOptions = () => allStyles().map((s) => ({ id: s.id, label: s.name, detail: s.kind === 'custom' ? '我的模板' : '' }));

const refId = (c: TurnCtx, type: string) => c.refs.find((r) => r.type === type)?.id;

const setDefault: Step = async (c) => {
  const id = refId(c, 'style') || /（([\w-]+)）/.exec(c.text)?.[1] || 'clean';
  const ipName = /设为「(.+?)」的默认/.exec(c.text)?.[1];
  const ip = ips.find((i) => i.id === refId(c, 'ip')) || ips.find((i) => i.name === ipName) || ips[0];
  c.status('正在改默认风格');
  await c.tool('Bash', `$ vc ip set ${ip.id} --style ${id}`, '已更新');
  ip.style = id;
  c.say(`好了，${ip.name}以后的视频默认用「${styleName(id)}」。已经指定了风格的视频不变。`);
};

const preview: Step = async (c) => {
  const id = refId(c, 'style') || /（([\w-]+)）/.exec(c.text)?.[1] || 'clean';
  c.status('正在生成预览图');
  await c.tool('Bash', `$ vc style preview ${id}`, '已生成');
  makePreview(id);
  c.say(`「${styleName(id)}」的预览图：\n\n${previewPath(id)}`);
};

const teardown: Step = async (c) => {
  const n = customStyles.length + 1;
  const id = `STY-${String(n).padStart(4, '0')}`;
  c.status('正在下载对标视频');
  await c.tool('Bash', '$ vc fetch <链接> --out data/media/_styles/对标', '抖音 · 58 秒');
  c.status('正在拆解包装和内容结构');
  await c.agent('拆模板', ['抽帧 24 张、联系表', '转写 286 字', '对照风格 schema 填 overrides'], '包装 7 项还原 6 项，花字描边做不到');
  const doc = `operations/styles/${id}.md`;
  ws.write(doc, `# 对标模板 ${n} · 模板说明\n\n来源：${c.text.replace(/^.*链接：/, '') || '对标视频'}\n\n## 包装\n\n- 标题黄底黑字，字幕两行\n- **做不到**：花字的立体描边，用普通描边代替\n\n## 内容结构\n\n1. 开头一句反问\n2. 三个要点\n3. 结尾引导关注\n`);
  customStyles.push({ id, name: `对标模板 ${n}`, base: 'variety', doc });
  makePreview(id);
  c.say(`拆好了，存成「对标模板 ${n}」（${id}）。预览图：\n\n${previewPath(id)}\n\n模板说明在 ${doc}。要不要设成默认？`);
  c.decision({
    kind: '其他',
    content: null,
    title: '新模板当默认',
    question: `把「对标模板 ${n}」设为李总的默认风格吗？`,
    options: [{ id: 'confirm', label: '设为默认' }],
    allowText: true,
    snapshot: [previewPath(id), doc],
    styleTarget: 'IP-0001',
  });
};

const changeStyle: Step = async (c) => {
  const content = contents.get(c.cid);
  c.status('正在准备可选的风格');
  await c.tool('Bash', `$ vc style resolve ${c.cid}`, `现在用「${content ? resolveStyle(content).name : '简洁口播'}」`);
  for (const s of allStyles()) if (!fs.existsSync(ws.abs(previewPath(s.id)))) makePreview(s.id);
  c.say(['这条视频可以换成这几种，预览图如下：', '', ...allStyles().map((s) => `- **${s.name}**（${s.id}）：${previewPath(s.id)}`)].join('\n'));
  c.decision({
    kind: '其他',
    content: c.cid,
    title: '这条视频换成哪个风格',
    question: '只改这一条，IP 的默认风格不变。',
    options: styleOptions(),
    allowText: true,
    snapshot: allStyles().map((s) => previewPath(s.id)),
    styleTarget: c.cid,
  });
};

/** 回复里复述客户带来的动作和引用（演示用） */
function echo(c: TurnCtx): string {
  const parts: string[] = [];
  if (c.intent) parts.push(`动作「${c.intent.label}」`);
  if (c.refs.length) parts.push(`引用 ${c.refs.map((r) => (r.type === 'quote' ? `“${(r.text || '').slice(0, 16)}”` : `「${r.label || r.id || r.path}」${r.atMs ? ` ${Math.floor(r.atMs / 60000)}:${String(Math.floor((r.atMs % 60000) / 1000)).padStart(2, '0')}` : ''}`)).join('、')}`);
  if (c.text) parts.push(`原话“${c.text.slice(0, 40)}”`);
  return parts.join('，') || '你的消息';
}

const videoChat: Step = async (c) => {
  const content = contents.get(c.cid);
  c.status('正在看这条视频的进度');
  await c.tool('Read', `读取 operations/contents/${c.cid}/`, '已读');
  c.say(
    content
      ? `这条视频「${content.title}」现在在**${content.stage}**（${content.status}），下一步：${content.next || '—'}。\n\n收到${echo(c)}。（这是演示回复）`
      : `收到${echo(c)}。（这是演示回复）`,
  );
};

const chat: Step = async (c) => {
  c.status('正在想');
  await c.wait(1000);
  c.say(`收到${echo(c)}。（这是演示回复。想走一遍完整流程，点“+ 新对话”，用“开新视频”或直接说想拍什么。）`);
};

/** 专家模式里带画面引用说要改：改代码、出改前改后的对比图（演示） */
const studioEdit: Step = async (c) => {
  const ref = c.refs.find((r) => r.type === 'frame') as (TurnCtx['refs'][number] & { frame?: number }) | undefined;
  const frame = typeof ref?.frame === 'number' ? ref.frame : 0;
  const before = `data/media/${c.cid}/studio/.compare/${frame}-${Date.now().toString(36)}-before.svg`;
  ws.write(before, studioFrame(c.cid, frame));
  c.status('正在改这一处');
  await c.tool('Read', `读取 data/media/${c.cid}/studio/${(ref as { source?: string } | undefined)?.source?.split(':')[0] || 'src/scenes/Hook.tsx'}`, '已读');
  await c.tool('Edit', `修改 data/media/${c.cid}/studio/src/scenes/Hook.tsx`, '字号 44 → 56');
  await c.tool('Bash', `$ vc-studio check ${c.cid}`, '{"ok":true}');
  const after = before.replace('-before.svg', '-after.svg');
  ws.write(after, studioFrame(c.cid, frame, { size: 56 }));
  c.say(`改好了：${ref?.label ? ref.label.replace(/^<[^>]*>\s*/, '') : '这一处'}放大了一号，工作台已经跳回第 ${frame} 帧，下面是改前改后。（这是演示回复）`);
  c.compare(frame, before, after);
};

/** 动作标签只有动作没有话：缺什么问什么，一次问一件（演示）。 */
const askOne: Step = async (c) => {
  c.status('正在想');
  await c.wait(800);
  const q: Record<string, string> = {
    new_ip: '好，先说说这个 IP 是谁：做什么行业、面对什么客户？',
    improve_ip: '想补充定位的哪一块：讲什么、对谁讲，还是说话的样子？',
    find_topics: '想往哪个方向找？没想好的话，我先从知识库里最近的资料挑。',
    use_as_reference: '这条资料想参考哪部分：开头、结构，还是里面的数据？',
    revise: '这里想怎么改？',
  };
  c.say(`${q[c.intent!.type] || '好的，还需要补充什么？'}（这是演示回复）`);
};

/** 小机关 #slow：跑半分钟、不停出操作和回复，用来看滚动跟随（往上翻时不被拽到底，底部出“有新内容”）。 */
const slow: Step = async (c) => {
  for (let i = 1; i <= 6; i++) {
    c.status(`正在处理第 ${i} 部分`);
    await c.tool('Read', `读取 operations/contents/${c.cid}/script.md 第 ${i} 段`, '已读');
    await c.tool('Bash', `$ python3 scripts/talking_cut.py --part ${i}`, i === 3 ? 'Error: exit 1' : '完成', i === 3);
    c.say(`第 ${i} 部分看完了：${'这一段的节奏可以再紧一点，停顿超过一秒的地方都收短。'.repeat(2)}`);
    await c.wait(1500);
  }
};

function pickStep(s: Session, text: string, intent?: MockIntent, refs: MockRef[] = []): Step {
  if (text === '#slow') return slow;
  const it = intent?.type;
  if (it === 'set_default_style' || /设为.*默认动画风格/.test(text)) return setDefault;
  if (it === 'preview_style' || /这个风格的预览图/.test(text)) return preview;
  if (it === 'make_template' || /拆成模板/.test(text)) return teardown;
  if ((it === 'change_style' || /换个动画风格|换风格/.test(text)) && s.cid && contents.has(s.cid)) return changeStyle;
  if (refs.some((r) => r.type === 'frame') && s.cid && contents.get(s.cid)?.mode === 'expert') return studioEdit;
  if (s.scripted && s.step < STEPS.length) return STEPS[s.step];
  if (!s.meta.content && s.step === 0 && !s.events.some((e) => e.kind === 'turn_end') && (!it || it === 'new_video' || it === 'find_topics') && (text || it)) {
    // 工作台里第一次说话：走主线，开一条新视频
    s.scripted = true;
    return STEPS[0];
  }
  if (it && !text && !refs.length && it !== 'continue') return askOne;
  return s.cid && contents.has(s.cid) ? videoChat : chat;
}

/* ---------- 预置数据 ---------- */

function addMaterial(name: string, scope: string, rel: string, status: Material['status'], steps: Material['steps'], thumbnail?: string): Material {
  const abs = ws.abs(rel);
  // 上传时间从文件名前面的时间戳（20261029-0930）取，取不到就是现在
  const st = /\/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(rel);
  const createdAt = st ? new Date(`${st[1]}-${st[2]}-${st[3]}T${st[4]}:${st[5]}:00+08:00`).toISOString() : new Date().toISOString();
  const m: Material = { id: `m${++materialCounter}`, name, scope, kind: kindOf(name), path: rel, size: fs.existsSync(abs) ? fs.statSync(abs).size : 0, status, steps, thumbnail, origin: 'upload', createdAt };
  materials.push(m);
  return m;
}

function videoMaterial(name: string, scope: string, stamp: string, done = true): Material {
  const rel = `data/media/${scope}/uploads/${stamp}-${name}`;
  ws.copy(ws.baseVideo, rel);
  const thumb = `${rel}.work/thumb.jpg`;
  ws.copy(ws.baseCover, thumb);
  return addMaterial(
    name,
    scope,
    rel,
    done ? 'done' : 'processing',
    done
      ? [
          { name: '读取信息', status: 'done', detail: '1080×1920 · 62 秒' },
          { name: '缩略图', status: 'done' },
          { name: '转写', status: 'done', detail: '312 字' },
        ]
      : [
          { name: '读取信息', status: 'done', detail: '1080×1920 · 48 秒' },
          { name: '缩略图', status: 'done' },
          { name: '转写', status: 'running' },
        ],
    thumb,
  );
}

function docMaterial(name: string, stamp: string, text: string, status: Material['status'] = 'stored', chars?: number): Material {
  const rel = `data/media/_inbox/uploads/${stamp}-${name}`;
  ws.write(rel, text);
  const m = addMaterial(name, '_inbox', rel, status, status === 'stored' ? [{ name: '保存', status: 'done' }] : [{ name: '读取信息', status: 'done' }, { name: '转写', status: 'running' }]);
  // 和 runner 一样给字数（文档抽出来的文字）
  m.chars = chars ?? text.replace(/\s/g, '').length;
  return m;
}

/** 不经会话直接建一个决策（发起时间、结果时间按给的毫秒数）。 */
function seedDecision(
  d: { kind: Kind; title: string; question: string; options: DecisionOption[]; content: string | null; snapshot?: string[]; styleTarget?: string },
  openedAt: number,
  result?: { words: string; option?: string; at: number; source?: string; actor?: string },
) {
  const rec = decisions.open({ ...d, allowText: true, session: null }, openedAt);
  if (result) decisions.close(rec.id, result.words, result.option ?? null, result.source || '网页', result.at, result.actor);
  return rec;
}

async function seed() {
  const now = Date.now();
  const H = 3600e3;
  const D = 24 * H;

  // 档案：IP 定位、风格
  for (const ip of IPS) ws.write(`operations/ips/${ip.id}.md`, ip.doc);
  for (const s of BUILTIN_STYLES) makePreview(s.id);
  for (const s of CUSTOM_STYLES) {
    ws.write(`operations/styles/${s.id}.md`, s.doc);
    ws.write(`operations/styles/${s.id}.json`, JSON.stringify({ name: s.name, base: s.base, overrides: {} }, null, 2));
    customStyles.push({ id: s.id, name: s.name, base: s.base, doc: `operations/styles/${s.id}.md` });
    if (s.preview) makePreview(s.id);
  }

  // CNT-0001：网页主线，已经走到成片待确认（会话绑在这条视频上）
  const web = newSession('web', '售后服务口播', now - 3 * H, { id: 'demo-web', scripted: true });
  const clock = fakeClock(now - 3 * H);
  await runTurn(web, '开一条新视频，想讲我们的售后服务', [], clock);
  web.meta.content = web.cid;
  const openId = () => decisions.list.filter((d) => d.session === web.meta.id && d.status === '待决定').at(-1)?.id || '';
  await clock.sleep(4 * 60e3);
  await runTurn(web, '选择：售后是我们的护城河', [], clock, { decision: { id: openId(), optionId: 'A' } });
  await clock.sleep(6 * 60e3);
  await runTurn(web, '选择：确认脚本', [], clock, { decision: { id: openId(), optionId: 'confirm' } });
  await clock.sleep(90 * 60e3);
  const raw = videoMaterial('口播-四段.mp4', web.cid, '20261029-0930');
  await runTurn(web, '录好了，四段都在这', [raw.id], clock);
  web.meta.title = '售后服务口播';
  upsertContent(web.cid, { title: '做企业十年，我最想说的是售后' }, clock.now());

  // 其余几条视频
  for (const c of CONTENTS) {
    const at = now - c.daysAgo * D;
    // 专家模式的视频预置成已经有工程（CNT-0007）；到了剪辑、有粗剪或成片的都写好包装参数（切到专家时能当场展开）
    const mode = c.mode || 'fast';
    contents.set(c.id, { id: c.id, title: c.title, stage: c.stage, status: c.status, next: c.next, ip: c.ip, account: c.account, platform: c.platform, style: c.style, mode, studio: mode === 'expert' ? 'ready' : 'none', createdAt: iso(at - 2 * D), updatedAt: iso(at) });
    for (const [name, text] of Object.entries(c.files)) ws.write(`operations/contents/${c.id}/${name}`, text);
    if (c.roughCut) ws.copy(ws.baseVideo, `data/media/${c.id}/edit/cut/a-roll.mp4`);
    if (c.roughCut || c.finals) ws.write(`data/media/${c.id}/edit/props.json`, JSON.stringify({ aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: c.title.slice(0, 16) }, null, 2));
    for (let v = 1; v <= (c.finals || 0); v++) {
      const n = String(v).padStart(3, '0');
      ws.copy(ws.baseVideo, `data/media/${c.id}/final/成片-v${n}.mp4`);
      ws.copy(ws.baseCover, `data/media/${c.id}/final/封面-v${n}.jpg`);
    }
  }
  contentCounter = Math.max(contentCounter, 7);
  const dir = (id: string) => `operations/contents/${id}`;
  const topicOpts = [
    { id: 'a', label: '方向一', detail: '' },
    { id: 'b', label: '方向二', detail: '' },
    { id: 'c', label: '方向三', detail: '' },
  ];
  const confirm = (label: string) => [{ id: 'confirm', label }];

  // CNT-0002：已交付，第一版提了修改意见
  seedDecision({ kind: '选题', title: '选个主题', question: '这条视频讲哪个方向？', options: topicOpts, content: 'CNT-0002', snapshot: [`${dir('CNT-0002')}/topics.md`] }, now - 9 * D, { words: '选择：方向一', option: 'a', at: now - 9 * D + H });
  seedDecision({ kind: '脚本', title: '确认口播稿', question: '这版口播稿可以开拍吗？', options: confirm('确认脚本'), content: 'CNT-0002', snapshot: [`${dir('CNT-0002')}/script.md`] }, now - 8 * D, { words: '选择：确认脚本', option: 'confirm', at: now - 8 * D + 2 * H, source: '飞书', actor: '李总（飞书）' });
  seedDecision({ kind: '成片', title: '确认成片', question: '这版成片可以发吗？', options: confirm('确认成片'), content: 'CNT-0002', snapshot: ['data/media/CNT-0002/final/成片-v001.mp4', 'data/media/CNT-0002/final/封面-v001.jpg'] }, now - 6 * D, { words: '字幕再大一点，开头快一点', at: now - 6 * D + H });
  seedDecision({ kind: '成片', title: '确认成片（第二版）', question: '改过的成片可以发吗？', options: confirm('确认成片'), content: 'CNT-0002', snapshot: ['data/media/CNT-0002/final/成片-v002.mp4', 'data/media/CNT-0002/final/封面-v002.jpg', `${dir('CNT-0002')}/final.md`] }, now - 5.5 * D, { words: '选择：确认成片', option: 'confirm', at: now - 5 * D });

  // CNT-0003：王律师，口播稿待确认（会话里有卡）
  seedDecision({ kind: '选题', title: '选个主题', question: '这条视频讲哪个方向？', options: topicOpts, content: 'CNT-0003', snapshot: [`${dir('CNT-0003')}/topics.md`] }, now - 2 * D, { words: '选择：方向一', option: 'a', at: now - 2 * D + H, source: '飞书', actor: '王律师（飞书）' });
  const lawyer = newSession('web', '劳动合同三条', now - 1.2 * D, { id: 'demo-lawyer', content: 'CNT-0003' });
  await runTurn(lawyer, '帮我把这个选题写成口播稿', [], fakeClock(now - 1.2 * D), {
    contentId: 'CNT-0003',
    step: async (c) => {
      c.status('正在写口播稿');
      await c.tool('Skill', '使用 skill video-script');
      await c.tool('Write', `修改 ${dir('CNT-0003')}/script.md`, '已写入 268 字');
      c.say(`口播稿写好了，念下来大约 50 秒，全文在 ${dir('CNT-0003')}/script.md。\n\n三条分别是**工作地点**、**试用期**、**竞业限制**，结尾提醒“具体情况具体看”。没问题就确认。`);
      c.decision({ kind: '脚本', title: '确认口播稿', question: '这版口播稿可以开拍吗？', options: confirm('确认脚本'), allowText: true, snapshot: [`${dir('CNT-0003')}/script.md`] });
    },
  });
  upsertContent('CNT-0003', { stage: '脚本', status: '待确认' }, now - 1 * D);

  // CNT-0004：王律师，录制中，素材一段传完、一段在转写
  seedDecision({ kind: '选题', title: '选个主题', question: '这条视频讲哪个方向？', options: topicOpts, content: 'CNT-0004', snapshot: [`${dir('CNT-0004')}/topics.md`] }, now - 4 * D, { words: '选择：方向一', option: 'a', at: now - 4 * D + H });
  seedDecision({ kind: '脚本', title: '确认口播稿', question: '这版口播稿可以开拍吗？', options: confirm('确认脚本'), content: 'CNT-0004', snapshot: [`${dir('CNT-0004')}/script.md`] }, now - 3 * D, { words: '选择：确认脚本', option: 'confirm', at: now - 3 * D + H });
  videoMaterial('口播-第一段.mp4', 'CNT-0004', '20261029-1010');
  const second = videoMaterial('口播-第二段.mp4', 'CNT-0004', '20261029-1015', false);
  setTimeout(() => finish(second), 60000 * SPEED);

  // CNT-0005：剪辑中，本条单独指定综艺花字
  seedDecision({ kind: '脚本', title: '确认口播稿', question: '这版口播稿可以开拍吗？', options: confirm('确认脚本'), content: 'CNT-0005', snapshot: [`${dir('CNT-0005')}/script.md`] }, now - 1 * D, { words: '选择：确认脚本', option: 'confirm', at: now - 1 * D + H });
  videoMaterial('车间口播.mp4', 'CNT-0005', '20261029-0800');

  // CNT-0006：选题待决定
  seedDecision({ kind: '选题', title: '选个主题', question: '这条视频讲哪个方向？', options: [{ id: 'a', label: '设备保养的三个误区', detail: '干货' }, { id: 'b', label: '保养周期怎么定', detail: '' }, { id: 'c', label: '保养记录怎么记', detail: '' }], content: 'CNT-0006', snapshot: [`${dir('CNT-0006')}/topics.md`] }, now - 1 * H);

  // 不挂视频的：王律师还没选默认风格；李总的新模板当默认（没设）
  seedDecision(
    { kind: '其他', title: '选动画风格', question: '王律师以后的视频默认用哪个风格？', options: BUILTIN_STYLES.map((s) => ({ id: s.id, label: s.name, detail: '' })), content: null, snapshot: BUILTIN_STYLES.map((s) => previewPath(s.id)), styleTarget: 'IP-0002' },
    now - 3 * D,
  );
  seedDecision({ kind: '其他', title: '新模板当默认', question: '把「老板讲故事」设为李总的默认风格吗？', options: confirm('设为默认'), content: null, snapshot: [previewPath('STY-0001'), 'operations/styles/STY-0001.md'] }, now - 7 * D, { words: '先不设默认，做到合适的视频再用', at: now - 7 * D + 3 * H });

  // 知识库资料
  docMaterial('公司介绍.pdf', '20261020-0900', '%PDF-1.4\n% mock\n', 'stored', 4860);
  docMaterial('2025 售后服务年报.docx', '20261021-1000', 'mock docx', 'stored', 12800);
  docMaterial('客户常问问题.md', '20261022-1100', '# 客户常问问题\n\n1. 坏了多久能到？\n2. 备件有没有库存？\n');
  const lecture = docMaterial('劳动法讲座录音.m4a', '20261028-1500', 'mock audio', 'processing');
  lecture.kind = 'audio';

  // 知识库：链接导入的视频、文章
  kb.seed(now);
  setTimeout(() => finish(lecture), 30000 * SPEED);

  // 旧会话：绑在 CNT-0002 上；工作台的一段闲聊（全局模式时代的老事件，user 的 mode 还是 boss，照样能看）
  const old = newSession('web', '成片标题改短', now - 5 * D, { id: 'demo-old', content: 'CNT-0002' });
  {
    const c = fakeClock(now - 5 * D);
    emit(old, { kind: 'user', text: '这条成片标题改短一点', mode: 'boss', source: 'web', attachments: [] }, c.now());
    await c.sleep(9000);
    const a = emit(old, { kind: 'assistant', text: '改好了：**采购避开这三个坑**（8 个字）。封面也换成了这个标题。' }, c.now());
    emit(old, { kind: 'turn_end', ok: true, costUsd: 0.06, durationMs: 9000, lastAssistantSeq: a.seq, denials: [] }, c.now());
  }
  const desk = newSession('web', '下个月发几条', now - 20 * H, { id: 'demo-desk' });
  {
    const c = fakeClock(now - 20 * H);
    emit(desk, { kind: 'user', text: '下个月发几条合适？', mode: 'boss', source: 'web', attachments: [] }, c.now());
    await c.sleep(12000);
    const a = emit(desk, { kind: 'assistant', text: '刚起号建议**每周两到三条**，一个月 10 条左右。李总的选题储备够 6 条，我按“售后、采购、创业”三类轮着排，下周一给你排期。' }, c.now());
    emit(desk, { kind: 'turn_end', ok: true, costUsd: 0.04, durationMs: 12000, lastAssistantSeq: a.seq, denials: [] }, c.now());
  }
  usage.totalCostUsd = Math.round((usage.totalCostUsd + 1.86) * 100) / 100;
  usage.turns += 9;
  usage.renderSeconds += 98;
  usage.renderWallSeconds += 171;
  usage.renders += 2;

  // CNT-0007：专家模式的视频（客户在视频面板里切过去的）。对话按专家模式显示：粗剪时有协作员工和操作，
  // 剪辑时数字员工直接建了专家工程；后来在工作台里点了字卡标题说要改，改完有一组对比图
  writeFontPreviews(ws);
  themes.overrides.set('CNT-0007', { 'fonts.title': 'wenkai' });
  const studioSession = newSession('web', '一台设备的十年', now - 2 * H, { id: 'demo-studio', content: 'CNT-0007' });
  {
    const c = fakeClock(now - 2 * H);
    const raw7 = videoMaterial('设备十年-口播.mp4', 'CNT-0007', '20261104-0900');
    emit(studioSession, { kind: 'user', text: '口播录好了，开始剪吧', mode: 'expert', source: 'web', attachments: [{ id: raw7.id, name: raw7.name, path: raw7.path }], content: 'CNT-0007' }, c.now());
    await c.sleep(3000);
    emit(studioSession, { kind: 'status', text: '正在转写口播' }, c.now());
    emit(studioSession, { kind: 'agent', id: 'x-a1', status: 'running', name: '转写' }, c.now());
    await c.sleep(4000);
    emit(studioSession, { kind: 'agent_activity', agentId: 'x-a1', text: `ffprobe ${raw7.path}` }, c.now());
    emit(studioSession, { kind: 'agent_activity', agentId: 'x-a1', text: '1080×1920，71 秒；whisper 转写 356 字' }, c.now());
    await c.sleep(6000);
    emit(studioSession, { kind: 'agent', id: 'x-a1', status: 'done', name: '转写', summary: '转写完成，356 字，三段都在' }, c.now());
    emit(studioSession, { kind: 'status', text: '正在粗剪' }, c.now());
    emit(studioSession, { kind: 'tool', toolUseId: 'x0', name: 'Bash', summary: '$ vc cut CNT-0007 --script operations/contents/CNT-0007/script.md' }, c.now());
    await c.sleep(7000);
    emit(studioSession, { kind: 'tool_result', toolUseId: 'x0', isError: false, summary: '删去 9 处，粗剪 58.2 秒' }, c.now());
    emit(studioSession, { kind: 'assistant', text: '粗剪好了，原片 71 秒剪到 58 秒。删了这几处，要恢复哪句跟我说：\n\n| 位置 | 删掉的 |\n| --- | --- |\n| 00:04 | “这个……这台设备” 的口误 |\n| 00:21 | 重复的“坏过七次” |\n| 00:47 | 咳嗽和两秒停顿 |' }, c.now());
    emit(studioSession, { kind: 'status', text: '正在建专家工程' }, c.now());
    emit(studioSession, { kind: 'tool', toolUseId: 'x1', name: 'Bash', summary: '$ vc-studio new CNT-0007 --from props' }, c.now());
    await c.sleep(9000);
    emit(studioSession, { kind: 'tool_result', toolUseId: 'x1', isError: false, summary: '已展开 4 个场景、12 个元件' }, c.now());
    emit(studioSession, { kind: 'tool', toolUseId: 'x1b', name: 'Bash', summary: '$ vc-studio render CNT-0007 --out data/media/CNT-0007/final/成片-v001.mp4' }, c.now());
    await c.sleep(30000);
    emit(studioSession, { kind: 'tool_result', toolUseId: 'x1b', isError: false, summary: '1080×1920，58.2 秒' }, c.now());
    const a1 = emit(studioSession, { kind: 'assistant', text: '第一版出来了：`data/media/CNT-0007/final/成片-v001.mp4`。\n\n这条是专家模式，工程已经建好，可以在**视频工作台**里逐帧看：点对话头上的“工作台”，在画面上点一个元件，它会进到输入框里，再说要怎么改。' }, c.now());
    emit(studioSession, { kind: 'turn_end', ok: true, costUsd: 0.31, durationMs: 69000, lastAssistantSeq: a1.seq, denials: [] }, c.now());
    await c.sleep(25 * 60e3);
    const frameRef = { type: 'frame', id: 'CNT-0007', frame: 361, label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', composition: 'Main' };
    emit(studioSession, { kind: 'user', text: '标题换成霞鹜文楷，字再大一点', mode: 'expert', source: 'web', attachments: [], content: 'CNT-0007', refs: [frameRef] }, c.now());
    const before = 'data/media/CNT-0007/studio/.compare/361-before.svg';
    const after = 'data/media/CNT-0007/studio/.compare/361-after.svg';
    ws.write(before, studioFrame('CNT-0007', 361, { font: 'serif', size: 44 }));
    ws.write(after, studioFrame('CNT-0007', 361, { font: 'wenkai', size: 56 }));
    await c.sleep(3000);
    emit(studioSession, { kind: 'tool', toolUseId: 'x2', name: 'Bash', summary: '$ vc theme set CNT-0007 fonts.title=wenkai' }, c.now());
    emit(studioSession, { kind: 'tool_result', toolUseId: 'x2', isError: false, summary: '已改 theme.json' }, c.now());
    emit(studioSession, { kind: 'tool', toolUseId: 'x3', name: 'Edit', summary: '修改 data/media/CNT-0007/studio/src/scenes/Hook.tsx' }, c.now());
    await c.sleep(8000);
    emit(studioSession, { kind: 'tool_result', toolUseId: 'x3', isError: false, summary: '字号 44 → 56' }, c.now());
    const a2 = emit(studioSession, { kind: 'assistant', text: '改好了：字卡标题换成**霞鹜文楷**（改的是这条视频的主题，别的字卡跟着变），这一张的字号从 44 放大到 56。工作台已经跳回第 361 帧，下面是改前改后。' }, c.now());
    emit(studioSession, { kind: 'turn_end', ok: true, costUsd: 0.18, durationMs: 11000, lastAssistantSeq: a2.seq, denials: [] }, c.now());
    emit(studioSession, { kind: 'compare', content: 'CNT-0007', frame: 361, before, after }, c.now());
  }

  // 飞书会话：一轮慢慢跑的选题研究（约 5 分钟），让列表里有“运行中”的会话
  const feishu = newSession('feishu', '下周发什么', now - 3 * 60e3, { id: 'demo-terminal' });
  void feishuTurn(feishu);
}

function finish(m: Material) {
  m.status = 'done';
  for (const s of m.steps) if (s.status === 'running') Object.assign(s, { status: 'done', detail: m.kind === 'audio' ? '1 小时 12 分，转写 1.8 万字' : '286 字' });
}

async function feishuTurn(s: Session) {
  s.meta.running = true;
  const c = liveClock(s);
  emit(s, { kind: 'user', text: '下周发什么好？给我几个方向', source: 'feishu', attachments: [] }, Date.now() - 50e3);
  const start = Date.now() - 50e3;
  let lastAssistantSeq: number | null = null;
  let ok = true;
  try {
    emit(s, { kind: 'status', text: '正在看同行最近的爆款' }, Date.now() - 45e3);
    emit(s, { kind: 'tool', toolUseId: 'f1', name: 'WebSearch', summary: '搜索：工业设备 老板 口播 爆款' }, Date.now() - 44e3);
    emit(s, { kind: 'tool_result', toolUseId: 'f1', isError: false, summary: '找到 23 条' }, Date.now() - 40e3);
    for (const [ms, text] of [
      [60e3, '正在对比同行的开头写法'],
      [90e3, '正在挑适合老板本人讲的'],
      [90e3, '正在整理下周的选题'],
    ] as const) {
      await c.sleep(ms);
      emit(s, { kind: 'status', text }, Date.now());
    }
    await c.sleep(60e3);
    const a = emit(s, { kind: 'assistant', text: '下周可以发这两个方向：\n\n1. **设备坏了先查这三处**：干货，客户自己能排查\n2. **我们为什么不打价格战**：观点型，适合老板本人讲\n\n想先做哪个，在网页或飞书里回我一句就行。' }, Date.now());
    lastAssistantSeq = a.seq;
  } catch {
    ok = false;
    emit(s, { kind: 'system', text: '已停止' }, Date.now());
  }
  emit(s, { kind: 'turn_end', ok, costUsd: 0.21, durationMs: Date.now() - start, lastAssistantSeq, denials: [] }, Date.now());
  usage.totalCostUsd = Math.round((usage.totalCostUsd + 0.21) * 100) / 100;
  usage.turns += 1;
  s.meta.running = false;
  s.stop = false;
}

/* ---------- 素材处理（假的） ---------- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms * SPEED));

async function processMaterial(m: Material) {
  await sleep(600);
  m.status = 'processing';
  const step = (name: string) => m.steps.find((s) => s.name === name)!;
  step('读取信息').status = 'running';
  await sleep(700);
  Object.assign(step('读取信息'), { status: 'done', detail: m.kind === 'video' ? '1080×1920 · 62 秒' : `${Math.round(m.size / 1024)} KB` });
  step('缩略图').status = 'running';
  await sleep(600);
  if (m.kind === 'video') m.thumbnail = ws.thumbnail(m.path);
  else if (m.kind === 'image') m.thumbnail = m.path;
  step('缩略图').status = m.thumbnail ? 'done' : 'skipped';
  const tr = step('转写');
  if (m.kind === 'video' || m.kind === 'audio') {
    tr.status = 'running';
    await sleep(2200);
    Object.assign(tr, { status: 'done', detail: '312 字' });
  } else Object.assign(tr, { status: 'skipped', detail: '不是音视频' });
  m.status = 'done';
}

/* ---------- 一条视频的全部成果 ---------- */

const FILE_KINDS = ['topics', 'brief', 'script', 'recording-guide', 'storyboard', 'production-plan', 'final'];

function contentDetail(id: string) {
  const c = contents.get(id);
  if (!c) return null;
  const dirRel = `operations/contents/${id}`;
  const files: { name: string; path: string; kind: string; updatedAt: string }[] = [];
  const walk = (rel: string) => {
    const abs = ws.abs(rel ? `${dirRel}/${rel}` : dirRel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!(rel === '' && e.name === 'decisions')) walk(child);
      } else if (/\.md$/i.test(e.name)) {
        const base = e.name.replace(/\.md$/i, '');
        files.push({ name: child, path: `${dirRel}/${child}`, kind: !rel && FILE_KINDS.includes(base) ? base : 'other', updatedAt: iso(fs.statSync(ws.abs(`${dirRel}/${child}`)).mtimeMs) });
      }
    }
  };
  walk('');
  files.sort((a, b) => (FILE_KINDS.indexOf(a.kind) + 100) % 100 - (FILE_KINDS.indexOf(b.kind) + 100) % 100);
  const finals = new Map<number, { version: number; video?: string; cover?: string }>();
  const finalDir = ws.abs(`data/media/${id}/final`);
  if (fs.existsSync(finalDir))
    for (const f of fs.readdirSync(finalDir)) {
      const m = /^(成片|封面)-v(\d+)\.(mp4|jpe?g|png)$/i.exec(f);
      if (!m) continue;
      const v = Number(m[2]);
      const cur = finals.get(v) || { version: v };
      if (m[1] === '成片') cur.video = `data/media/${id}/final/${f}`;
      else cur.cover = `data/media/${id}/final/${f}`;
      finals.set(v, cur);
    }
  const roughCut = `data/media/${id}/edit/cut/a-roll.mp4`;
  return {
    ...publicContent(c),
    style: resolveStyle(c),
    files,
    uploads: materials.filter((m) => m.scope === id),
    ...(fs.existsSync(ws.abs(roughCut)) ? { roughCut } : {}),
    finals: [...finals.values()].sort((a, b) => b.version - a.version),
    decisions: decisions.summary({ content: id }),
    sessions: [...sessions.values()].filter((s) => inVideo(s.meta, id)).map((s) => s.meta),
  };
}

/* ---------- HTTP ---------- */

function send(res: ServerResponse, status: number, body?: unknown) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    return {};
  }
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function serveFile(req: IncomingMessage, res: ServerResponse, rel: string) {
  let decoded: string;
  try {
    decoded = rel.split('/').map(decodeURIComponent).join('/');
  } catch {
    return send(res, 400, { error: '路径不对' });
  }
  const abs = ws.resolve(decoded);
  if (!abs) return send(res, 403, { error: '不能读这个路径' });
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    return send(res, 404, { error: '没有这个文件' });
  }
  if (!st.isFile()) return send(res, 404, { error: '不是文件' });
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, st.size - 1);
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(abs, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(abs).pipe(res);
}

function stream(req: IncomingMessage, res: ServerResponse, s: Session, after: number) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(': ok\n\n');
  for (const e of s.events) if (e.seq > after) res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
  s.subscribers.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(ping);
    s.subscribers.delete(res);
  });
}

async function upload(req: IncomingMessage, res: ServerResponse, url: URL) {
  const name = path.basename(url.searchParams.get('name') || 'upload.bin').replace(/[\\/:*?"<>|]/g, '_');
  const scope = url.searchParams.get('scope') || '_inbox';
  if (!/^(_inbox|CNT-\d{4})$/.test(scope)) return send(res, 400, { error: '归属不对' });
  // replaces：补传给“需要上传”的知识库条目，那条回到处理中，不新增条目
  const replaces = url.searchParams.get('replaces');
  const target = replaces ? materials.find((x) => x.id === replaces) : undefined;
  if (replaces && !target) return send(res, 404, { error: `知识库里没有 ${replaces}` });
  // 和 runner 一样：只接受导不进来的视频链接条目 + 视频文件；文章失败的照旧单独上传
  if (target && (target.status !== 'needs_upload' || target.origin !== 'link')) return send(res, 400, { error: '这条不是导不进来的视频链接，不能补传' });
  if (target && !/\.(mp4|mov|m4v|webm|mkv)$/i.test(name)) return send(res, 400, { error: '补传要视频文件' });
  const rel = `data/media/${scope}/uploads/${stamp()}-${name}`;
  const abs = ws.abs(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const out = fs.createWriteStream(abs);
  try {
    await new Promise<void>((resolve, reject) => {
      req.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
      req.on('error', reject);
    });
  } catch {
    return send(res, 500, { error: '写盘失败' });
  }
  if (target) {
    kb.attachUpload(target, rel, name, fs.statSync(abs).size);
    return send(res, 200, target);
  }
  const m = addMaterial(name, scope, rel, 'queued', [
    { name: '读取信息', status: 'pending' },
    { name: '缩略图', status: 'pending' },
    { name: '转写', status: 'pending' },
  ]);
  send(res, 201, m);
  void processMaterial(m);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://mock');
  const p = url.pathname;
  const method = req.method || 'GET';
  try {
    if (p === '/health') return send(res, 200, { ok: true, version: 'mock' });
    if (p === '/api/sessions' && method === 'GET') {
      const content = url.searchParams.get('content');
      // stoppable：和下面的停止接口一致，飞书那边起的一轮停不了
      return send(
        res,
        200,
        [...sessions.values()].map((s) => ({ ...s.meta, stoppable: s.meta.running && s.meta.source !== 'feishu' })).filter((m) => !content || inVideo(m, content)),
      );
    }
    if (p === '/api/sessions' && method === 'POST') {
      const body = await readJson(req);
      const content = typeof body.content === 'string' && body.content ? body.content : null;
      if (content && !contents.has(content)) return send(res, 400, { error: `没有 ${content} 这条视频` });
      const s = newSession('web', '新会话', Date.now(), { content });
      return send(res, 200, { id: s.meta.id });
    }
    const m = /^\/api\/sessions\/([^/]+)\/(events|stream|messages|stop)$/.exec(p);
    if (m) {
      const s = sessions.get(decodeURIComponent(m[1]));
      if (!s) return send(res, 404, { error: '没有这个会话' });
      const after = Number(url.searchParams.get('after') || 0);
      if (m[2] === 'events' && method === 'GET') return send(res, 200, s.events.filter((e) => e.seq > after));
      if (m[2] === 'stream' && method === 'GET') return stream(req, res, s, after);
      if (m[2] === 'messages' && method === 'POST') {
        const body = await readJson(req);
        const text = String(body.text ?? '');
        if (text === '#401') return send(res, 401, { error: '访问链接无效' });
        if (s.meta.running) return send(res, 409, { error: '这个会话正在处理中' });
        // 和 runner 一样：请求体里的 mode 不看，模式按对话绑定的视频算
        const attachments = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
        const d = body.decision as { id?: unknown; optionId?: unknown } | undefined;
        const decision: DecisionAnswer | undefined = d && typeof d.id === 'string' ? { id: d.id, ...(typeof d.optionId === 'string' ? { optionId: d.optionId } : {}) } : undefined;
        if (decision && !decisions.list.some((x) => x.id === decision.id)) return send(res, 400, { error: `没有这个决策：${decision.id}` });
        const contentId = typeof body.contentId === 'string' && body.contentId ? body.contentId : undefined;
        if (contentId && !contents.has(contentId)) return send(res, 400, { error: `没有 ${contentId} 这条视频` });
        // 引用和动作：动作只认 type，名字按 mock 自己的表（真 runner 同理，前端传的 label 忽略）
        const refs = (Array.isArray(body.refs) ? body.refs : []).filter((r): r is MockRef => !!r && typeof r === 'object' && typeof (r as MockRef).type === 'string');
        const it = body.intent && typeof body.intent === 'object' ? String((body.intent as { type?: unknown }).type || '') : '';
        if (it && !INTENT_LABEL[it]) return send(res, 400, { error: `不认识的动作：${it}` });
        const intent = it ? { type: it, label: INTENT_LABEL[it] } : undefined;
        if (!text.trim() && !refs.length && !intent && !attachments.length) return send(res, 400, { error: '消息是空的' });
        s.meta.running = true;
        void runTurn(s, text, attachments, liveClock(s), { decision, contentId, refs, intent });
        return send(res, 202, { ok: true, userSeq: s.lastUserSeq });
      }
      if (m[2] === 'stop' && method === 'POST') {
        const stopping = s.meta.running && s.meta.source !== 'feishu';
        if (stopping) s.stop = true;
        return send(res, 200, { ok: true, stopping });
      }
    }
    if (p === '/api/uploads' && method === 'PUT') return upload(req, res, url);
    if (p === '/api/materials') return send(res, 200, materials);
    if (p === '/api/intents') return send(res, 200, Object.entries(INTENT_LABEL).map(([type, label]) => ({ type, label })));
    if (p === '/api/knowledge' && method === 'GET') return send(res, 200, kb.list(url.searchParams));
    if (p === '/api/knowledge' && method === 'POST') {
      const r = kb.add(await readJson(req));
      return send(res, r.status, r.body);
    }
    const km = /^\/api\/knowledge\/([^/]+)$/.exec(p);
    if (km && method === 'GET') {
      const d = kb.detail(decodeURIComponent(km[1]));
      return d ? send(res, 200, d) : send(res, 404, { error: '知识库里没有这条' });
    }
    if (p === '/api/contents') return send(res, 200, [...contents.values()].sort((a, b) => a.id.localeCompare(b.id)).map(publicContent));
    const mm = /^\/api\/contents\/([^/]+)\/mode$/.exec(p);
    if (mm && method === 'POST') {
      const c = contents.get(decodeURIComponent(mm[1]));
      if (!c) return send(res, 404, { error: '没有这条视频' });
      const body = await readJson(req);
      if (body.mode !== 'fast' && body.mode !== 'expert') return send(res, 400, { error: 'mode 只能是 fast 或 expert' });
      const r = switchMode(c, body.mode);
      return send(res, r.status, r.body);
    }
    const cm = /^\/api\/contents\/([^/]+)$/.exec(p);
    if (cm) {
      const d = contentDetail(decodeURIComponent(cm[1]));
      return d ? send(res, 200, d) : send(res, 404, { error: '没有这条视频' });
    }
    if (p === '/api/decisions') return send(res, 200, decisions.summary({ content: url.searchParams.get('content'), status: url.searchParams.get('status') }));
    if (p === '/api/ips') return send(res, 200, ips);
    if (p === '/api/accounts') return send(res, 200, ACCOUNTS);
    if (p === '/api/styles')
      return send(
        res,
        200,
        allStyles().map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          ...(s.base ? { base: s.base } : {}),
          ...(fs.existsSync(ws.abs(previewPath(s.id))) ? { preview: previewPath(s.id) } : {}),
          ...(s.doc ? { doc: s.doc } : {}),
        })),
      );
    if (p === '/api/fonts' && method === 'GET')
      return send(
        res,
        200,
        FONTS.map((f) => ({ id: f.id, name: f.name, use: f.use, license: f.id === 'mono' ? null : 'OFL-1.1', available: f.id !== 'mashan', preview: fontPreviewPath(f.id) })),
      );
    const tm = /^\/api\/themes\/([^/]+)$/.exec(p);
    if (tm) {
      const t = themeTarget(decodeURIComponent(tm[1]));
      if (!t) return send(res, 404, { error: `没有 ${decodeURIComponent(tm[1])}` });
      if (method === 'GET') return send(res, 200, themes.show(t));
      if (method === 'PATCH') {
        const r = themes.patch(t, await readJson(req));
        return send(res, r.status, r.body);
      }
    }
    if (p.startsWith('/api/studio/') && (await studio.api(method, p, () => readJson(req), (status, body) => send(res, status, body)))) return;
    if (p.startsWith('/studio-mock/')) {
      const cid = decodeURIComponent(p.split('/')[2] || '');
      const t = themeTarget(cid);
      if (t && (await studio.page(req, res, p, () => readJson(req), { font: themes.titleFont(t), accent: themes.accent(t) }))) return;
    }
    if (p === '/api/usage') return send(res, 200, usage);
    if (p.startsWith('/api/files/') && (method === 'GET' || method === 'HEAD')) return serveFile(req, res, p.slice('/api/files/'.length));
    send(res, 404, { error: '没有这个接口' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'mock 出错了' });
  }
});

await seed();
server.listen(PORT, HOST, () => {
  console.log(`[mock] http://${HOST}:${PORT}  工作区 ${ws.root}  剧本节奏 ×${SPEED}`);
});
