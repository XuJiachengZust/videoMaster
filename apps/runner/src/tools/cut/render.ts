// vc cut render：按 edit-list.json 出粗剪片。照 talking_cut.py 的 render／verify 改写：一次解码原片，画面按所在
// 片段平移时间戳再按固定帧率输出，声音逐段裁切后拼接；出片后核对画面、声音时长和帧数，对不上就报错。
// ffmpeg 的命令行（滤镜图里数字的写法）和 Python 版逐字相同。
import { mkdirSync } from 'node:fs';
import { Exit, load, segmentsOf, type Deps } from './common.ts';
import {
  abs,
  dget,
  floatRepr,
  fmtF,
  fsPath,
  gt,
  hashKey,
  isFile,
  item,
  iter,
  jsonLoads,
  mul,
  osError,
  parseIntStr,
  pathJoin,
  pathParent,
  pathStr,
  PyCrash,
  roundInt,
  roundTo,
  splitlines,
  str,
  strip,
  sub,
  sum,
  tail,
  toFloat,
  toNumber,
  truediv,
  truthy,
  typeName,
  type PyDict,
  type PyNum,
  type PyVal,
} from './py.ts';

/** probe(path)：ffprobe 的 streams（codec_type、avg_frame_rate、duration）。 */
export async function probe(deps: Deps, path: string): Promise<PyVal[]> {
  const out = await deps.exec(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,avg_frame_rate,duration', '-of', 'json', path]);
  return iter(dget(jsonLoads(out.stdout || '{}'), 'streams', []));
}

/** fps_of：原片帧率，接近整数时取整（int），否则保留三位小数（float）。 */
export function fpsOf(streams: PyVal[]): PyNum {
  const video = streams.find((s) => dget(s, 'codec_type') === 'video') ?? new Map();
  const rate = dget(video, 'avg_frame_rate');
  const text = str(truthy(rate) ? rate : '30/1');
  const slash = text.indexOf('/');
  const num = slash < 0 ? text : text.slice(0, slash);
  const den = slash < 0 ? '' : text.slice(slash + 1);
  const denVal = toFloat(den || 1n);
  const fps = denVal ? toFloat(num) / toFloat(den || 1n) : 30.0;
  const near = roundInt(fps);
  return Math.abs(fps - toNumber(near)) < 0.05 ? near : roundTo(fps, 3);
}

/** str(fps)：int 原样，float 按 repr。 */
const fpsText = (fps: PyNum) => (typeof fps === 'number' ? floatRepr(fps) : str(fps));

export type RenderOutput = { message: string; out: string; segments: number; duration: number; frames: number; fps: number };

/** render(job, out, fps)：job、out 是命令行上原样的字符串；fps 是 --fps（没给为 null）。 */
export async function render(deps: Deps, jobArg: string, outArg: string, fpsArg: number | null, crf = 18n): Promise<RenderOutput> {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    if (!deps.which(tool)) throw new Exit(`缺少 ${tool}（brew install ffmpeg）`);
  }
  const job = pathStr(jobArg);
  const project = load(deps, pathJoin(job, 'project.json'));
  const input = dget(project, 'inputVideo');
  const source = pathJoin(job, joinable(truthy(input) ? input : 'input/source.mp4'));
  const { segs } = segmentsOf(deps, job);
  const fps: PyNum = fpsArg !== null && fpsArg !== 0 ? fpsArg : fpsOf(await probe(deps, source));
  const duration = sum(segs.map((s) => sub(item(s, 'sourceEnd'), item(s, 'sourceStart')) as PyVal)) as PyNum;
  const frames = roundInt(mul(duration, fps));
  const S = (s: PyDict, k: string) => item(s, k);
  // 画面：保留窗口内的帧，时间戳加上本段的平移量（粗剪起点 − 原片起点），窗口外的丢掉
  const keep = segs.map((s) => `gte(t,${fmtF(S(s, 'sourceStart'), 6)})*lt(t,${fmtF(S(s, 'sourceEnd'), 6)})`).join('+');
  const shift = segs
    .map((s) => `gte(T,${fmtF(S(s, 'sourceStart'), 6)})*lt(T,${fmtF(S(s, 'sourceEnd'), 6)})*(${fmtF(sub(S(s, 'timelineStart'), S(s, 'sourceStart')), 6)})`)
    .join('+');
  const graph = [`[0:v:0]select='${keep}',setpts='(T+${shift})/TB'[v]`];
  // 声音：逐段裁切再拼接
  graph.push(`[0:a:0]asplit=${segs.length}` + segs.map((_, i) => `[s${i}]`).join(''));
  segs.forEach((s, i) => {
    graph.push(`[s${i}]atrim=start=${fmtF(S(s, 'sourceStart'), 6)}:end=${fmtF(S(s, 'sourceEnd'), 6)},asetpts=PTS-STARTPTS[a${i}]`);
  });
  graph.push(segs.map((_, i) => `[a${i}]`).join('') + `concat=n=${segs.length}:v=0:a=1[a]`);
  const out = pathStr(outArg);
  try {
    mkdirSync(fsPath(deps.cwd, pathParent(out)), { recursive: true });
  } catch (err) {
    throw osError(err, pathParent(out));
  }
  // 滤镜图直接作参数（几百段也只有几十 KB）；-filter_complex_script 在 FFmpeg 8 起没有了
  const cmd = ['ffmpeg', '-y', '-v', 'error', '-i', source, '-filter_complex', graph.join(';'),
    '-map', '[v]', '-map', '[a]', '-fps_mode', 'cfr', '-r', fpsText(fps), '-frames:v', frames.toString(),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', crf.toString(), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', fmtF(duration, 6), out];
  const r = await deps.exec(cmd);
  if (r.code || !isFile(deps.cwd, out)) throw new Exit(`ffmpeg 失败：${tail(strip(r.stderr), 400)}`);
  const message = await verify(deps, out, duration, fps, frames, segs.length);
  return { message, out, segments: segs.length, duration: roundTo(toNumber(duration), 3), frames: Number(frames), fps: toNumber(fps) };
}

/** Path(job) / x：x 不是 str 时 Python 报 TypeError。 */
function joinable(v: PyVal): string {
  if (typeof v !== 'string') throw new PyCrash('TypeError', `expected str, bytes or os.PathLike object, not ${typeName(v)}`);
  return v;
}

/** verify：核对画面帧数、画面和声音时长。 */
export async function verify(deps: Deps, out: string, duration: PyNum, fps: PyNum, frames: bigint, count: number): Promise<string> {
  const got = await deps.exec(['ffprobe', '-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', out]);
  const lines = splitlines(strip(got.stdout));
  const firstLine = lines.length ? lines[0] : '0';
  const nframes = parseIntStr(firstLine || '0');
  const streams = await probe(deps, out);
  const dur = new Map<string, PyVal>();
  for (const s of streams) {
    const d = dget(s, 'duration');
    dur.set(hashKey(item(s, 'codec_type')), toFloat(truthy(d) ? d : 0n));
  }
  const tolerance = truediv(1.5, fps);
  const video = dur.has('svideo') ? (dur.get('svideo') as PyNum) : 0n;
  const audio = dur.has('saudio') ? (dur.get('saudio') as PyNum) : 0n;
  const problems: string[] = [];
  if (gt(abs(sub(nframes, frames)), 1n)) problems.push(`画面 ${nframes} 帧，计划 ${frames} 帧`);
  if (gt(abs(sub(video, duration)), tolerance)) problems.push(`画面 ${fmtF(video, 3)} 秒，计划 ${fmtF(duration, 3)} 秒`);
  if (gt(abs(sub(audio, duration)), 0.05)) problems.push(`声音 ${fmtF(audio, 3)} 秒，计划 ${fmtF(duration, 3)} 秒`);
  if (problems.length) throw new Exit(`${out} 和计划对不上（文件留着当证据）：` + problems.join('；'));
  return `${out}：${count} 段，${fmtF(duration, 2)} 秒，${nframes} 帧 @ ${fpsText(fps)} fps，画面声音时长一致`;
}
