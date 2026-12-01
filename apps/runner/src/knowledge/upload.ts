// 上传文件的处理（移植自插件的 materials.py）。外部工具缺了就跳过那一步并写明原因。产物放原文件旁边的 <文件名>.work/：
// - 视频：ffprobe 读参数 → 缩略图 → teardown.py 出切镜联系表和转写（evidence.md、words.json）
// - 音频：ffprobe → teardown.py --transcribe-only 转写（transcript.srt、words.json）
// - 图片：ffprobe 读尺寸 → 缩略图
// - PDF、Word（docx）、PPT（pptx）：抽文字存成 text.md（见 extract.ts）
// - 其他文档：只保存（文本文件本身记进 texts），数字员工直接读原文件
// 转写只走 teardown.py，这里不直接调 whisper-cli；转写模型还在后台下载时等它下完（ctx.waitForModel）。客户自己上传的文件不删。
import { existsSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Material } from '../material.ts';
import { findExecutable, runProcess, tail } from '../proc.ts';
import { runTeardown, TEARDOWN_SKIPPED, transcriptSkipNote, WHISPER_MISSING } from '../teardown.ts';
import { extractable, extractDocText } from './extract.ts';
import { indexText, type JobContext } from './pipeline.ts';

type Probe = { format?: { duration?: string }; streams?: Record<string, any>[] };

export async function processUpload(item: Material, ctx: JobContext): Promise<void> {
  const ws = ctx.workspace;
  const rel = (path: string) => relative(ws, path).split('\\').join('/');
  const src = join(ws, item.path);
  const work = src + '.work';
  mkdirSync(work, { recursive: true });
  item.title ??= item.name;
  if (extractable(item.path)) return extractText(item, ctx, src, work);
  const ffprobe = findExecutable('ffprobe', ctx.env);
  if (!ffprobe) {
    ctx.step(item, '读取参数', 'skipped', '没有 ffprobe（装 ffmpeg）');
    return;
  }
  const probe = await runProcess(
    ffprobe,
    ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', src],
    { env: ctx.env, timeoutMs: 60_000 },
  );
  if (probe.code) {
    ctx.step(item, '读取参数', 'error', tail(probe.stderr, 200));
    return;
  }
  let data: Probe = {};
  try {
    data = JSON.parse(probe.stdout || '{}');
  } catch {
    // 当作没读到
  }
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video') ?? {};
  const [num, den] = String(video.avg_frame_rate ?? '0/1').split('/').map(Number);
  const duration = Math.round(Number(data.format?.duration ?? 0) * 100) / 100;
  const meta = {
    duration: duration || null,
    width: video.width ?? null,
    height: video.height ?? null,
    fps: den ? Math.round((num / den) * 100) / 100 || null : null,
    has_audio: streams.some((s) => s.codec_type === 'audio'),
  };
  item.meta = meta;
  if (item.kind !== 'image') item.duration = meta.duration;
  const detail = [
    meta.width ? `${meta.width}×${meta.height}` : '',
    meta.duration && item.kind !== 'image' ? `${meta.duration} 秒` : '',
    meta.fps && item.kind === 'video' ? `${meta.fps} fps` : '',
    meta.has_audio ? '有声' : '',
  ]
    .filter(Boolean)
    .join('，');
  ctx.step(item, '读取参数', 'done', detail);

  if (item.kind === 'video' || item.kind === 'image') {
    const ffmpeg = findExecutable('ffmpeg', ctx.env);
    const thumb = join(work, 'thumb.jpg');
    if (!ffmpeg) {
      ctx.step(item, '缩略图', 'skipped', '没有 ffmpeg');
    } else {
      const seek = item.kind === 'video' ? ['-ss', String(Math.min(1, (meta.duration ?? 0) / 3))] : [];
      const out = await runProcess(ffmpeg, ['-y', '-v', 'error', ...seek, '-i', src, '-frames:v', '1', '-vf', 'scale=480:-2', thumb], {
        env: ctx.env,
        timeoutMs: 120_000,
      });
      if (out.code || !existsSync(thumb)) {
        ctx.step(item, '缩略图', 'error', tail(out.stderr, 200));
      } else {
        item.outputs.thumb = rel(thumb);
        item.thumbnail = item.outputs.thumb;
        ctx.step(item, '缩略图', 'done');
      }
    }
  }

  if (item.kind !== 'video' && item.kind !== 'audio') return;
  const step = item.kind === 'video' ? '切镜与转写' : '转写';
  if (item.kind === 'audio' && !meta.has_audio) {
    ctx.step(item, step, 'skipped', '没有音轨');
    return;
  }
  const evidenceDir = item.kind === 'video' ? join(work, 'evidence') : work;
  const mode = item.kind === 'audio' ? 'transcribe-only' : meta.has_audio ? 'full' : 'no-transcribe';
  ctx.step(item, step, 'running');
  if (mode !== 'no-transcribe') await ctx.waitForModel(item, step);
  const t = await runTeardown(ws, src, evidenceDir, mode, { command: ctx.tools.teardown, env: ctx.env });
  if (t.transcript) item.outputs.transcript = rel(join(evidenceDir, t.transcript));
  if (t.words) item.outputs.words = rel(join(evidenceDir, t.words));
  item.texts = item.outputs.transcript ? [item.outputs.transcript] : [];
  if (item.kind === 'audio') {
    if (t.code === TEARDOWN_SKIPPED) ctx.step(item, step, 'skipped', WHISPER_MISSING);
    else if (t.code || !t.words) ctx.step(item, step, 'error', tail(t.stderr || t.stdout, 300));
    else ctx.step(item, step, 'done', '转写未校对');
    indexText(ctx.db, ws, item);
    return;
  }
  if (t.code || !t.evidence) {
    ctx.step(item, step, 'error', tail(t.stderr || t.stdout, 300));
    return;
  }
  item.outputs.evidence = rel(join(evidenceDir, t.evidence));
  item.sheets = t.sheets.map((s) => rel(join(evidenceDir, s)));
  if (item.sheets[0]) item.outputs.sheet = item.sheets[0];
  const note = t.transcript ? '转写未校对' : !meta.has_audio ? '无声' : transcriptSkipNote(t);
  ctx.step(item, step, 'done', note);
  indexText(ctx.db, ws, item);
}

/** 文档抽文字：抽出来的 text.md 进 texts 和搜索；抽不出字照实记在步骤里。 */
async function extractText(item: Material, ctx: JobContext, src: string, work: string): Promise<void> {
  ctx.step(item, '抽文字', 'running');
  const r = await extractDocText(ctx.workspace, src, work, { name: item.name, command: ctx.tools.extractText, env: ctx.env });
  if (r.status === 'done') {
    item.outputs.text = relative(ctx.workspace, r.file).split('\\').join('/');
    item.texts = [item.outputs.text];
  } else {
    delete item.outputs.text;
    item.texts = [];
  }
  ctx.step(item, '抽文字', r.status, r.detail);
  indexText(ctx.db, ctx.workspace, item);
}
