// 知识库的后台流水线（素材队列一次处理一条，不经过数字员工）：
// - 平台视频链接：runFetch（vc fetch 同一套 provider、限额、去重、日志）导入到条目目录 → 有平台字幕就用 →
//   teardown.py 切镜抽帧出联系表（没有字幕时顺带转写）→ 删原视频和单张抽帧（--refetch 新导入的保留到期限）。
// - 重新导入（已处理过的条目 --refetch）：只再下载一次视频，保留到 vc knowledge release 或期限（最多 6 小时），到时定时任务删。
// - 网页文章：runRead 读公开页面、提取正文成 article.md、首图成 cover.jpg。
// 导入停在边界上（要登录、验证码、链接失效、名额用完……）：状态记“需要客户上传”，带 errorCode 和给客户的话 customerMessage。
import type { ToolCommands } from '../toolcmd.ts';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/db.ts';
import { expiredKeeps, saveMaterial, setSearchText, setSourceKey } from '../db/records.ts';
import { rmQuiet } from '../fetch/download.ts';
import { runRead } from '../fetch/read.ts';
import { probeVideo } from '../fetch/post.ts';
import { runFetch } from '../fetch/run.ts';
import type { ArticleMeta, Meta } from '../fetch/types.ts';
import type { Material, StepStatus } from '../material.ts';
import { runTeardown, transcriptSkipNote } from '../teardown.ts';
import { isoTime } from '../util.ts';
import { clock, diskSize, EVIDENCE, keepUntil, PLATFORM_NAMES, VIDEO, type KnowledgeDeps } from './common.ts';
import { charCount, searchText } from './view.ts';

/** 处理一条时能用的东西：库、工作区、环境、联网依赖；step 记一步并写库。 */
export type JobContext = {
  db: Db;
  workspace: string;
  env: NodeJS.ProcessEnv;
  /** runner 自己调的工具（vc teardown、vc extract-text）。 */
  tools: ToolCommands;
  deps: KnowledgeDeps;
  now: () => number;
  step(item: Material, name: string, status: StepStatus, detail?: string): void;
  /**
   * 要转写之前调：转写模型还在后台下载（App 首次启动）就把这一步记成“等转写模型下载完”，让出队列等它下完再接着做；
   * 模型已经在、或者确实没有（没有下载在进行）立即返回，照常跑 vc teardown（确实没有时转写记跳过）。
   */
  waitForModel(item: Material, step: string): Promise<void>;
};

/** 处理完算字数、写进 search_text（标题、作者、简介和全文，vc knowledge list --q 搜它）。字数随条目一起写回。 */
export function indexText(db: Db, ws: string, item: Material): void {
  item.chars = charCount(ws, item);
  setSearchText(db, item.id, searchText(ws, item) || null);
}

/** 停在边界上：需要客户上传。 */
function needsUpload(item: Material, code: string, message: string | null | undefined, why: string): void {
  item.status = 'needs_upload';
  item.errorCode = code;
  item.customerMessage = message ?? null;
  item.error = why;
}

const hm = (iso: string) => iso.slice(0, 16).replace('T', ' ');

// ---------- 平台视频 ----------

/** meta.json → 条目字段。 */
function applyVideoMeta(item: Material, meta: Meta, rel: (name: string) => string): void {
  item.platform = meta.platform ?? item.platform;
  if (meta.title) item.title = meta.title;
  item.name = item.title ?? (meta.id ? `${PLATFORM_NAMES[item.platform ?? ''] ?? item.platform} ${meta.id}` : item.name);
  item.uploader = meta.uploader ?? item.uploader;
  item.publishedAt = meta.published_at ?? item.publishedAt;
  item.duration = meta.duration ?? item.duration;
  if (!meta.error_code) {
    item.stats = { views: meta.view_count, likes: meta.like_count, comments: meta.comment_count, shares: meta.repost_count, collects: meta.collect_count };
    item.meta = { duration: meta.duration, width: meta.width, height: meta.height };
  }
  item.outputs.meta = rel('meta.json');
  if (meta.files.includes('cover.jpg')) {
    item.cover = rel('cover.jpg');
    item.thumbnail = item.cover;
    item.outputs.cover = item.cover;
  }
}

/** 删原视频和单张抽帧（联系表、evidence.md、字幕转写都留）；客户上传补上的视频文件一样删。 */
function removeVideo(ws: string, item: Material): void {
  const dir = join(ws, item.path);
  rmQuiet(join(dir, VIDEO));
  rmQuiet(join(dir, `${VIDEO}.part`));
  if (item.customerUpload) rmQuiet(join(ws, item.customerUpload.file));
  rmSync(join(dir, EVIDENCE, 'frames'), { recursive: true, force: true });
}

/** 这一条要处理客户上传补上的视频（文件还在，而且不是重新导入）。 */
function suppliedFile(ws: string, item: Material): string | null {
  const file = item.customerUpload ? join(ws, item.customerUpload.file) : null;
  return file && item.job !== 'refetch' && existsSync(file) ? file : null;
}

/**
 * 平台视频链接：导入 → 字幕 → 切镜与转写 → 清理。job 为 refetch 时只重新导入视频。
 * 客户上传补上的（链接导入不了，客户上传了视频）：不联网，用上传的文件 → 切镜与转写 → 清理（同样删原视频）。
 */
export async function processLink(item: Material, ctx: JobContext): Promise<void> {
  const dir = join(ctx.workspace, item.path);
  const rel = (name: string) => `${item.path}/${name}`;
  mkdirSync(dir, { recursive: true });
  const supplied = suppliedFile(ctx.workspace, item);
  const keep = item.job === 'keep';
  let video: string;
  let captions = false;
  if (supplied) {
    video = supplied;
    const probed = probeVideo(supplied, ctx.env);
    item.meta = { duration: probed.duration ?? null, width: probed.width ?? null, height: probed.height ?? null };
    item.duration = probed.duration ?? item.duration;
    item.job = null;
    const up = item.customerUpload!;
    ctx.step(item, '客户上传', 'done', [up.name, probed.duration ? clock(probed.duration) : '', `${(up.size / 1048576).toFixed(1)} MB`].filter(Boolean).join('，'));
  } else {
    const refetch = item.job === 'refetch';
    const first = refetch ? '重新导入' : '导入';
    ctx.step(item, first, 'running');
    const r = await runFetch(ctx.db, ctx.workspace, { text: item.sourceUrl ?? item.name, out: dir, cwd: ctx.workspace, env: ctx.env }, ctx.deps);
    const meta = r.meta;
    applyVideoMeta(item, meta, rel);
    if (meta.platform && meta.id) setSourceKey(ctx.db, item.id, `${meta.platform}:${meta.id}`);
    item.job = null;
    if (meta.error_code) {
      removeVideo(ctx.workspace, item);
      item.keepUntil = null;
      needsUpload(item, meta.error_code, meta.customer_message, r.log.at(-1) ?? meta.error_code);
      ctx.step(item, first, 'error', r.log.at(-1) ?? meta.error_code);
      return;
    }
    const where = [PLATFORM_NAMES[meta.platform ?? ''] ?? meta.platform, meta.duration ? clock(meta.duration) : '', meta.reused ? '复用之前下载的' : ''].filter(Boolean).join('，');
    if (refetch) {
      item.videoDeleted = false;
      item.outputs.video = rel(VIDEO);
      item.keepUntil = keepUntil(ctx.now(), ctx.env);
      item.size = diskSize(dir);
      ctx.step(item, first, 'done', `${where}；视频保留到 ${hm(item.keepUntil)}（用完 vc knowledge release ${item.id}）`);
      return;
    }
    ctx.step(item, first, 'done', where);
    video = join(dir, VIDEO);
    captions = meta.files.includes('captions.srt');
    item.texts = captions ? [rel('captions.srt')] : [];
    if (captions) item.outputs.captions = rel('captions.srt');
    ctx.step(item, '字幕', captions ? 'done' : 'skipped', captions ? '平台字幕' : '平台没有字幕，转写');
  }

  ctx.step(item, '切镜与转写', 'running');
  if (!captions) await ctx.waitForModel(item, '切镜与转写');
  const t = await runTeardown(ctx.workspace, video, join(dir, EVIDENCE), captions ? 'no-transcribe' : 'full', { command: ctx.tools.teardown, env: ctx.env });
  if (!t) ctx.step(item, '切镜与转写', 'skipped', '工作区里没有 teardown.py');
  else if (t.code || !t.evidence) ctx.step(item, '切镜与转写', 'error', (t.stderr || t.stdout).trim().slice(-300));
  else {
    item.outputs.evidence = rel(`${EVIDENCE}/${t.evidence}`);
    item.sheets = t.sheets.map((s) => rel(`${EVIDENCE}/${s}`));
    if (item.sheets[0]) item.outputs.sheet = item.sheets[0];
    if (t.transcript && !captions) {
      item.outputs.transcript = rel(`${EVIDENCE}/${t.transcript}`);
      item.texts = [item.outputs.transcript];
    }
    if (t.words && !captions) item.outputs.words = rel(`${EVIDENCE}/${t.words}`);
    ctx.step(item, '切镜与转写', 'done', captions ? '用平台字幕，没转写' : t.transcript ? '转写未校对' : transcriptSkipNote(t));
  }

  if (keep && !supplied) {
    item.outputs.video = rel(VIDEO);
    item.keepUntil = keepUntil(ctx.now(), ctx.env);
    ctx.step(item, '清理', 'skipped', `原视频和单张抽帧保留到 ${hm(item.keepUntil)}（用完 vc knowledge release ${item.id}）`);
  } else {
    removeVideo(ctx.workspace, item);
    item.videoDeleted = true;
    delete item.outputs.video;
    ctx.step(item, '清理', 'done', supplied ? '删了客户上传的原视频和单张抽帧' : '删了原视频和单张抽帧');
  }
  item.size = diskSize(dir);
  indexText(ctx.db, ctx.workspace, item);
}

/**
 * 删掉重新导入的视频和单张抽帧（vc knowledge release，或保留期到了由 runner 定时删）。
 * 只对链接导入的视频；正在处理的不动。返回改后的条目；没什么可删返回原样。
 */
export function releaseVideo(db: Db, ws: string, item: Material, why: string): Material {
  if (item.origin !== 'link') return item;
  const dir = join(ws, item.path);
  const had = existsSync(join(dir, VIDEO)) || existsSync(join(dir, EVIDENCE, 'frames')) || Boolean(item.customerUpload && existsSync(join(ws, item.customerUpload.file)));
  removeVideo(ws, item);
  const out: Material = { ...item, outputs: { ...item.outputs }, videoDeleted: true, keepUntil: null };
  delete out.outputs.video;
  if (had) out.steps = [...out.steps.filter((s) => s.name !== '清理'), { name: '清理', status: 'done', detail: `${why}：删了原视频和单张抽帧` }];
  out.size = diskSize(dir);
  saveMaterial(db, out);
  return out;
}

/** 定时任务：保留期到了的重新导入的视频删掉。返回删了几条。 */
export function expireVideos(db: Db, ws: string, now: number): number {
  const items = expiredKeeps(db, isoTime(now));
  for (const item of items) releaseVideo(db, ws, item, `保留期到了（${hm(item.keepUntil ?? isoTime(now))}）`);
  return items.length;
}

// ---------- 网页文章 ----------

function applyArticleMeta(item: Material, meta: ArticleMeta, rel: (name: string) => string): void {
  item.platform = meta.site ?? item.platform;
  if (meta.title) item.title = meta.title;
  item.name = item.title ?? item.name;
  item.uploader = meta.site_name ?? meta.author ?? item.uploader;
  item.publishedAt = meta.published_at ?? item.publishedAt;
  item.outputs.meta = rel('meta.json');
  if (meta.files.includes('article.md')) {
    item.outputs.article = rel('article.md');
    item.texts = [item.outputs.article];
  }
  if (meta.files.includes('cover.jpg')) {
    item.cover = rel('cover.jpg');
    item.thumbnail = item.cover;
    item.outputs.cover = item.cover;
  }
}

/** 网页文章：读取正文。 */
export async function processArticle(item: Material, ctx: JobContext): Promise<void> {
  const dir = join(ctx.workspace, item.path);
  const rel = (name: string) => `${item.path}/${name}`;
  ctx.step(item, '读取正文', 'running');
  const r = await runRead(ctx.db, ctx.workspace, { url: item.sourceUrl ?? item.name, out: dir, env: ctx.env }, ctx.deps);
  const meta = r.meta;
  applyArticleMeta(item, meta, rel);
  item.job = null;
  if (meta.error_code) {
    needsUpload(item, meta.error_code, meta.customer_message, r.log.at(-1) ?? meta.error_code);
    ctx.step(item, '读取正文', 'error', r.log.at(-1) ?? meta.error_code);
    return;
  }
  ctx.step(item, '读取正文', 'done', `${meta.word_count ?? 0} 字，图片 ${meta.images.length} 张（只记链接）${meta.files.includes('cover.jpg') ? '，首图存为封面' : ''}`);
  item.size = diskSize(dir);
  indexText(ctx.db, ctx.workspace, item);
}
