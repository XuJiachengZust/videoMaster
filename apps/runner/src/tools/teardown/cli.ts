// vc teardown：对标视频拆解的证据准备（元数据、转写、切镜点、抽帧和联系表）。项目里所有转写都走这里。
// 由工作区模板里的 teardown.py 改写：参数、产物（evidence.md、evidence.json、frames/、sheets/、transcript.srt、
// transcript.json、words.json）、给人看的输出和退出码都和原来一样（--transcribe-only 缺 whisper-cli 或模型时退出码 3），
// 成功时 stdout 最后多一行 JSON。ffmpeg、ffprobe、whisper-cli 按 io.env.PATH 找；模型按 --model → TEARDOWN_WHISPER_MODEL
// → <工作区>/data/media/whisper-models/ggml-*.bin 找。只整理证据，不做判断；转写未经人工校对，切镜点是画面差异检测结果。
//
// 用法：
//   vc teardown 视频.mp4 --out data/media/CNT-0001/teardown/ref-01
//   vc teardown 视频.mp4 --out ... --start 3 --end 12 --interval 0.25
//   vc teardown 口播.m4a --out ... --transcribe-only
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Io } from '../../vc/main.ts';
import { parseTeardownArgs, type Args } from './args.ts';
import {
  autoInterval,
  clauses,
  dtwPreset,
  fmt,
  frameName,
  frameSizeCmd,
  grabCmd,
  markdown,
  parseFrameSize,
  parseProbe,
  parseSceneScores,
  parseSilence,
  probeCmd,
  sampleTimes,
  sceneCmd,
  sheetCmd,
  silenceCmd,
  SILENCE_MIN,
  SILENCE_PAD,
  SKIPPED,
  stats,
  wavCmd,
  whisperCmd,
  words,
  ZH_PROMPT,
  type Frame,
  type Info,
  type Meta,
  type Pair,
  type Seg,
  type Sheet,
} from './core.ts';
import {
  expandUser,
  formatInt,
  pathJoin,
  pathName,
  pathNormalize,
  pyDumps,
  PyError,
  pyLoads,
  pyMax,
  pyMin,
  pyResolve,
  pyStr,
  pyStrCmp,
  pyStrip,
  seDecode,
  tailChars,
  textMode,
  toFloat,
  which,
  type PyValue,
} from './py.ts';

/** sys.exit(说明)：说明写 stderr，退出码 1（或给定的）。 */
class Exit extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

type Ctx = { io: Io; env: NodeJS.ProcessEnv; /** os.getcwd()：解开符号链接的当前目录 */ real: string };
type CmdResult = { code: number; stdout: string; stderr: string };

/** 跑外部程序，收全部输出（按文本模式解码）；找不到程序时抛错，和 Python 一样。 */
function runCmd(ctx: Ctx, cmd: string[]): Promise<CmdResult> {
  return new Promise((done, fail) => {
    const child = spawn(cmd[0], cmd.slice(1), { cwd: ctx.io.cwd, env: ctx.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    child.on('error', fail);
    child.on('close', (code, signal) => done({ code: code ?? (signal ? -1 : 0), stdout: textMode(Buffer.concat(out)), stderr: textMode(Buffer.concat(err)) }));
  });
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** 工作区根目录：VC_WORKSPACE，或从当前目录往上找含 .video-core/ 的目录，都没有就是当前目录。 */
function workspaceRoot(ctx: Ctx): string {
  const given = ctx.env.VC_WORKSPACE?.trim();
  if (given) {
    const ws = resolve(ctx.real, given);
    try {
      return realpathSync(ws);
    } catch {
      return ws;
    }
  }
  let dir = ctx.real;
  for (;;) {
    if (isDir(join(dir, '.video-core'))) return dir;
    const up = dirname(dir);
    if (up === dir) return ctx.real;
    dir = up;
  }
}

const modelDir = (ctx: Ctx) => pathJoin(workspaceRoot(ctx), 'data/media/whisper-models');

function need(ctx: Ctx, tool: string) {
  if (!which(tool, ctx.env, ctx.io.cwd)) throw new Exit(1, `缺少 ${tool}。macOS 可用 brew install ffmpeg whisper-cpp 安装。`);
}

/** Path.unlink(missing_ok=True)。 */
function unlinkQuiet(path: string) {
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

async function probe(ctx: Ctx, path: string): Promise<Meta> {
  const r = await runCmd(ctx, probeCmd(path));
  if (r.code) throw new Exit(1, `ffprobe 读取失败：${pyStrip(r.stderr)}`);
  return parseProbe(r.stdout);
}

/**
 * 整片解码计算画面差异分，返回 (切镜, 弱变化候选)。超过阈值记为切镜；口播跳剪、渐变或滑动转场、快速动效常低于阈值，
 * 取 WEAK_FLOOR 以上分数最高的 10 个列为弱变化候选，只供复核。
 */
async function detectChanges(ctx: Ctx, video: string, threshold: number, start: number, end: number) {
  const r = await runCmd(ctx, sceneCmd(video, threshold));
  return parseSceneScores(r.stderr, threshold, start, end);
}

async function grab(ctx: Ctx, video: string, t: number, path: string, width: bigint, isCut: boolean): Promise<boolean> {
  const r = await runCmd(ctx, grabCmd(video, t, path, width, isCut));
  return r.code === 0 && existsSync(path);
}

const asInt = (v: PyValue): bigint => {
  if (typeof v === 'bigint') return v;
  throw new PyError('TypeError', `帧尺寸不是整数：${pyStr(v as string)}`);
};

async function frameSize(ctx: Ctx, path: string): Promise<[bigint, bigint]> {
  const r = await runCmd(ctx, frameSizeCmd(path));
  const [w, h] = parseFrameSize(r.stdout);
  return [asInt(w), asInt(h)];
}

async function makeSheet(ctx: Ctx, paths: string[], out: string, cols: bigint, cw: bigint, ch: bigint): Promise<boolean> {
  if (paths.length === 1) {
    copyFileSync(paths[0], out);
    return true;
  }
  const r = await runCmd(ctx, sheetCmd(paths, out, cols, cw, ch));
  return r.code === 0;
}

function findModel(ctx: Ctx, explicit: string | null): string | null {
  if (explicit) return pathNormalize(explicit);
  const env = ctx.env.TEARDOWN_WHISPER_MODEL;
  if (env) return pathNormalize(env);
  const dir = modelDir(ctx);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const models = names.filter((n) => /^ggml-[\s\S]*\.bin$/.test(n)).sort(pyStrCmp);
  return models.length ? pathJoin(dir, models[0]) : null;
}

/** ffmpeg silencedetect，返回相对 wav 开头的 [(起, 止)]；失败返回 null。 */
async function detectSilence(ctx: Ctx, wav: string, span: number, db: number | bigint, minSeconds: number): Promise<Pair[] | null> {
  const r = await runCmd(ctx, silenceCmd(wav, db, minSeconds));
  if (r.code) return null;
  return parseSilence(r.stderr, span);
}

type Transcribed = { segs: Seg[] | null; note: string; missing: boolean };

/** 返回 (段落列表, 说明, 是否因缺工具跳过)。段落时间已换算回原片时间，逐词写进 words.json。 */
async function transcribe(ctx: Ctx, video: string, out: string, start: number, end: number, model: string | null, lang: string, prompt: string | null, silenceDb: number | bigint): Promise<Transcribed> {
  // 这次没转成时不留上一次的结果
  for (const name of ['transcript.srt', 'transcript.json', 'words.json']) unlinkQuiet(pathJoin(out, name));
  if (!which('whisper-cli', ctx.env, ctx.io.cwd)) return { segs: null, note: '未找到 whisper-cli，跳过转写', missing: true };
  if (model === null || !existsSync(resolve(ctx.io.cwd, model))) return { segs: null, note: `未找到 whisper 模型（查找目录 ${modelDir(ctx)}），跳过转写`, missing: true };
  const wav = pathJoin(out, 'audio-16k.wav');
  let r = await runCmd(ctx, wavCmd(video, start, end, wav));
  if (r.code) return { segs: null, note: `音频提取失败：${tailChars(pyStrip(r.stderr), 200)}`, missing: false };
  const cmd = whisperCmd(model, lang, wav, pathJoin(out, 'transcript'), prompt);
  let preset = dtwPreset(model);
  r = await runCmd(ctx, preset ? [...cmd, '-nfa', '-dtw', preset] : cmd);
  if (r.code && preset) {
    // 这版 whisper-cli 不支持 DTW 时退回普通转写
    preset = null;
    r = await runCmd(ctx, cmd);
  }
  const silence = await detectSilence(ctx, wav, end - start, silenceDb, SILENCE_MIN);
  unlinkQuiet(wav);
  const raw = pathJoin(out, 'transcript.json');
  if (r.code || !existsSync(raw)) return { segs: null, note: `whisper-cli 失败：${tailChars(pyStrip(r.stderr), 300)}`, missing: false };
  // 中文常被切成半个字的 token，先按原始字节保留，拼成分句、逐词后再解码
  const data = pyLoads(seDecode(readFileSync(raw)));
  const quiet = silence === null ? null : silence.map(([a, b]): Pair => [start + a, start + b]);
  const entries = words(data, start, end, quiet);
  writeFileSync(pathJoin(out, 'words.json'), pyDumps(entries, 1));
  const spoken = entries.filter((w) => !w.isGap).length;
  const timing = preset ? '词时间用 DTW' : '模型不在 DTW 预设里，词时间用 token 偏移';
  const pauses = silence === null ? '静音检测失败，没有停顿项' : `停顿项来自音频静音检测（${pyStr(silenceDb)} dB、至少 ${pyStr(SILENCE_MIN)} 秒，两侧各让出 ${pyStr(SILENCE_PAD)} 秒）`;
  const segs = clauses(data, start);
  return { segs, note: `whisper-cli，模型 ${pathName(model)}，语言 ${lang}，按标点和停顿分句；逐词 ${spoken} 个见 words.json，${timing}，${pauses}；未人工校对`, missing: false };
}

/** datetime.now().astimezone().isoformat(timespec="seconds")。 */
function nowIso(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const p = (n: number) => String(n).padStart(2, '0');
  const zone = `${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
  return `${String(d.getFullYear()).padStart(4, '0')}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${zone}`;
}

/** Python 的 `x or y`（float：None、0.0 为假，NaN 为真）。 */
const orFloat = (x: number | null, y: () => number) => (x !== null && x !== 0 ? x : y());
/** (v or 0)，v 是 ffprobe 给的宽高。 */
const orZero = (v: PyValue): number => (v === null || v === false || v === 0n || v === 0 || v === '' ? 0 : toFloat(v));

async function teardown(a: Args, ctx: Ctx): Promise<number> {
  const { io } = ctx;
  need(ctx, 'ffmpeg');
  need(ctx, 'ffprobe');
  const video = pyResolve(expandUser(a.video, ctx.env), ctx.real);
  if (!existsSync(video)) throw new Exit(1, `找不到文件：${video}`);
  const out = pyResolve(expandUser(a.out, ctx.env), ctx.real);
  const meta = await probe(ctx, video);
  const start = pyMax(0.0, a.start);
  const end = pyMin(orFloat(a.end, () => meta.duration), meta.duration);
  if (end <= start) throw new Exit(1, '终点必须大于起点');
  const prompt = a.prompt !== null ? a.prompt : a.lang === 'zh' ? ZH_PROMPT : null;
  const has = (name: string) => (existsSync(pathJoin(out, name)) ? name : null);

  if (a.transcribe_only) {
    if (!meta.has_audio) throw new Exit(1, '文件里没有音轨。');
    mkdirSync(out, { recursive: true });
    const r = await transcribe(ctx, video, out, start, end, findModel(ctx, a.model), a.lang, prompt, a.silence_db);
    if (r.segs === null) {
      io.err(`${r.note}\n`);
      return r.missing ? SKIPPED : 1;
    }
    io.out(`完成：${pathJoin(out, 'words.json')}（${r.segs.length} 句，转写：${r.note}）\n`);
    io.out(JSON.stringify({ mode: 'transcribe-only', out, words: has('words.json'), transcript: has('transcript.srt'), clauses: r.segs.length, transcriptNote: r.note }) + '\n');
    return 0;
  }

  if (!meta.has_video) throw new Exit(1, '文件里没有视频流；只要转写请加 --transcribe-only。');
  const framesDir = pathJoin(out, 'frames');
  const sheetsDir = pathJoin(out, 'sheets');
  if (existsSync(framesDir) && readdirSync(framesDir).length && !a.force) throw new Exit(1, `${framesDir} 已有内容；换一个 --out，或加 --force 覆盖 frames/ 和 sheets/`);
  for (const d of [framesDir, sheetsDir]) {
    if (existsSync(d)) rmSync(d, { recursive: true });
    mkdirSync(d, { recursive: true });
  }
  const span = end - start;
  const interval = orFloat(a.interval, () => autoInterval(span));
  const portrait = orZero(meta.height) >= orZero(meta.width);
  const width = a.width || (portrait ? 270n : 384n);
  const cols = a.cols || (portrait ? 4n : 3n);
  const rows = a.rows || (portrait ? 3n : 4n);

  io.err(`[1/4] 检测切镜（${fmt(start)}–${fmt(end)}）…\n`);
  const { cuts, weak } = await detectChanges(ctx, video, a.threshold, start, end);

  const times = sampleTimes(start, end, interval, cuts, meta.fps);
  io.err(`[2/4] 抽取 ${times.length} 帧（间隔 ${pyStr(interval)} 秒 + 切镜首帧）…\n`);
  const jobs = times.map(([t, isCut], i) => ({ t, isCut, name: frameName(i + 1, t, isCut) }));
  const ok = await mapLimit(jobs, 4, (j) => grab(ctx, video, j.t, pathJoin(framesDir, j.name), width, j.isCut));
  const frames: Frame[] = jobs.filter((_, i) => ok[i]).map((j) => ({ time: j.t, cut: j.isCut, file: `frames/${j.name}` }));
  if (!frames.length) throw new Exit(1, '没有抽到任何帧');

  io.err('[3/4] 拼联系表…\n');
  const [cw, ch] = await frameSize(ctx, pathJoin(out, frames[0].file));
  const per = cols * rows;
  if (per === 0n) throw new PyError('ValueError', 'range() arg 3 must not be zero');
  const sheets: Sheet[] = [];
  if (per > 0n) {
    const step = Number(per);
    for (let i = 0, n = 1; i < frames.length; i += step, n++) {
      const chunk = frames.slice(i, i + step);
      const name = `sheets/sheet-${formatInt(n, 2)}.jpg`;
      if (await makeSheet(ctx, chunk.map((f) => pathJoin(out, f.file)), pathJoin(out, name), cols, cw, ch)) sheets.push({ file: name, frames: chunk });
    }
  }

  let segs: Seg[] | null = null;
  let note = '按参数跳过';
  if (a.no_transcribe) {
    // 按参数跳过
  } else if (!meta.has_audio) note = '无音轨';
  else {
    io.err('[4/4] 转写…\n');
    ({ segs, note } = await transcribe(ctx, video, out, start, end, findModel(ctx, a.model), a.lang, prompt, a.silence_db));
  }

  const info: Info = {
    source: video, generated_at: nowIso(), meta, start, end, interval, threshold: a.threshold, cols, cuts, weak_changes: weak,
    frames, sheets, transcript: segs, transcript_note: note, stats: stats(start, end, cuts, segs),
  };
  writeFileSync(pathJoin(out, 'evidence.json'), pyDumps(info as unknown as PyValue, 2));
  writeFileSync(pathJoin(out, 'evidence.md'), markdown(info));
  io.out(`完成：${pathJoin(out, 'evidence.md')}（${frames.length} 帧，${sheets.length} 张联系表，${cuts.length} 处切镜，转写：${note}）\n`);
  io.out(
    JSON.stringify({
      mode: a.no_transcribe ? 'no-transcribe' : 'full', out, evidence: 'evidence.md', evidenceJson: 'evidence.json', frames: frames.length,
      sheets: sheets.map((s) => s.file), cuts: cuts.length, transcript: has('transcript.srt'), words: has('words.json'),
      clauses: segs ? segs.length : null, transcriptNote: note,
    }) + '\n',
  );
  return 0;
}

/** vc teardown 的入口：args 是 vc teardown 后面的参数。 */
export async function run(args: string[], io: Io): Promise<number> {
  const parsed = parseTeardownArgs(args);
  if ('code' in parsed) {
    if (parsed.out) io.out(parsed.out);
    if (parsed.err) io.err(parsed.err);
    return parsed.code;
  }
  try {
    let real: string;
    try {
      real = realpathSync(io.cwd);
    } catch {
      real = resolve(io.cwd);
    }
    return await teardown(parsed.args, { io, env: io.env, real });
  } catch (err) {
    if (err instanceof Exit) {
      io.err(`${err.message}\n`);
      return err.code;
    }
    io.err(`出错了：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
