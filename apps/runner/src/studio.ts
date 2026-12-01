// 专家模式的视频工作台（docs/mvp.md“视频工作台”）：runner 用 PATH 上的 vc-studio open <CNT> --port <空闲端口> 起 Remotion Studio，
// 网页把它嵌进来；Studio 页面里的桥接（底座 studio/bridge.ts）用 runner 给的一次性令牌回连 /api/studio-bridge/*：
// 报选中的元件（selection）、取 seek 之类的命令（commands）、回报命令的结果（result）。同时最多开 2 个，多了先关最早起的；runner 退出时全关。
// 另有带 frame 引用的一轮前后出改前改后帧（compare 事件）、专家模式的视频每轮结束后存一版（vc-studio snapshot），见 studioTurnHooks；
// 客户在视频面板里切到专家模式时，有 edit/props.json 就在后台展开专家工程（vc-studio new <CNT> --from props），见 Studios.prepare。
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { getContent, hasStudioProject, studioDir } from './db/archive.ts';
import { VcError, type Db } from './db/db.ts';
import { abs } from './db/paths.ts';
import type { EventBody, Ref } from './events.ts';
import { kitBin, kitJson } from './kit.ts';
import { tail } from './proc.ts';
import type { TurnHooks } from './sessions.ts';
import { HttpError, errorText, stamp } from './util.ts';

export const MAX_STUDIOS = 2;
const START_TIMEOUT_MS = 180_000;
const STOP_GRACE_MS = 5000;
const MAX_COMMANDS = 20;
const MAX_WAIT_MS = 25_000;
const KEEP_SELECTION_IMAGES = 20;
/** 切到专家模式后在后台展开专家工程，最多等这么久；runner 关的时候最多等它这么久。 */
const PREPARE_TIMEOUT_MS = 600_000;
const PREPARE_CLOSE_WAIT_MS = 5000;

export type Selection = {
  seq: number;
  frame: number;
  composition: string | null;
  /** 元件，如 <CardTitle>。 */
  element: string | null;
  /** 给人看的名字，如“<CardTitle> 字卡标题”。 */
  label: string | null;
  /** 在代码里的位置，如 src/scenes/Hook.tsx:42。 */
  source: string | null;
  /** 同帧截图（工作区相对路径，在 studio/.selection/ 下）。 */
  image?: string;
  /** 桥接另外报的（有才带）：Studio 里序列的名字和编号、这段从第几帧开始、多长、画面上的选中框。 */
  name?: string;
  sequenceId?: string;
  from?: number;
  durationInFrames?: number;
  box?: { x: number; y: number; width: number; height: number };
  at: string;
};

export type StudioCommand = { id: number; type: 'seek'; frame: number; composition?: string };

export type StudioStatus = { running: boolean; starting?: boolean; url?: string; port?: number; selection?: Selection };

/**
 * 这条视频的专家工程（POST /api/contents/:cnt/mode 的返回、GET /api/contents 每项的 studio）：
 * ready 已经有工程；preparing 正在后台展开（vc-studio new --from props）；none 没有工程也没在展开。
 */
export type StudioState = 'ready' | 'preparing' | 'none';

type Entry = {
  cnt: string;
  token: string;
  port: number;
  url: string | null;
  child: ChildProcess | null;
  openedAt: number;
  ready: Promise<{ url: string; port: number }>;
  closed: boolean;
  selection: Selection | null;
  selSeq: number;
  commands: StudioCommand[];
  cmdSeq: number;
  waiters: Set<() => void>;
  results: unknown[];
  stderr: string;
};

/** 找一个空闲端口（绑 127.0.0.1:0 再放掉）。 */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('拿不到空闲端口'))));
    });
  });
}

/** 视频编号格式对、库里有这条视频；否则 404。 */
export function mustVideo(db: Db, raw: string): string {
  const id = raw.trim();
  if (!/^CNT-\d{4,}$/.test(id) || !getContent(db, id)) throw new HttpError(404, `没有 ${raw} 这条视频`);
  return id;
}

/** 这条视频有没有专家工程（data/media/<CNT>/studio/project.json）。 */
export const hasProject = hasStudioProject;

// runner 进程退出时（包括没走 close 的退出）把还开着的 Studio 都杀掉
const ALL = new Set<Studios>();
let exitHooked = false;
function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => {
    for (const s of ALL) s.killAllSync();
  });
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // 已经没了
    }
  }
}

export type StudiosOptions = {
  workspace: string;
  /** 子进程环境变量（按白名单拼好的，见 childenv.ts toolEnv）。 */
  env: () => NodeJS.ProcessEnv;
  /** runner 自己的地址（http://127.0.0.1:<端口>），给 Studio 里的桥接回连。 */
  bridgeUrl: () => string;
  max?: number;
  startTimeoutMs?: number;
};

export class Studios {
  private ws: string;
  private opts: StudiosOptions;
  private entries = new Map<string, Entry>();
  /** 正在后台展开专家工程的视频。 */
  private preparing = new Map<string, Promise<void>>();

  constructor(opts: StudiosOptions) {
    this.ws = opts.workspace;
    this.opts = opts;
    ALL.add(this);
    hookExit();
  }

  private live(cnt: string): Entry | null {
    const e = this.entries.get(cnt);
    return e && !e.closed ? e : null;
  }

  /** 起（或复用）这条视频的 Studio；返回 {url, port}。没有专家工程、没有 vc-studio、起不来都抛 VcError。 */
  async open(cnt: string): Promise<{ url: string; port: number }> {
    const existing = this.live(cnt);
    if (existing) return existing.ready;
    if (!hasProject(this.ws, cnt)) throw new VcError(`${cnt} 还没有专家工程（data/media/${cnt}/studio/）：切到专家模式时有包装参数会自动展开，还没到剪辑的由数字员工到剪辑时建`);
    const env = this.opts.env();
    const bin = kitBin('vc-studio', env);
    // 最多同时开 max 个：多了先关最早起的
    const max = this.opts.max ?? MAX_STUDIOS;
    const running = [...this.entries.values()].filter((e) => !e.closed).sort((a, b) => a.openedAt - b.openedAt);
    while (running.length >= max) {
      const old = running.shift()!;
      console.log(`[runner] 视频工作台最多同时开 ${max} 个，先关掉 ${old.cnt}`);
      void this.close(old.cnt);
    }
    const port = await freePort();
    const entry: Entry = {
      cnt,
      token: randomBytes(24).toString('hex'),
      port,
      url: null,
      child: null,
      openedAt: Date.now(),
      ready: Promise.resolve({ url: '', port }),
      closed: false,
      selection: null,
      selSeq: 0,
      commands: [],
      cmdSeq: 0,
      waiters: new Set(),
      results: [],
      stderr: '',
    };
    this.entries.set(cnt, entry);
    entry.ready = this.spawn(entry, bin, env);
    entry.ready.catch(() => {
      if (this.entries.get(cnt) === entry) this.entries.delete(cnt);
    });
    return entry.ready;
  }

  private spawn(entry: Entry, bin: string, env: NodeJS.ProcessEnv): Promise<{ url: string; port: number }> {
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(bin, ['open', entry.cnt, '--port', String(entry.port)], {
          cwd: this.ws,
          env: {
            ...env,
            VC_WORKSPACE: this.ws,
            REMOTION_VC_BRIDGE_URL: this.opts.bridgeUrl(),
            REMOTION_VC_BRIDGE_TOKEN: entry.token,
            REMOTION_VC_PROJECT: abs(this.ws, studioDir(entry.cnt)),
          },
          // stdin 留着管道：runner 没了管道就断，vc-studio 可以据此自己退出
          stdio: ['pipe', 'pipe', 'pipe'],
          // 自己一个进程组：关的时候连 Studio 起的子进程一起关
          detached: true,
        });
      } catch (err) {
        entry.closed = true;
        reject(new VcError(`视频工作台没起来：${errorText(err)}`));
        return;
      }
      entry.child = child;
      let started = false;
      let buf = '';
      const fail = (why: string) => {
        if (started) return;
        started = true;
        clearTimeout(timer);
        entry.closed = true;
        killGroup(child, 'SIGKILL');
        const err = tail(entry.stderr, 600);
        console.error(`[runner] ${entry.cnt} 的视频工作台没起来：${why}${err ? `\n${err}` : ''}`);
        reject(new VcError(`视频工作台没起来：${why}${err ? `（${err.split('\n').at(-1)}）` : ''}`));
      };
      const timer = setTimeout(() => fail(`${Math.round((this.opts.startTimeoutMs ?? START_TIMEOUT_MS) / 1000)} 秒内没起来`), this.opts.startTimeoutMs ?? START_TIMEOUT_MS);
      child.stdout!.on('data', (chunk: Buffer) => {
        if (started) return; // 之后的输出不要，但要读走，免得管道塞满
        buf += chunk.toString('utf8');
        const i = buf.indexOf('\n');
        if (i < 0) return;
        const line = buf.slice(0, i).trim();
        let info: { url?: unknown; port?: unknown };
        try {
          info = JSON.parse(line);
        } catch {
          return fail(`第一行输出不是 {url, port}：${line.slice(0, 200)}`);
        }
        const port = Number(info.port);
        if (typeof info.url !== 'string' || !/^https?:\/\//.test(info.url) || !Number.isInteger(port) || port <= 0) {
          return fail(`第一行输出不是 {url, port}：${line.slice(0, 200)}`);
        }
        started = true;
        clearTimeout(timer);
        entry.url = info.url;
        entry.port = port;
        console.log(`[runner] ${entry.cnt} 的视频工作台起好了：${info.url}`);
        resolve({ url: info.url, port });
      });
      child.stderr!.on('data', (chunk: Buffer) => {
        entry.stderr = (entry.stderr + chunk.toString('utf8')).slice(-8192);
      });
      child.stdin!.on('error', () => {});
      child.on('error', (err) => fail(errorText(err)));
      child.on('exit', (code, signal) => {
        const wasClosed = entry.closed;
        entry.closed = true;
        this.wake(entry);
        if (this.entries.get(entry.cnt) === entry) this.entries.delete(entry.cnt);
        if (!started) fail(`vc-studio 退出了（${signal ?? `退出码 ${code}`}）`);
        else if (!wasClosed) console.error(`[runner] ${entry.cnt} 的视频工作台自己退出了（${signal ?? `退出码 ${code}`}）：${tail(entry.stderr, 300)}`);
      });
    });
  }

  /** 停掉这条视频的 Studio；没开着返回 false。等进程退出（最多几秒，到时强杀）。 */
  async close(cnt: string): Promise<boolean> {
    const e = this.entries.get(cnt);
    if (!e) return false;
    this.entries.delete(cnt);
    await this.stop(e);
    return true;
  }

  private stop(e: Entry): Promise<void> {
    e.closed = true;
    this.wake(e);
    const child = e.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        killGroup(child, 'SIGKILL');
        resolve();
      }, STOP_GRACE_MS);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        // 进程组里可能还有 Studio 起的子进程
        killGroup(child, 'SIGKILL');
        resolve();
      });
      killGroup(child, 'SIGTERM');
    });
  }

  /** runner 关的时候：全关；正在展开的专家工程最多等几秒。 */
  async closeAll(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(all.map((e) => this.stop(e)));
    if (this.preparing.size) {
      await Promise.race([Promise.all(this.preparing.values()), new Promise((r) => setTimeout(r, PREPARE_CLOSE_WAIT_MS).unref())]);
    }
    ALL.delete(this);
  }

  // ---------- 切到专家模式时展开工程 ----------

  /** 这条视频的专家工程：ready 已有、preparing 正在后台展开、none 没有也没在展开。 */
  projectState(cnt: string): StudioState {
    if (hasProject(this.ws, cnt)) return 'ready';
    return this.preparing.has(cnt) ? 'preparing' : 'none';
  }

  /**
   * 切到专家模式之后调：有 edit/props.json、还没有工程时在后台跑 vc-studio new <CNT> --from props（失败只记日志，数字员工下一轮会自己建）。
   * 返回现在的状态：ready 已有工程、preparing 正在展开（这次起的或之前起的）、none 还没有 props（不展开）。
   */
  prepare(cnt: string): StudioState {
    const state = this.projectState(cnt);
    if (state !== 'none') return state;
    if (!existsSync(abs(this.ws, `data/media/${cnt}/edit/props.json`))) return 'none';
    // vc-studio new 看到 studio/ 目录在就当已经有工程；没有 project.json 就不是工程（以前 vc theme 留下的 theme.json 之类），加 --force 重建
    const force = existsSync(abs(this.ws, studioDir(cnt)));
    const job = (async () => {
      try {
        const args = ['new', cnt, '--from', 'props', ...(force ? ['--force'] : [])];
        await kitJson('vc-studio', args, { workspace: this.ws, env: this.opts.env(), timeoutMs: PREPARE_TIMEOUT_MS });
        console.log(`[runner] ${cnt} 切到专家模式，专家工程展开好了`);
      } catch (err) {
        console.error(`[runner] ${cnt} 切到专家模式后没展开成专家工程（数字员工下一轮会自己建）：${errorText(err)}`);
      } finally {
        this.preparing.delete(cnt);
      }
    })();
    this.preparing.set(cnt, job);
    return 'preparing';
  }

  /** 测试用：等这条视频正在展开的专家工程（没有就马上返回）。 */
  async prepared(cnt: string): Promise<void> {
    await this.preparing.get(cnt);
  }

  /** 进程退出时同步杀掉（来不及等）。 */
  killAllSync(): void {
    for (const e of this.entries.values()) if (e.child) killGroup(e.child, 'SIGKILL');
  }

  status(cnt: string): StudioStatus {
    const e = this.live(cnt);
    if (!e) return { running: false };
    if (!e.url) return { running: false, starting: true };
    return { running: true, url: e.url, port: e.port, ...(e.selection ? { selection: e.selection } : {}) };
  }

  /** 正在跑的（起好了的）视频编号，按起的先后。 */
  running(): string[] {
    return [...this.entries.values()].filter((e) => !e.closed && e.url).sort((a, b) => a.openedAt - b.openedAt).map((e) => e.cnt);
  }

  /** 让 Studio 跳到这一帧（给了合成就先切过去；排进命令队列，桥接来取）；没开着返回 null。还没取走的 seek 只留最新的。 */
  seek(cnt: string, frame: number, composition?: string | null): StudioCommand | null {
    const e = this.live(cnt);
    if (!e) return null;
    e.commands = e.commands.filter((c) => c.type !== 'seek');
    const cmd: StudioCommand = { id: ++e.cmdSeq, type: 'seek', frame, ...(composition ? { composition } : {}) };
    e.commands.push(cmd);
    if (e.commands.length > MAX_COMMANDS) e.commands.splice(0, e.commands.length - MAX_COMMANDS);
    this.wake(e);
    return cmd;
  }

  private wake(e: Entry): void {
    for (const fn of e.waiters) fn();
    e.waiters.clear();
  }

  // ---------- 桥接（X-VC-Bridge 令牌） ----------

  /** 令牌对应的 Studio（常量时间比较）；不对返回 null。 */
  byToken(token: string | undefined): string | null {
    if (!token) return null;
    const given = Buffer.from(token);
    for (const e of this.entries.values()) {
      if (e.closed) continue;
      const want = Buffer.from(e.token);
      if (given.length === want.length && timingSafeEqual(given, want)) return e.cnt;
    }
    return null;
  }

  /** Studio 页面的来源（http://127.0.0.1:<Studio 端口>、localhost 同端口）是不是开着的某个 Studio：桥接的跨域请求只放行这些。 */
  allowsOrigin(origin: string | undefined): boolean {
    if (!origin) return false;
    let u: URL;
    try {
      u = new URL(origin);
    } catch {
      return false;
    }
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) return false;
    return [...this.entries.values()].some((e) => !e.closed && String(e.port) === u.port);
  }

  /**
   * 桥接报来选中的元件：请求体是 {project?, selection: {frame, composition, element, label, source, name?, sequenceId?, from?, durationInFrames?, box?, image?}}
   * （selection 为 null 是取消选中）；也认字段直接放在顶层的写法。image 是 data:image/png|jpeg;base64,… 时存成 studio/.selection/<时间>-<序号>.<扩展名>。
   */
  select(cnt: string, body: Record<string, unknown>): Selection | null {
    const e = this.live(cnt);
    if (!e) throw new HttpError(409, '视频工作台已经关了');
    const raw = Object.hasOwn(body, 'selection') ? body.selection : body;
    if (raw === null) {
      e.selection = null;
      return null;
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'selection 要是对象或 null');
    const o = raw as Record<string, unknown>;
    const frame = o.frame;
    if (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0) throw new HttpError(400, 'frame 要是非负整数');
    const text = (name: string, max: number): string | null => {
      const v = o[name];
      if (v === undefined || v === null || v === '') return null;
      if (typeof v !== 'string') throw new HttpError(400, `${name} 要是字符串`);
      const s = v.replace(/\s+/g, ' ').trim();
      return s ? [...s].slice(0, max).join('') : null;
    };
    const count = (name: string): number | undefined => {
      const v = o[name];
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
    };
    const seq = ++e.selSeq;
    const sel: Selection = {
      seq,
      frame,
      composition: text('composition', 100),
      element: text('element', 100),
      label: text('label', 200),
      source: text('source', 300),
      at: new Date().toISOString(),
    };
    const name = text('name', 100);
    if (name) sel.name = name;
    const sequenceId = text('sequenceId', 100);
    if (sequenceId) sel.sequenceId = sequenceId;
    const from = count('from');
    if (from !== undefined) sel.from = from;
    const duration = count('durationInFrames');
    if (duration !== undefined) sel.durationInFrames = duration;
    const box = o.box as Record<string, unknown> | null | undefined;
    if (box && typeof box === 'object' && (['x', 'y', 'width', 'height'] as const).every((k) => typeof box[k] === 'number' && Number.isFinite(box[k]))) {
      sel.box = { x: box.x as number, y: box.y as number, width: box.width as number, height: box.height as number };
    }
    const image = this.saveImage(cnt, seq, o.image);
    if (image) sel.image = image;
    e.selection = sel;
    return sel;
  }

  private saveImage(cnt: string, seq: number, raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw) return null;
    const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/.exec(raw);
    if (!m) {
      // 已经是工作区里的图（data/media/<CNT>/ 下）就原样用
      if (raw.startsWith(`data/media/${cnt}/`) && !raw.split('/').includes('..') && existsSync(abs(this.ws, raw))) return raw;
      return null;
    }
    const dirRel = `${studioDir(cnt)}/.selection`;
    const dir = abs(this.ws, dirRel);
    try {
      mkdirSync(dir, { recursive: true });
      const name = `${stamp()}-${seq}.${m[1] === 'jpeg' ? 'jpg' : 'png'}`;
      writeFileSync(`${dir}/${name}`, Buffer.from(m[2], 'base64'));
      // 只留最近的几张
      const files = readdirSync(dir)
        .map((f) => ({ f, t: statSync(`${dir}/${f}`).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      for (const { f } of files.slice(KEEP_SELECTION_IMAGES)) rmSync(`${dir}/${f}`, { force: true });
      return `${dirRel}/${name}`;
    } catch (err) {
      console.error(`[runner] 存选中画面的截图失败：${errorText(err)}`);
      return null;
    }
  }

  /** 桥接取命令：有就全拿走；没有且给了 waitMs 就等（最多 25 秒）新命令或关闭。 */
  async commands(cnt: string, waitMs = 0): Promise<StudioCommand[]> {
    const e = this.live(cnt);
    if (!e) return [];
    if (!e.commands.length && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          e.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, Math.min(waitMs, MAX_WAIT_MS));
        e.waiters.add(done);
      });
    }
    return e.commands.splice(0);
  }

  /** 桥接回报命令的结果（只留最近几条，失败记日志）。 */
  result(cnt: string, body: Record<string, unknown>): void {
    const e = this.live(cnt);
    if (!e) return;
    e.results.push(body);
    if (e.results.length > MAX_COMMANDS) e.results.shift();
    if (body.ok === false) console.error(`[runner] ${cnt} 的视频工作台没做成命令 ${JSON.stringify(body).slice(0, 300)}`);
  }

  /** 测试和排查用：最近的结果。 */
  results(cnt: string): unknown[] {
    return [...(this.live(cnt)?.results ?? [])];
  }
}

// ---------- 带 frame 引用的一轮、专家模式每轮存一版 ----------

/** 改前的帧要在开跑前出好，等得短一些；改后的在后台出。 */
const BEFORE_TIMEOUT_MS = 120_000;
const STILL_TIMEOUT_MS = 180_000;
const SNAPSHOT_TIMEOUT_MS = 120_000;
const MAX_COMPARE = 3;

type Shot = { content: string; frame: number; composition?: string; before: string };

/** 两张图逐字节一样（同一帧、工程没变时渲染结果是确定的）。 */
function sameFile(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

const compareFile = (cnt: string, frame: number, tag: string, which: 'before' | 'after') => `${studioDir(cnt)}/.compare/${tag}-f${frame}-${which}.png`;

/** vc-studio still <CNT> --frame <帧> --out <png> [--composition <合成>]。 */
export async function studioStill(
  ws: string,
  env: NodeJS.ProcessEnv,
  shot: { content: string; frame: number; composition?: string },
  rel: string,
  timeoutMs = STILL_TIMEOUT_MS,
): Promise<string> {
  const cnt = shot.content;
  mkdirSync(abs(ws, `${studioDir(cnt)}/.compare`), { recursive: true });
  const args = ['still', cnt, '--frame', String(shot.frame), '--out', abs(ws, rel), ...(shot.composition ? ['--composition', shot.composition] : [])];
  await kitJson('vc-studio', args, { workspace: ws, env, timeoutMs });
  if (!existsSync(abs(ws, rel))) throw new VcError(`vc-studio still 说成功了，但没有生成 ${rel}`);
  return rel;
}

/**
 * 给 Sessions 的钩子：
 * - 带 frame 引用的一轮（同一条视频同一帧只算一次，最多 3 个）：发给数字员工之前出改前的帧，这一轮结束后出改后的帧，
 *   发 compare 事件 {content, frame, before, after}（studio/.compare/ 下的工作区相对路径），再让开着的 Studio 跳回这一帧；
 *   这一轮没改到那一帧（改前改后一样，比如数字员工先问清楚再改）就不发，改前的帧留给同一会话的下一轮：
 *   下一轮没有自己的 frame 引用时接着用它（客户回答“是标题条”时一般不会再点一次画面）；
 * - 专家模式的视频（这一轮在说的视频、frame 引用的视频）每轮结束后 vc-studio snapshot 存一版。
 * 都只记日志，不影响对话。
 */
export function studioTurnHooks(opts: { db: Db; workspace: string; env: () => NodeJS.ProcessEnv; studios: Studios }): TurnHooks {
  const { db, workspace: ws, studios } = opts;
  const expert = (cnt: string) => {
    if (db.closed) return false;
    const c = getContent(db, cnt);
    return Boolean(c && c.mode === 'expert' && hasProject(ws, cnt));
  };
  const frames = (refs: Ref[]) => {
    const seen = new Set<string>();
    const out: { content: string; frame: number; composition?: string }[] = [];
    for (const r of refs) {
      if (r.type !== 'frame' || seen.has(`${r.id}@${r.composition ?? ''}@${r.frame}`)) continue;
      seen.add(`${r.id}@${r.composition ?? ''}@${r.frame}`);
      out.push({ content: r.id, frame: r.frame, ...(r.composition ? { composition: r.composition } : {}) });
    }
    return out.slice(0, MAX_COMPARE);
  };
  /** 会话 → 上一轮没改到、留着的改前帧。 */
  const carried = new Map<string, Shot[]>();
  return {
    async before(turn) {
      const shots: Shot[] = [];
      const tag = `${stamp()}-${randomBytes(2).toString('hex')}`;
      const own = frames(turn.refs);
      const left = carried.get(turn.sessionId) ?? [];
      carried.delete(turn.sessionId);
      if (!own.length) {
        // 接着用上一轮留下的改前帧（文件还在才算）
        for (const s of left) if (existsSync(abs(ws, s.before))) shots.push(s);
      } else {
        for (const s of left) rmSync(abs(ws, s.before), { force: true });
      }
      for (const f of own) {
        if (!hasProject(ws, f.content)) continue;
        try {
          shots.push({ ...f, before: await studioStill(ws, opts.env(), f, compareFile(f.content, f.frame, tag, 'before'), BEFORE_TIMEOUT_MS) });
        } catch (err) {
          console.error(`[runner] ${f.content} 第 ${f.frame} 帧改前的画面没出成：${errorText(err)}`);
        }
      }
      return { tag, shots };
    },
    async after(turn, state, emit) {
      const { tag, shots } = (state as { tag: string; shots: Shot[] } | undefined) ?? { tag: stamp(), shots: [] };
      for (const s of shots) {
        try {
          const after = await studioStill(ws, opts.env(), s, compareFile(s.content, s.frame, tag, 'after'));
          if (sameFile(abs(ws, s.before), abs(ws, after))) {
            // 这一轮没改到这一帧（比如数字员工先问清楚再改）：不发两张一样的对比图，改前的帧留给下一轮
            rmSync(abs(ws, after), { force: true });
            carried.set(turn.sessionId, [...(carried.get(turn.sessionId) ?? []), s]);
          } else {
            emit({ kind: 'compare', content: s.content, frame: s.frame, before: s.before, after } satisfies EventBody);
          }
        } catch (err) {
          console.error(`[runner] ${s.content} 第 ${s.frame} 帧改后的画面没出成：${errorText(err)}`);
        }
        studios.seek(s.content, s.frame, s.composition);
      }
      const videos = new Set([...(turn.content ? [turn.content] : []), ...shots.map((f) => f.content)]);
      for (const cnt of videos) {
        if (!expert(cnt)) continue;
        try {
          await kitJson('vc-studio', ['snapshot', cnt], { workspace: ws, env: opts.env(), timeoutMs: SNAPSHOT_TIMEOUT_MS });
        } catch (err) {
          console.error(`[runner] ${cnt} 这一轮的改动没存成一版：${errorText(err)}`);
        }
      }
    },
  };
}

/** GET /api/studio/:cnt/versions：vc-studio versions；还没有工程返回空列表。 */
export async function studioVersions(ws: string, env: NodeJS.ProcessEnv, cnt: string): Promise<unknown[]> {
  if (!hasProject(ws, cnt)) return [];
  const list = await kitJson<unknown>('vc-studio', ['versions', cnt], { workspace: ws, env, timeoutMs: 60_000 });
  if (!Array.isArray(list)) throw new VcError('vc-studio versions 的输出不是列表');
  return list;
}
