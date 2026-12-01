// 素材（= 知识库条目）的登记和后台队列。登记在客户库的 material 表；队列也在库里（status = queued），
// 网页上传、扫描 uploads/、vc knowledge add（另一个进程）登记的都排进去，runner 一次处理一条：
// 上传的文件走 knowledge/upload.ts，平台视频链接和网页文章走 knowledge/pipeline.ts。
//
// 一次只有一条在干活。要转写、而转写模型还没准备好（有模型闸门时）的那条让出来等：步骤记“等转写模型下载完”、
// 状态还是 processing，别的条目照常处理；模型下好后它排回来接着做（不重做前面的步骤）。
//
// 上传的文件存到 data/media/<内容编号或 _inbox>/uploads/<时间>-<文件名>，产物放旁边的 <文件名>.work/。
// 素材登记：定时扫 data/media/*/uploads/，没登记的文件（agent 或用户复制进来的）在大小和修改时间
// 连续两次扫描都不变后登记，照常排进处理队列。
import type { ToolCommands } from './toolcmd.ts';
import { createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Db } from './db/db.ts';
import { claimNextMaterial, getMaterial, hasQueued, insertMaterial, loadMaterials, materialPaths, requeueProcessing, saveMaterial, type MaterialFilter } from './db/records.ts';
import type { KnowledgeDeps } from './knowledge/common.ts';
import { expireVideos, indexText, processArticle, processLink, type JobContext } from './knowledge/pipeline.ts';
import { processUpload } from './knowledge/upload.ts';
import { extractable } from './knowledge/extract.ts';
import { isTextFile } from './knowledge/view.ts';
import { INBOX, kindOf, newMaterial, safeName, SCOPE, type Material, type MaterialVia, type StepStatus } from './material.ts';
import { MODEL_WAIT } from './teardown.ts';
import { errorText, HttpError, isoTime, stamp } from './util.ts';

export const MAX_BYTES = 8 * 1024 ** 3;

/** 扫描时跳过的：正在上传的 .part、下载工具的临时文件、隐藏文件。 */
const PARTIAL = /\.(part|tmp|crdownload|download)$/i;

/** 可选的转写模型闸门：还没准备好时要转写的条目等它（现在没有谁传，留着给以后自动下载模型用）。 */
export type ModelGate = {
  /** 正在下或在等重试。 */
  pending(): boolean;
  /** 下好了 true；runner 停了 false。 */
  whenReady(): Promise<boolean>;
};

/** 干活的名额（只有一个）：按先来后到交给下一个等着的。 */
class Turn {
  private busy = false;
  private waiters: (() => void)[] = [];

  acquire(): Promise<void> {
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.busy = false;
  }
}

export class Materials {
  private ws: string;
  private db: Db;
  private tools: ToolCommands;
  private env: NodeJS.ProcessEnv;
  private deps: KnowledgeDeps;
  private model: ModelGate | null;
  private turn = new Turn();
  private working = false;
  private started = false;
  private closed = false;
  private maxBytes: number;
  /** 扫描看到、还没登记的文件：上次看到的大小和修改时间。 */
  private pending = new Map<string, { size: number; mtimeMs: number }>();

  constructor(workspace: string, opts: { db: Db; tools: ToolCommands; env: NodeJS.ProcessEnv; maxBytes?: number; deps?: KnowledgeDeps; model?: ModelGate | null }) {
    this.ws = workspace;
    this.db = opts.db;
    this.maxBytes = opts.maxBytes ?? MAX_BYTES;
    this.tools = opts.tools;
    this.env = opts.env;
    this.deps = opts.deps ?? {};
    this.model = opts.model ?? null;
  }

  /** 开始处理：上次处理到一半的放回队列，接着处理。 */
  start(): this {
    requeueProcessing(this.db);
    this.started = true;
    this.kick();
    return this;
  }

  list(filter?: MaterialFilter): Material[] {
    return loadMaterials(this.db, filter);
  }

  get(id: string): Material | null {
    return getMaterial(this.db, id);
  }

  private save(item: Material): void {
    if (this.closed || this.db.closed) return;
    saveMaterial(this.db, item);
  }

  /** 关服务：之后不再写库，处理到一半的下次启动接着处理。 */
  close(): void {
    this.closed = true;
  }

  /** 有排队的就开始处理（别的进程用 vc knowledge add 加的，靠定时器调这里接上）。 */
  kick(): void {
    if (this.started && !this.closed) void this.pump();
  }

  /** 定时任务：接上别的进程排的队、删掉保留期到了的重新导入的视频。 */
  tick(now = Date.now()): void {
    if (this.closed || this.db.closed) return;
    const n = expireVideos(this.db, this.ws, now);
    if (n) console.log(`[runner] 知识库：${n} 条重新导入的视频保留期到了，已删`);
    this.kick();
  }

  /** 新登记一条（编号在库里分配）并排进队列；返回登记时的样子。 */
  private register(now: number, fields: Omit<Parameters<typeof newMaterial>[0], 'id'>): Material {
    const item = insertMaterial(this.db, now, (id) => newMaterial({ ...fields, id }));
    // 文本文件只保存不排队：登记时就算字数、进搜索
    if (item.status === 'stored' && item.texts.length) {
      indexText(this.db, this.ws, item);
      this.save(item);
    }
    if (item.status === 'queued') this.kick();
    return item;
  }

  /** 上传的文件登记时的样子：PDF、docx、pptx 排队抽文字，其他文档只保存（文本文件本身就是它的文字），音视频图片排队处理。 */
  private uploadFields(name: string, scope: string, rel: string, size: number, created: number, via: MaterialVia) {
    const kind = kindOf(name);
    const stored = (kind === 'doc' || kind === 'other') && !extractable(name);
    return {
      name,
      title: name,
      kind,
      scope,
      path: rel,
      size,
      created: isoTime(created),
      status: stored ? ('stored' as const) : ('queued' as const),
      origin: 'upload' as const,
      via,
      texts: stored && isTextFile(name) ? [rel] : [],
    };
  }

  /**
   * 扫 data/media/<目录>/uploads/：没登记的普通文件，大小和修改时间跟上次扫描一样（写完了）才登记。返回新登记的。
   * 全是同步调用，不会和上传接口的“改名 + 登记”交错。
   */
  scan(): Material[] {
    if (this.closed) return [];
    const media = join(this.ws, 'data', 'media');
    const known = materialPaths(this.db);
    const seen = new Set<string>();
    const added: Material[] = [];
    let scopes: string[] = [];
    try {
      scopes = readdirSync(media, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name);
    } catch {
      return [];
    }
    for (const scope of scopes) {
      const dir = join(media, scope, 'uploads');
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (name.startsWith('.') || PARTIAL.test(name)) continue;
        const rel = `data/media/${scope}/uploads/${name}`;
        if (known.has(rel)) continue;
        let st;
        try {
          st = lstatSync(join(dir, name));
        } catch {
          continue;
        }
        if (!st.isFile() || st.size === 0) continue;
        seen.add(rel);
        const prev = this.pending.get(rel);
        if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs) {
          this.pending.set(rel, { size: st.size, mtimeMs: st.mtimeMs });
          continue;
        }
        this.pending.delete(rel);
        const display = name.replace(/^\d{8}-\d{6}-/, '') || name;
        added.push(this.register(Date.now(), this.uploadFields(display, scope, rel, st.size, st.mtimeMs, 'scan')));
      }
    }
    for (const rel of this.pending.keys()) if (!seen.has(rel)) this.pending.delete(rel);
    return added;
  }

  /** 把请求体流式写进工作区并登记，排进处理队列。declared 是请求头里的长度（可能没有）。 */
  async upload(rawName: string, rawScope: string | null, body: Readable, declared: number | null): Promise<Material> {
    const scope = rawScope ? rawScope.trim() : INBOX;
    if (scope !== INBOX && !SCOPE.test(scope)) throw new HttpError(400, 'scope 只能是 _inbox 或 CNT-XXXX 这样的编号');
    if (declared !== null && declared > this.maxBytes) throw new HttpError(413, '文件超过 8 GB');
    const name = safeName(rawName);
    const now = Date.now();
    const dir = join(this.ws, 'data', 'media', scope, 'uploads');
    mkdirSync(dir, { recursive: true });
    let target = join(dir, `${stamp(now)}-${name}`);
    for (let n = 2; existsSync(target) || existsSync(target + '.part'); n++) {
      const ext = extname(name);
      target = join(dir, `${stamp(now)}-${name.slice(0, name.length - ext.length)}-${n}${ext}`);
    }
    const written = await this.receive(body, target, declared);
    return this.register(now, this.uploadFields(name, scope, relative(this.ws, target).split('\\').join('/'), written, now, 'web'));
  }

  /**
   * 客户上传视频补上导入不了的链接条目（PUT /api/uploads?replaces=<编号>）：只认“需要客户上传”的平台视频条目，
   * 文件存进条目目录（upload<扩展名>），来源链接、标题这些元数据不动、origin 还是 link，状态回到排队，
   * 照平台视频的流水线处理（转写、抽帧，处理完同样删原视频）。不另建条目。
   */
  async supply(id: string, rawName: string, rawScope: string | null, body: Readable, declared: number | null): Promise<Material> {
    const check = (m: Material | null): Material => {
      if (!m) throw new HttpError(404, `没有 ${id} 这条资料`);
      if (m.origin !== 'link') throw new HttpError(400, `${id} 不是平台视频链接的条目，不能用上传补`);
      if (m.status !== 'needs_upload') throw new HttpError(400, `${id} 不是“需要客户上传”的状态（现在是 ${m.status}）`);
      return m;
    };
    const item = check(this.get(id));
    const scope = rawScope?.trim() || null;
    if (scope && scope !== INBOX && !SCOPE.test(scope)) throw new HttpError(400, 'scope 只能是 _inbox 或 CNT-XXXX 这样的编号');
    if (declared !== null && declared > this.maxBytes) throw new HttpError(413, '文件超过 8 GB');
    const name = safeName(rawName);
    if (kindOf(name) !== 'video') throw new HttpError(400, '要上传视频文件（mp4、mov 这类）');
    const target = join(this.ws, item.path, `upload${extname(name).toLowerCase()}`);
    mkdirSync(join(this.ws, item.path), { recursive: true });
    rmQuiet(target);
    rmQuiet(`${target}.part`);
    const written = await this.receive(body, target, declared);
    const now = Date.now();
    const supplied = this.db.tx(() => {
      // 收文件期间别人可能改过这一条（又贴了一次链接）：再查一遍
      const fresh = this.get(id);
      if (!fresh || fresh.status !== 'needs_upload') {
        rmQuiet(target);
        throw new HttpError(409, `${id} 已经不是“需要客户上传”的状态了`);
      }
      const next: Material = {
        ...fresh,
        status: 'queued',
        steps: [],
        error: null,
        errorCode: null,
        customerMessage: null,
        job: null,
        keepUntil: null,
        ...(scope ? { scope } : {}),
        customerUpload: { name, file: relative(this.ws, target).split('\\').join('/'), size: written, uploadedAt: isoTime(now) },
      };
      saveMaterial(this.db, next);
      return next;
    });
    this.kick();
    return supplied;
  }

  /** 请求体流式写到 <target>.part，写完改名；超过上限 413，中途断开或长度不对 400。返回字节数。 */
  private async receive(body: Readable, target: string, declared: number | null): Promise<number> {
    const max = this.maxBytes;
    const part = target + '.part';
    let written = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        written += chunk.length;
        if (written > max) cb(new HttpError(413, '文件超过 8 GB'));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(body, counter, createWriteStream(part, { flags: 'wx' }));
    } catch (err) {
      rmQuiet(part);
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, '上传中断，文件不完整');
    }
    if (written === 0 || (declared !== null && written !== declared)) {
      rmQuiet(part);
      throw new HttpError(400, written === 0 ? '文件为空' : '上传中断，文件不完整');
    }
    renameSync(part, target);
    return written;
  }

  /** 等队列处理完（测试用）。 */
  async idle(timeoutMs = 60_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (this.working || (!this.closed && !this.db.closed && hasQueued(this.db))) {
      if (Date.now() > until) throw new Error('等待素材处理超时');
      if (!this.working) this.kick();
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private async pump(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      while (!this.closed && !this.db.closed) {
        await this.turn.acquire();
        const item = this.closed || this.db.closed ? null : claimNextMaterial(this.db);
        if (!item) {
          this.turn.release();
          break;
        }
        await this.run(item);
      }
    } finally {
      this.working = false;
    }
  }

  /**
   * 处理一条（调用时已拿到名额）。这一条处理完、或者让出来等转写模型时返回；返回时名额已经交出去。
   * 等模型的那条之后自己再排队拿名额，做完收尾写库。
   */
  private run(item: Material): Promise<void> {
    return new Promise<void>((handBack) => {
      const park = async (wait: () => Promise<boolean>): Promise<boolean> => {
        this.turn.release();
        handBack();
        try {
          return await wait();
        } finally {
          await this.turn.acquire();
        }
      };
      const job = async () => {
        try {
          await this.processOne(item, this.context(park));
        } catch (err) {
          item.status = 'error';
          item.error = errorText(err);
        }
        if (this.closed) return;
        if (item.status === 'processing') {
          const failedStep = item.steps.some((s) => s.status === 'error');
          item.status = failedStep ? 'error' : 'done';
          item.error = failedStep ? '有步骤失败' : null;
        }
        this.save(item);
      };
      void job()
        .catch((err) => console.error('[runner] 素材处理收尾出错', err))
        .finally(() => {
          this.turn.release();
          handBack();
        });
    });
  }

  private context(park: (wait: () => Promise<boolean>) => Promise<boolean>): JobContext {
    const step = (item: Material, name: string, status: StepStatus, detail = '') => {
      item.steps = [...item.steps.filter((s) => s.name !== name), { name, status, detail }];
      this.save(item);
    };
    return {
      db: this.db,
      workspace: this.ws,
      env: this.env,
      tools: this.tools,
      deps: this.deps,
      now: this.deps.now ?? Date.now,
      step,
      waitForModel: async (item, name) => {
        const model = this.model;
        if (!model?.pending()) return;
        step(item, name, 'running', MODEL_WAIT);
        if (!(await park(() => model.whenReady()))) throw new Error('转写模型没下载完，runner 就停了');
        step(item, name, 'running');
      },
    };
  }

  /** 按来源分给对应的处理：上传的文件、平台视频链接、网页文章。 */
  private processOne(item: Material, ctx: JobContext): Promise<void> {
    if (item.origin === 'link') return processLink(item, ctx);
    if (item.origin === 'article') return processArticle(item, ctx);
    return processUpload(item, ctx);
  }
}

function rmQuiet(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // 已经没了
  }
}
