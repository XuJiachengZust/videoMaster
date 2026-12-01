// 会话：索引、事件日志、实时推送、用 Agent SDK 跑一轮。
// 网页会话由 runner 建索引并写事件；别处（终端里的 claude）起的会话只在 Claude Code 的会话文件里（来源值沿用旧名 feishu），
// 列出来、读历史时现转；网页第一次对它发消息时把转好的历史落进日志（“接管”），之后照网页会话处理，
// 闲着时把会话文件里新增的条目（终端里接着跑的轮次）补进日志。
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Options, PermissionMode, SDKMessage, Settings } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnv } from './childenv.ts';
import { outsideRules } from './claude-home.ts';
import type { Config } from './config.ts';
import { getContent } from './db/archive.ts';
import type { Db } from './db/db.ts';
import { loadSessions, saveSession, type SessionEntry } from './db/records.ts';
import { recordCompact, recordTurn } from './db/usage.ts';
import { Normalizer, round6, type ActiveIntent, type Attachment, type EventBody, type Mode, type Ref, type RunnerEvent, type Source } from './events.ts';
import { capabilityOptions, compactThreshold } from './model.ts';
import { buildPrompt, contentNote, decisionNote, intentNote } from './prompt.ts';
import { hasPathOrLink, sessionTitle, touches } from './sessionmeta.ts';
import {
  convertEntries,
  lastCostState,
  listTranscripts,
  readEntries,
  transcriptMeta,
  transcriptPath,
  type TranscriptMeta,
} from './transcripts.ts';
import { HttpError, errorText, isoTime, readJsonl } from './util.ts';

/** 可注入的 SDK query（测试里换成录好的消息序列）。 */
export type QueryHandle = AsyncIterable<SDKMessage> & { interrupt?: () => Promise<unknown>; close?: () => void };
export type QueryFn = (params: { prompt: string; options?: Options }) => QueryHandle;

export type SessionInfo = {
  id: string;
  title: string;
  source: Source;
  createdAt: string;
  updatedAt: string;
  running: boolean;
  /** 正在跑的这一轮是 runner 起的、能停（终端里起的停不了）。 */
  stoppable: boolean;
  /** 绑定的视频（CNT-XXXX），没绑（包括还没被网页接管的终端会话）为 null。 */
  content: string | null;
  /** 这个对话涉及的所有视频（绑定的在前），这几条视频下都列出它；没接管的终端会话为空。 */
  videos: string[];
};

type IndexEntry = SessionEntry;

type Subscriber = { fn: (e: RunnerEvent) => void; seq: number };

/** 按编号去重推送：同一条不会推两次，补发和实时之间不会漏。 */
function deliver(sub: Subscriber, e: RunnerEvent): void {
  if (e.seq <= sub.seq) return;
  sub.seq = e.seq;
  sub.fn(e);
}

type Run = { query: QueryHandle | null; abort: AbortController; norm: Normalizer; stopped: boolean };

/** 一次后台压缩（docs/mvp.md“会话压缩”）。 */
type Compaction = { query: QueryHandle | null; abort: AbortController; done: Promise<void> };

/**
 * 压缩说明（/compact 后面的话）。工作区 AGENTS.md“压缩时保留”写的是同样的要求（Claude Code 自己压缩时照它）。
 */
export const COMPACT_INSTRUCTIONS =
  '只留接着干活需要的：客户说过、还没写进记录的偏好、禁忌和要求照原话留；在做哪条视频（编号）、做到哪一步、在等客户什么；试过没成的做法和原因。' +
  '文件内容、逐词稿、搜索结果、规则原文都不留，只留路径、决策编号、知识库条目编号。' +
  '视频的阶段、状态和待决定的决策以压缩后补进来的状态为准；要以前对话的原话用 vc history 查。';

type Live = {
  id: string;
  entry: IndexEntry | null;
  lastSeq: number;
  subscribers: Set<Subscriber>;
  run: Run | null;
  /** 正在后台压缩上下文；这时来的消息等它压完再开跑。 */
  compaction: Compaction | null;
  poller: NodeJS.Timeout | null;
  /** 没接管的终端会话：上次推送时会话文件的大小。 */
  polledSize: number;
};

/** 终端会话最后一句还没收尾、且这么久之内有写入，就当作 它正在跑。 */
const FEISHU_BUSY_MS = 120_000;
const POLL_MS = 2000;

/** 网页决策卡：点了哪个决策的哪个选项（输入框发的文字没有 optionId）。 */
export type DecisionClick = { id: string; optionId: string | null };

/** contentId：在说哪条视频（调用方先校验存在）。模式不由调用方给，按在说的视频的 content.mode 算。 */
export type SendInput = {
  text: string;
  attachments: Attachment[];
  refs?: Ref[];
  intent?: ActiveIntent | null;
  decision?: DecisionClick | null;
  contentId?: string | null;
};

/** 替 agent 记录网页上点的决策卡：记上了返回 null，没记（决策不存在、已决定、选项不对……）返回原因。 */
export type RecordDecision = (click: DecisionClick, words: string, sessionId: string) => string | null;

/** 一轮的概况（给钩子）：会话、这条消息带的引用、在说哪条视频（轮末交给 after 时按会话的绑定更新）。 */
export type TurnInfo = { sessionId: string; refs: Ref[]; content: string | null };

/**
 * 每轮前后的钩子（视频工作台的改前改后对比图、专家工程存版本，见 studio.ts）：before 在发给数字员工之前跑完，
 * 返回值在这一轮结束后交给 after；after 可以往这个会话追加事件（在 turn_end 之后）。出错只记日志，不影响对话。
 */
export type TurnHooks = {
  before(turn: TurnInfo): Promise<unknown>;
  after(turn: TurnInfo, state: unknown, emit: (body: EventBody) => void): Promise<void>;
};

export class Sessions {
  private config: Config;
  private query: QueryFn;
  private db: Db;
  private recordDecision: RecordDecision | null;
  private dir: string;
  private index: IndexEntry[];
  private live = new Map<string, Live>();
  private pollMs: number;
  private hooks: TurnHooks | null;
  /** 还没跑完的 after 钩子（idle 等它们）。 */
  private pendingHooks = new Set<Promise<void>>();

  constructor(config: Config, query: QueryFn, opts: { db: Db; pollMs?: number; recordDecision?: RecordDecision; hooks?: TurnHooks }) {
    this.config = config;
    this.query = query;
    this.db = opts.db;
    this.recordDecision = opts.recordDecision ?? null;
    this.hooks = opts.hooks ?? null;
    this.pollMs = opts.pollMs ?? POLL_MS;
    this.dir = join(config.workspace, '.video-core', 'sessions');
    mkdirSync(this.dir, { recursive: true });
    this.index = loadSessions(this.db);
    this.recover();
    this.reviewContent();
  }

  /**
   * 启动时复核自动补的归属（docs/mvp.md）：第一句话就带着视频的（在视频页里开始、建会话时带了 content）不动；
   * 别的网页会话按数字员工真的动过哪条视频重算，正好一条就绑上，否则解绑。
   * 以前的规则是“日志里只提到一条视频就补绑”，会把只是提到编号的闲聊（比如做风格模板）错绑到视频上。
   * 顺手把带着路径和链接的旧标题按第一句话重起一遍。
   */
  private reviewContent(): void {
    for (const entry of this.index) {
      let events: RunnerEvent[];
      try {
        events = readJsonl<RunnerEvent>(this.logFile(entry.id));
      } catch {
        continue;
      }
      let changed = false;
      if (entry.source === 'web') {
        const first = events.find((e) => e.kind === 'user');
        if (first?.kind === 'user' && hasPathOrLink(entry.title)) {
          const title = sessionTitle({ text: first.text, intent: first.intent, attachments: first.attachments });
          if (title && title !== entry.title) {
            entry.title = title;
            changed = true;
          }
        }
        // 第一句话带着视频（或者还没说话、建会话时就带了视频）：是客户自己定的，不动
        const explicit = first ? first.kind === 'user' && !!first.content : !!entry.content;
        const next = explicit ? (entry.content ?? null) : this.bindTarget(events);
        if (next !== (entry.content ?? null)) {
          entry.content = next;
          changed = true;
        }
      }
      const videos = this.videosOf(entry, events);
      if (videos.join() !== (entry.videos ?? []).join()) {
        entry.videos = videos;
        changed = true;
      }
      if (changed) this.store(entry);
    }
  }

  /** 客户库里真有的视频（保持顺序）。 */
  private existing(ids: string[]): string[] {
    return ids.filter((id) => this.db.get('SELECT id FROM content WHERE id = ?', id));
  }

  /**
   * 没带视频开始的会话绑哪条：数字员工动过的视频正好一条就是它；不止一条时，这个对话建出来的正好一条就绑它
   * （对话转成了这条视频，顺手动了别的）；否则 null。
   */
  private bindTarget(events: RunnerEvent[]): string | null {
    const { worked, created } = touches(events);
    const real = this.existing(worked);
    if (real.length === 1) return real[0];
    const made = this.existing(created);
    return made.length === 1 ? made[0] : null;
  }

  /** 会话涉及的所有视频：绑定的在前，再加数字员工动过的（客户库里有的）。 */
  private videosOf(entry: IndexEntry, events: RunnerEvent[]): string[] {
    return [...new Set([...(entry.content ? [entry.content] : []), ...this.existing(touches(events).worked)])];
  }

  /** 这条输入的模式：在说的视频是专家模式就是 expert，其余（快速模式的视频、没在说哪条视频）是 fast。 */
  private modeOf(contentId: string | null): Mode {
    return contentId && getContent(this.db, contentId)?.mode === 'expert' ? 'expert' : 'fast';
  }

  private stageOf(contentId: string): string | null {
    return this.db.get<{ stage: string }>('SELECT stage FROM content WHERE id = ?', contentId)?.stage ?? null;
  }

  // ---------- 索引（session 表）和日志 ----------

  /** 把一条索引写回库（runner 关掉之后的收尾不再写）。 */
  private store(entry: IndexEntry): void {
    if (this.db.closed) return;
    saveSession(this.db, entry);
  }

  private logFile(id: string): string {
    return join(this.dir, `${id}.jsonl`);
  }

  private entryOf(id: string): IndexEntry | null {
    return this.index.find((e) => e.id === id) ?? null;
  }

  private claimed(): Set<string> {
    const ids = new Set<string>();
    for (const e of this.index) {
      ids.add(e.id);
      ids.add(e.claudeSessionId);
      for (const a of e.aliases) ids.add(a);
    }
    return ids;
  }

  private liveOf(id: string): Live {
    let live = this.live.get(id);
    if (!live) {
      const entry = this.entryOf(id);
      let lastSeq = 0;
      if (entry) {
        const events = readJsonl<RunnerEvent>(this.logFile(id));
        lastSeq = events.length ? events[events.length - 1].seq : 0;
      }
      live = { id, entry, lastSeq, subscribers: new Set(), run: null, compaction: null, poller: null, polledSize: -1 };
      this.live.set(id, live);
    }
    return live;
  }

  private write(live: Live, event: RunnerEvent): void {
    appendFileSync(this.logFile(live.id), JSON.stringify(event) + '\n');
    for (const sub of live.subscribers) deliver(sub, event);
  }

  /** 追加一条事件：编号、落盘、推给订阅者。 */
  private append(live: Live, body: EventBody, ts?: string): RunnerEvent {
    const event = { ...body, seq: ++live.lastSeq, ts: ts ?? isoTime() } as RunnerEvent;
    this.write(live, event);
    if (live.entry) live.entry.updatedAt = event.ts;
    return event;
  }

  /** 上次退出时有没跑完的轮次：补一条错误和 turn_end，跳过那一轮在会话文件里的内容。 */
  private recover(): void {
    for (const entry of this.index) {
      if (!entry.activeTurn) continue;
      const live = this.liveOf(entry.id);
      this.append(live, { kind: 'error', text: '上次运行意外中断' });
      this.append(live, { kind: 'turn_end', ok: false, costUsd: null, durationMs: 0, lastAssistantSeq: null, denials: [] });
      entry.activeTurn = false;
      entry.cursor = this.transcriptEnd(entry);
      this.store(entry);
    }
  }

  private transcriptFile(entry: IndexEntry): string | null {
    return transcriptPath(this.config.claudeConfigDir, this.config.workspace, entry.claudeSessionId);
  }

  private transcriptEnd(entry: IndexEntry): number {
    const file = this.transcriptFile(entry);
    return file ? readEntries(file).end : 0;
  }

  /** 已建索引的会话：把会话文件里 cursor 之后新增的条目转成事件补进日志（跑着的时候不补）。 */
  private sync(live: Live): void {
    const entry = live.entry;
    if (!entry || live.run || live.compaction) return;
    const file = this.transcriptFile(entry);
    if (!file) return;
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    if (size <= entry.cursor) return;
    const { entries, end } = readEntries(file);
    if (end <= entry.cursor) return;
    const events = convertEntries(entries, { workspace: this.config.workspace, from: entry.cursor, startSeq: live.lastSeq, skipWebTurns: true });
    for (const event of events) {
      live.lastSeq = event.seq;
      this.write(live, event);
      entry.updatedAt = event.ts;
    }
    entry.cursor = end;
    // 终端里接着跑的轮次里可能动了别的视频
    if (events.length) {
      try {
        entry.videos = this.videosOf(entry, readJsonl<RunnerEvent>(this.logFile(entry.id)));
      } catch {
        // 读不到日志就下次再算
      }
    }
    this.store(entry);
  }

  // ---------- 列表、历史 ----------

  list(): SessionInfo[] {
    const metas = new Map<string, TranscriptMeta>();
    for (const m of listTranscripts(this.config.claudeConfigDir, this.config.workspace)) metas.set(m.id, m);
    const claimed = this.claimed();
    const out: SessionInfo[] = [];
    for (const e of this.index) {
      const meta = metas.get(e.claudeSessionId);
      const live = this.live.get(e.id);
      const updated = meta && meta.updatedAt > e.updatedAt ? meta.updatedAt : e.updatedAt;
      out.push({
        id: e.id,
        title: e.title,
        source: e.source,
        createdAt: e.createdAt,
        updatedAt: updated,
        running: Boolean(live?.run) || (e.source === 'feishu' && this.feishuBusy(meta)),
        stoppable: Boolean(live?.run),
        content: e.content ?? null,
        videos: [...new Set([...(e.content ? [e.content] : []), ...(e.videos ?? [])])],
      });
    }
    for (const m of metas.values()) {
      if (claimed.has(m.id)) continue;
      out.push({ id: m.id, title: m.title, source: 'feishu', createdAt: m.createdAt, updatedAt: m.updatedAt, running: this.feishuBusy(m), stoppable: false, content: null, videos: [] });
    }
    return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }

  /** 会话文件里终端那边的最后一句还没收尾、而且最近还在写，就当作 它正在跑这个会话。 */
  private feishuBusy(meta: TranscriptMeta | undefined | null): boolean {
    return Boolean(meta?.open && Date.now() - meta.mtimeMs < FEISHU_BUSY_MS);
  }

  private feishuMeta(id: string): TranscriptMeta | null {
    if (this.claimed().has(id)) return null;
    return transcriptMeta(this.config.claudeConfigDir, this.config.workspace, id);
  }

  exists(id: string): boolean {
    return Boolean(this.entryOf(id) || this.feishuMeta(id));
  }

  /** 新建网页会话；content 是要绑的视频（调用方先校验存在）。 */
  create(opts: { content?: string | null } = {}): { id: string } {
    const id = randomUUID();
    const now = isoTime();
    const entry: IndexEntry = {
      id,
      source: 'web',
      title: '新会话',
      createdAt: now,
      updatedAt: now,
      claudeSessionId: id,
      aliases: [id],
      cursor: 0,
      content: opts.content ?? null,
    };
    writeFileSync(this.logFile(id), '');
    this.index.push(entry);
    this.store(entry);
    return { id };
  }

  events(id: string, after = 0): RunnerEvent[] {
    const entry = this.entryOf(id);
    if (entry) {
      const live = this.liveOf(id);
      this.sync(live);
      return readJsonl<RunnerEvent>(this.logFile(id)).filter((e) => e.seq > after);
    }
    const meta = this.feishuMeta(id);
    if (!meta) throw new HttpError(404, '没有这个会话');
    return convertEntries(readEntries(meta.file).entries, { workspace: this.config.workspace }).filter((e) => e.seq > after);
  }

  /** 订阅实时事件；给了 after 先补发之后的历史。闲着的时候定时看会话文件，终端那边的新动静也推过来。 */
  subscribe(id: string, after: number | null, fn: (e: RunnerEvent) => void): () => void {
    if (!this.exists(id)) throw new HttpError(404, '没有这个会话');
    const live = this.liveOf(id);
    const all = this.events(id, 0);
    const sub: Subscriber = { fn, seq: after ?? all.at(-1)?.seq ?? 0 };
    for (const e of all) deliver(sub, e);
    live.subscribers.add(sub);
    if (!live.poller) live.poller = setInterval(() => this.poll(live), this.pollMs);
    return () => {
      live.subscribers.delete(sub);
      if (!live.subscribers.size && live.poller) {
        clearInterval(live.poller);
        live.poller = null;
      }
    };
  }

  private poll(live: Live): void {
    try {
      if (live.run) return;
      if (live.entry) return this.sync(live);
      // 没接管的终端会话：会话文件变了就重新转换，把各订阅者还没收到的推过去
      const meta = this.feishuMeta(live.id);
      if (!meta) return;
      const size = statSync(meta.file).size;
      if (size === live.polledSize) return;
      live.polledSize = size;
      const events = convertEntries(readEntries(meta.file).entries, { workspace: this.config.workspace });
      for (const e of events) for (const sub of live.subscribers) deliver(sub, e);
    } catch {
      // 轮询出错不影响服务
    }
  }

  // ---------- 发消息、停止 ----------

  /** 接管终端会话：把现转的历史落进日志、建索引。 */
  private adopt(meta: TranscriptMeta): IndexEntry {
    const { entries, end } = readEntries(meta.file);
    const events = convertEntries(entries, { workspace: this.config.workspace });
    writeFileSync(this.logFile(meta.id), events.map((e) => JSON.stringify(e) + '\n').join(''));
    const entry: IndexEntry = {
      id: meta.id,
      source: 'feishu',
      title: meta.title,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      claudeSessionId: meta.id,
      aliases: [meta.id],
      cursor: end,
    };
    this.index.push(entry);
    this.store(entry);
    const live = this.live.get(meta.id);
    if (live) {
      live.entry = entry;
      live.lastSeq = events.at(-1)?.seq ?? 0;
    }
    return entry;
  }

  /** 开始一轮。检查（会话在不在、在不在跑）都在同一个同步段里做完，避免并发重复开跑。 */
  send(id: string, input: SendInput): { userSeq: number } {
    let entry = this.entryOf(id);
    let meta: TranscriptMeta | null = null;
    if (!entry) {
      meta = this.feishuMeta(id);
      if (!meta) throw new HttpError(404, '没有这个会话');
    }
    const existing = this.live.get(id);
    if (existing?.run) throw new HttpError(409, '这个会话正在运行，等这一轮结束或先停止');
    if (entry?.source === 'feishu' || meta) {
      const m = meta ?? transcriptMeta(this.config.claudeConfigDir, this.config.workspace, entry!.claudeSessionId);
      if (this.feishuBusy(m)) throw new HttpError(409, '这个会话在别处（比如终端里）正在跑，稍后再发');
    }
    if (!entry) entry = this.adopt(meta!);
    const live = this.liveOf(id);
    live.entry = entry;
    this.sync(live);

    const norm = new Normalizer((body, ts) => this.append(live, body, ts), this.config.workspace);
    const run: Run = { query: null, abort: new AbortController(), norm, stopped: false };
    live.run = run;
    // 在说哪条视频：第一次带 contentId 时把会话绑上（之后不改绑）；标记后加一行 [当前视频 CNT-XXXX]
    // （这条消息带的优先，没带就用会话绑的）
    if (input.contentId && !entry.content) entry.content = input.contentId;
    const current = input.contentId ?? entry.content ?? null;
    // 输入标记里的模式按这条视频的 content.mode 算（[快速模式]／[专家模式]）
    const mode = this.modeOf(current);
    const notes: string[] = current ? [contentNote(current)] : [];
    // 点了动作按钮：[当前视频] 之后、[决策已记录] 之前一行“动作：<名字>（<类型>）”
    if (input.intent) notes.push(intentNote(input.intent));
    // 点了决策卡：检查都过了、真要开跑了才替 agent 记录，记上了在标记后加一行告诉它
    let unrecorded: string | null = null;
    if (input.decision) {
      const words = input.text.trim();
      try {
        unrecorded = this.recordDecision ? this.recordDecision(input.decision, words, id) : '没有接上客户库';
      } catch (err) {
        unrecorded = errorText(err);
      }
      if (!unrecorded) notes.push(decisionNote(input.decision.id));
    }
    const user = this.append(live, {
      kind: 'user',
      text: input.text,
      mode,
      source: 'web',
      attachments: input.attachments,
      refs: input.refs ?? [],
      ...(input.intent ? { intent: input.intent } : {}),
      ...(current ? { content: current } : {}),
    });
    if (unrecorded) this.append(live, { kind: 'system', text: `这次点选没有记录到 ${input.decision!.id}：${unrecorded}` });
    // 新会话的标题：第一句话（去掉路径和链接）；只发了动作标签时用动作名，只传了文件时写“上传了 N 个文件”
    const title = sessionTitle({ text: input.text, intent: input.intent, attachments: input.attachments });
    if (entry.source === 'web' && entry.title === '新会话' && title) entry.title = title;
    entry.activeTurn = true;
    this.store(entry);
    const prompt = buildPrompt(input.text, mode, input.attachments, notes, input.refs ?? []);
    const turn: TurnInfo = { sessionId: id, refs: input.refs ?? [], content: current };
    // 正在后台压缩上下文：等它压完再开跑（压缩自己兜住了错误，不会 reject）
    const compaction = live.compaction;
    if (compaction) void compaction.done.then(() => this.runTurn(live, entry, run, prompt, turn));
    else void this.runTurn(live, entry, run, prompt, turn);
    return { userSeq: user.seq };
  }

  /**
   * 这一轮（或这次压缩）的 SDK 选项。模型设置每次现读 config.model：换模型后正在跑的一轮不变，下一轮用新设置。
   * 会话隔离：不加载 user 设置（客户自己的 ~/.claude）；环境变量按白名单拼（childenv.ts）。
   */
  private options(entry: IndexEntry, resume: boolean, abort: AbortController, stderr: (d: string) => void): Options {
    const c = this.config;
    const mode: PermissionMode = c.permissionMode;
    const caps = capabilityOptions(c.model);
    const options: Options = {
      cwd: c.workspace,
      settingSources: ['project', 'local'],
      // snapshot: false：不把第一轮的系统提示固定下来，换模型后“[模型能力]”这段下一轮就跟着变（提示内容不变时缓存照常命中）
      systemPrompt: caps.append
        ? { type: 'preset', preset: 'claude_code', append: caps.append, snapshot: false }
        : { type: 'preset', preset: 'claude_code', snapshot: false },
      permissionMode: mode,
      abortController: abort,
      forwardSubagentText: true,
      env: claudeEnv(c),
      stderr,
    };
    if (caps.model) options.model = caps.model;
    if (caps.disallowedTools) options.disallowedTools = caps.disallowedTools;
    if (caps.hooks) options.hooks = caps.hooks;
    if (mode === 'bypassPermissions') options.allowDangerouslySkipPermissions = true;
    if (resume) options.resume = entry.claudeSessionId;
    else options.sessionId = entry.claudeSessionId;
    if (c.claudeExecutable) options.pathToClaudeCodeExecutable = c.claudeExecutable;
    // 工作区放行清单再显式传一遍：目录没被信任时项目设置的权限可能不生效。
    // skipWebFetchPreflight：WebFetch 前不去 claude.ai 查域名（换了第三方模型、连不上 Anthropic 时这一步会让 WebFetch 失败）
    // 只看工作区自己的规则：不读父目录的 CLAUDE.md、不用 Claude Code 的自动记忆（记录走 vc 和决策页）、
    // 不加载 claude.ai 账号上的连接器（开发版用本机登录时会带出来）
    const permissions = this.workspacePermissions();
    options.settings = {
      ...(permissions ? { permissions } : {}),
      skipWebFetchPreflight: true,
      claudeMdExcludes: outsideRules(c.workspace),
      autoMemoryEnabled: false,
      disableClaudeAiConnectors: true,
    } as Settings;
    return options;
  }

  private workspacePermissions(): Settings['permissions'] | null {
    try {
      const data = JSON.parse(readFileSync(join(this.config.workspace, '.claude', 'settings.json'), 'utf8'));
      return data?.permissions ?? null;
    } catch {
      return null;
    }
  }

  private async runTurn(live: Live, entry: IndexEntry, run: Run, prompt: string, turn?: TurnInfo): Promise<void> {
    const started = Date.now();
    // 轮初绑的视频和它的阶段：轮末阶段变了就压缩上下文
    const startContent = entry.content ?? null;
    const startStage = startContent ? this.stageOf(startContent) : null;
    let context = 0;
    let endOk = false;
    const file = this.transcriptFile(entry);
    // 会话文件里有过对话才续接；否则用 sessionId 新建（第一轮失败、文件只有排队记录时也走这里）
    const resume = Boolean(file && readEntries(file).entries.some((e) => e.obj.type === 'user' || e.obj.type === 'assistant'));
    const baseCostUsd = resume ? lastCostState(file) : 0;
    const stderr: string[] = [];
    let fatal: string | undefined;
    run.norm.begin('正在思考');
    // 钩子：发给数字员工之前（比如出改前的画面）；出错只记日志
    let hookState: unknown;
    if (this.hooks && turn) {
      try {
        hookState = await this.hooks.before(turn);
      } catch (err) {
        console.error('[runner] 一轮开始前的钩子出错', err);
      }
    }
    try {
      const q = this.query({
        prompt,
        options: this.options(entry, resume, run.abort, (d) => {
          stderr.push(d);
          if (stderr.length > 50) stderr.shift();
        }),
      });
      run.query = q;
      if (run.stopped) this.forceClose(run);
      for await (const msg of q) {
        const sid = (msg as { session_id?: string }).session_id;
        if (sid && sid !== entry.claudeSessionId && msg.type === 'system' && msg.subtype === 'init') {
          entry.claudeSessionId = sid;
          if (!entry.aliases.includes(sid)) entry.aliases.push(sid);
        }
        if (msg.type === 'assistant' && !msg.parent_tool_use_id) {
          const u = msg.message?.usage as { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
          if (u) context = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        }
        run.norm.push(msg);
      }
    } catch (err) {
      if (!run.stopped) {
        const tail = stderr.join('').trim().split('\n').slice(-5).join('\n');
        fatal = [errorText(err), tail].filter(Boolean).join('\n');
      }
    }
    try {
      const end = run.norm.finish({ stopped: run.stopped, fatal, baseCostUsd, wallMs: Date.now() - started });
      if (end.kind === 'turn_end') {
        endOk = end.ok && !run.stopped;
        if (!this.db.closed) recordTurn(this.db, { ts: end.ts, sessionId: entry.id, source: 'web', costUsd: end.costUsd, durationMs: end.durationMs });
      }
    } catch (err) {
      console.error('[runner] 一轮收尾出错', err);
    } finally {
      live.run = null;
      entry.activeTurn = false;
      entry.cursor = this.transcriptEnd(entry);
      // 新视频页开始的会话：这一轮数字员工建了或动了视频，就把会话归到它下面；动过的都记进 videos
      if (!this.db.closed) {
        try {
          const events = readJsonl<RunnerEvent>(this.logFile(entry.id));
          if (entry.source === 'web' && !entry.content) entry.content = this.bindTarget(events);
          entry.videos = this.videosOf(entry, events);
        } catch (err) {
          console.error('[runner] 没读到会话日志，这一轮不判断归属', err);
        }
      }
      try {
        this.store(entry);
      } catch (err) {
        console.error('[runner] 会话索引没写进库', err);
      }
    }
    if (this.hooks && turn && !this.db.closed) this.afterHook(live, { ...turn, content: turn.content ?? entry.content ?? null }, hookState);
    if (!endOk || this.db.closed) return;
    const reason = this.compactReason(startContent, startStage, entry, context);
    if (reason) this.startCompaction(live, entry, reason);
  }

  /** 一轮结束后的钩子在后台跑（改后的画面、存版本），追加的事件排在 turn_end 后面。 */
  private afterHook(live: Live, turn: TurnInfo, state: unknown): void {
    const hooks = this.hooks!;
    const job = (async () => {
      try {
        await hooks.after(turn, state, (body) => {
          if (!this.db.closed) this.append(live, body);
        });
      } catch (err) {
        console.error('[runner] 一轮结束后的钩子出错', err);
      }
    })();
    this.pendingHooks.add(job);
    void job.finally(() => this.pendingHooks.delete(job));
  }

  // ---------- 压缩上下文（docs/mvp.md“会话压缩”） ----------

  /** 这一轮之后要不要压缩：同一条视频换了阶段，或最后一次调用的上下文到了 VC_COMPACT_TOKENS。不压返回 null。 */
  private compactReason(startContent: string | null, startStage: string | null, entry: IndexEntry, context: number): string | null {
    if (startContent && startStage && entry.content === startContent) {
      const now = this.stageOf(startContent);
      if (now && now !== startStage) return `${startContent} 从${startStage}到${now}`;
    }
    const limit = compactThreshold(this.config.compactTokens, this.config.model);
    if (limit > 0 && context >= limit) return `上下文 ${context} token`;
    return null;
  }

  private startCompaction(live: Live, entry: IndexEntry, reason: string): void {
    const job: Compaction = { query: null, abort: new AbortController(), done: Promise.resolve() };
    job.done = this.compact(entry, job, reason).finally(() => {
      if (live.compaction === job) live.compaction = null;
    });
    live.compaction = job;
  }

  /** 后台发 /compact：不出事件；花费记进用量（kind=compact）；压完把游标挪到会话文件末尾，压缩那几条不转成事件。 */
  private async compact(entry: IndexEntry, job: Compaction, reason: string): Promise<void> {
    const started = Date.now();
    const base = lastCostState(this.transcriptFile(entry));
    const stderr: string[] = [];
    let total: number | null = null;
    let compacted = false;
    try {
      const q = this.query({
        prompt: `/compact ${COMPACT_INSTRUCTIONS}`,
        options: this.options(entry, true, job.abort, (d) => {
          stderr.push(d);
          if (stderr.length > 20) stderr.shift();
        }),
      });
      job.query = q;
      for await (const msg of q) {
        const m = msg as { type?: string; subtype?: string; total_cost_usd?: unknown };
        if (m.type === 'system' && m.subtype === 'compact_boundary') compacted = true;
        else if (m.type === 'result') {
          const t = Number(m.total_cost_usd);
          if (Number.isFinite(t)) total = t;
        }
      }
      if (!compacted) console.error(`[runner] 会话 ${entry.id} 没压缩成（${reason}）`);
    } catch (err) {
      if (!job.abort.signal.aborted) {
        const tail = stderr.join('').trim().split('\n').slice(-5).join('\n');
        console.error(`[runner] 会话 ${entry.id} 压缩上下文出错（${reason}）`, errorText(err), tail);
      }
    } finally {
      job.query = null;
      if (!this.db.closed) {
        try {
          entry.cursor = this.transcriptEnd(entry);
          this.store(entry);
          if (total !== null) {
            recordCompact(this.db, { ts: isoTime(), sessionId: entry.id, source: entry.source, costUsd: round6(Math.max(0, total - base)), durationMs: Date.now() - started });
          }
        } catch (err) {
          console.error('[runner] 压缩收尾出错', err);
        }
      }
    }
  }

  private forceClose(run: Run): void {
    try {
      run.query?.close?.();
    } catch {
      // 已经结束
    }
    run.abort.abort();
  }

  /** 停止当前一轮：先礼貌中断，几秒内没停下就强制结束进程。 */
  stop(id: string): boolean {
    const run = this.live.get(id)?.run;
    if (!run) return false;
    if (run.stopped) return true;
    run.stopped = true;
    run.norm.stopping = true;
    const q = run.query;
    const timer = setTimeout(() => {
      if (this.live.get(id)?.run === run) this.forceClose(run);
    }, 5000);
    timer.unref();
    if (!q?.interrupt) {
      this.forceClose(run);
      return true;
    }
    q.interrupt().catch(() => this.forceClose(run));
    return true;
  }

  /** 关服务时停掉所有轮询和正在跑的轮次。 */
  close(): void {
    for (const live of this.live.values()) {
      if (live.poller) clearInterval(live.poller);
      live.poller = null;
      if (live.run) {
        live.run.stopped = true;
        this.forceClose(live.run);
      }
      const job = live.compaction;
      if (job) {
        job.abort.abort();
        try {
          job.query?.close?.();
        } catch {
          // 已经结束
        }
      }
    }
  }

  /** 等所有正在跑的轮次、后台压缩和轮末钩子结束（测试用）。 */
  async idle(timeoutMs = 10_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while ([...this.live.values()].some((l) => l.run || l.compaction) || this.pendingHooks.size) {
      if (Date.now() > until) throw new Error('等待会话结束超时');
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}
