// vc cut plan：按 words.json 和 cuts.json 建粗剪任务（快速模式，不经人工复核）。
// 照 talking_cut.py 的 plan_cut／transcript_of／plan 逐行改写，规则见那个文件头；产物和打印的文字一字不差。
import { mkdirSync, statSync } from 'node:fs';
import { Exit, load, type Deps } from './common.ts';
import {
  add,
  copyFile,
  dget,
  fmax,
  fmin,
  fmtF,
  fsPath,
  fsum,
  hashKey,
  isFile,
  isoSeconds8,
  item,
  iter,
  joinStr,
  jsonDumps,
  jsonLoads,
  lt,
  osError,
  pathJoin,
  pathName,
  pathStr,
  PyCrash,
  relpath,
  repr,
  resolvePath,
  roundInt,
  roundTo,
  str,
  strip,
  tail,
  toFloat,
  truediv,
  truthy,
  writeText,
  type Dumpable,
  type PyDict,
  type PyVal,
} from './py.ts';

export const MAX_PAUSE_MS = 300; // 句中停顿最长保留多少毫秒
export const EDGE_PAD_MS = 120; // 剪切点两侧、整片首尾最多留多少毫秒静音
export const MIN_CUT = 0.07; // 压停顿时省不到约两帧就不剪：省不了时间，却多一个跳切
export const EPS = 0.0005; // 时间比较的容差（秒）；输出时间都取到毫秒
const HOLE_MIN = 0.02; // words.json 没覆盖、又短于这个的缝隙算进前一项，不单独当“没转出字的声音”
const SENTENCE_END = new Set(Array.from('。？！?!；;…'));

/** round(float(t) + 0.0, 3)。 */
export const r3 = (t: number) => roundTo(t + 0, 3);

function paramMs(cuts: PyDict, key: string, dflt: number): number {
  const value = dget(cuts, key, BigInt(dflt));
  if (value === null) return dflt / 1000;
  if (typeof value === 'boolean' || (typeof value !== 'bigint' && typeof value !== 'number') || lt(value, 0n)) {
    throw new Exit(`cuts.json 的 ${key} 要写非负的毫秒数，现在是 ${repr(value)}`);
  }
  return truediv(value, 1000n);
}

/** cuts.get(key) or []。 */
const orEmpty = (v: PyVal) => (truthy(v) ? v : []);

/** cutWordIds 和 cutSpans 合成要删的编号集合；编号不认识、区间写反都直接报错，免得删错了还以为删对了。 */
function cutSet(items: PyDict[], byId: Map<string, number>, cuts: PyDict): Set<string> {
  const out = new Set<string>();
  const unknown: PyVal[] = [];
  for (const wid of iter(orEmpty(dget(cuts, 'cutWordIds')))) {
    const k = hashKey(wid);
    if (byId.has(k)) out.add(k);
    else unknown.push(wid);
  }
  for (const span of iter(orEmpty(dget(cuts, 'cutSpans')))) {
    const a = dget(span, 'from');
    const b = dget(span, 'to');
    const missing = [a, b].filter((x) => !byId.has(hashKey(x)));
    if (missing.length) {
      unknown.push(...missing);
      continue;
    }
    const i = byId.get(hashKey(a))!;
    const j = byId.get(hashKey(b))!;
    if (i > j) throw new Exit(`cuts.json 的 cutSpans：${str(a)} 在 ${str(b)} 后面，from 要写靠前的那个`);
    for (let k = i; k <= j; k++) out.add(hashKey(items[k].get('id')));
  }
  if (unknown.length) throw new Exit('cuts.json 里这些编号 words.json 里没有：' + unknown.slice(0, 20).map(str).join('、'));
  return out;
}

function correctionsOf(byId: Map<string, number>, items: PyDict[], cuts: PyDict): Map<string, PyDict> {
  const fixes = new Map<string, PyDict>();
  for (const fix of iter(orEmpty(dget(cuts, 'corrections')))) {
    const wid = dget(fix, 'wordId');
    const k = hashKey(wid);
    if (!byId.has(k)) throw new Exit(`cuts.json 的 corrections：${repr(wid)} 不在 words.json 里`);
    if (truthy(dget(items[byId.get(k)!], 'isGap'))) throw new Exit(`cuts.json 的 corrections：${str(wid)} 是停顿项，不能改字`);
    if (typeof dget(fix, 'text') !== 'string') throw new Exit(`cuts.json 的 corrections：${str(wid)} 要给 text（字符串，可以是空串）`);
    fixes.set(k, fix as PyDict);
  }
  return fixes;
}

type Kind = 'K' | 'C' | 'G' | 'H';
type Role = 'cut' | 'pause' | 'edge';
type Piece = { kind: Kind; start: number; end: number; id?: PyVal; keep?: boolean; role?: Role };

export type Stats = {
  sourceDuration: number;
  duration: number;
  segments: bigint;
  cutWords: bigint;
  cutSeconds: number;
  pauses: bigint;
  pauseSeconds: number;
  edgeSeconds: number;
  removedSeconds: number;
  keptSounds: bigint;
  keptSoundSeconds: number;
};

export type PlanResult = {
  items: PyDict[];
  fixes: Map<string, PyDict>;
  keeps: [number, number][];
  removed: [number, number][];
  cutWordIds: PyVal[];
  stats: Stats;
  text: string;
};

/** plan_cut：纯计算，不读写文件。返回保留区间、删掉的区间、删词编号、统计和删后全文。 */
export function planCut(words: PyVal, cuts: PyVal, duration: number): PlanResult {
  if (!Array.isArray(words)) throw new Exit('words.json 要是逐词列表（teardown.py 的产物）');
  if (!(cuts instanceof Map)) throw new Exit('cuts.json 要是一个 JSON 对象');
  let maxPause = paramMs(cuts, 'maxPauseMs', MAX_PAUSE_MS);
  let edge = paramMs(cuts, 'edgePadMs', EDGE_PAD_MS);
  const tighten = dget(cuts, 'tighten', true);
  if (typeof tighten !== 'boolean') throw new Exit(`cuts.json 的 tighten 只能写 true 或 false，现在是 ${repr(tighten)}`);
  if (!tighten) maxPause = edge = Infinity; // 剪好的片子：停顿、片头片尾一律不动
  const candidates = words.filter((w): w is PyDict => w instanceof Map && truthy(w.get('id')));
  const keyed = candidates.map((w) => ({ w, s: toFloat(item(w, 'start')), e: toFloat(item(w, 'end')) }));
  keyed.sort((x, y) => (x.s < y.s ? -1 : x.s > y.s ? 1 : x.e < y.e ? -1 : x.e > y.e ? 1 : 0));
  const items = keyed.map((k) => k.w);
  const byId = new Map<string, number>();
  items.forEach((w, i) => byId.set(hashKey(w.get('id')), i));
  const cut = cutSet(items, byId, cuts);
  const fixes = correctionsOf(byId, items, cuts);
  const idOf = (w: PyDict) => item(w, 'id');

  // 时间轴切成连续的块：K 保留的词、C 删掉的项、G 停顿、H 没转出字的声音
  const pieces: Piece[] = [];
  let cursor = 0.0;
  for (const w of items) {
    let s = fmax(0.0, toFloat(item(w, 'start')));
    const e = fmin(duration, toFloat(item(w, 'end')));
    s = fmax(s, cursor); // 和前一项重叠时以前一项为准
    if (e - s <= EPS) continue;
    if (s - cursor > HOLE_MIN) pieces.push({ kind: 'H', start: cursor, end: s });
    else if (pieces.length) pieces[pieces.length - 1].end = s;
    else s = 0.0;
    const kind: Kind = cut.has(hashKey(idOf(w))) ? 'C' : truthy(w.get('isGap')) ? 'G' : 'K';
    pieces.push({ kind, start: s, end: e, id: idOf(w) });
    cursor = e;
  }
  if (duration - cursor > HOLE_MIN) pieces.push({ kind: 'H', start: cursor, end: duration });
  else if (pieces.length) pieces[pieces.length - 1].end = duration;
  if (!pieces.some((p) => p.kind === 'K')) throw new Exit('按 cuts.json 删完一个词都不剩了，检查 cutWordIds 和 cutSpans');

  // 没转出字的声音：往前往后跳过停顿和这类声音，碰到的都是保留的词才留（不收紧时片头片尾的也留）
  const left: (Kind | null)[] = [];
  let seen: Kind | null = null;
  for (const p of pieces) {
    left.push(seen);
    if (p.kind === 'K' || p.kind === 'C') seen = p.kind;
  }
  const right: (Kind | null)[] = new Array(pieces.length).fill(null);
  seen = null;
  for (let i = pieces.length - 1; i >= 0; i--) {
    right[i] = seen;
    if (pieces[i].kind === 'K' || pieces[i].kind === 'C') seen = pieces[i].kind;
  }
  const keptSide = (side: Kind | null) => side === 'K' || (side === null && !tighten);
  pieces.forEach((p, i) => {
    p.keep = p.kind === 'K' || (p.kind === 'H' && keptSide(left[i]) && keptSide(right[i]));
  });

  const keptAt = pieces.flatMap((p, i) => (p.kind === 'K' ? [i] : []));
  const first = keptAt[0];
  const last = keptAt[keptAt.length - 1];
  const keeps: [number, number][] = [];
  let pauses = 0;
  let i = 0;
  while (i < pieces.length) {
    const p = pieces[i];
    if (p.kind !== 'G') {
      if (p.keep) keeps.push([p.start, p.end]);
      p.role = p.kind === 'C' ? 'cut' : i < first || i > last ? 'edge' : 'cut';
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < pieces.length && pieces[j + 1].kind === 'G') j += 1;
    const a = pieces[i].start;
    const b = pieces[j].end;
    const before = i > 0 && Boolean(pieces[i - 1].keep);
    const after = j + 1 < pieces.length && Boolean(pieces[j + 1].keep);
    const role: Role = i < first || j > last ? 'edge' : before && after ? 'pause' : 'cut';
    if (before && after) {
      if (b - a > maxPause + MIN_CUT) {
        // 句中长停顿：从中间剪，前后各留一半
        keeps.push([a, a + maxPause / 2], [b - maxPause / 2, b]);
        pauses += 1;
      } else keeps.push([a, b]);
    } else if (before) {
      keeps.push([a, a + fmin(edge, b - a)]); // 后面是删掉的内容或片尾
    } else if (after) {
      keeps.push([b - fmin(edge, b - a), b]); // 前面是删掉的内容或片头
    }
    for (let k = i; k <= j; k++) pieces[k].role = role;
    i = j + 1;
  }

  const rounded = keeps.map(([a, b]) => [r3(a), r3(b)] as [number, number]);
  rounded.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
  const merged: [number, number][] = [];
  for (const [a, b] of rounded) {
    if (b - a <= EPS) continue;
    const top = merged[merged.length - 1];
    if (top && a <= top[1] + EPS) top[1] = fmax(top[1], b);
    else merged.push([a, b]);
  }
  const removed: [number, number][] = [];
  cursor = 0.0;
  for (const [a, b] of merged) {
    if (a - cursor > EPS) removed.push([r3(cursor), a]);
    cursor = b;
  }
  if (r3(duration) - cursor > EPS) removed.push([cursor, r3(duration)]);

  const overlap = (a: number, b: number, spans: [number, number][]) => fsum(spans.map(([x, y]) => fmax(0.0, fmin(b, y) - fmax(a, x))));
  const overlaps = (w: PyDict) => overlap(toFloat(item(w, 'start')), toFloat(item(w, 'end')), removed) > EPS;
  const ids = items.filter((w) => cut.has(hashKey(idOf(w))) || (truthy(w.get('isGap')) && overlaps(w))).map(idOf);
  const keptTotal = fsum(merged.map(([a, b]) => b - a));
  const gone: Record<Role, number> = { cut: 0.0, pause: 0.0, edge: 0.0 };
  for (const p of pieces) gone[p.role!] += overlap(p.start, p.end, removed);
  const holes = pieces.filter((p) => p.kind === 'H' && p.keep);
  const stats: Stats = {
    sourceDuration: r3(duration),
    duration: r3(keptTotal),
    segments: BigInt(merged.length),
    cutWords: BigInt(items.filter((w) => cut.has(hashKey(idOf(w))) && !truthy(w.get('isGap'))).length),
    cutSeconds: r3(gone.cut),
    pauses: BigInt(pauses),
    pauseSeconds: r3(gone.pause),
    edgeSeconds: r3(gone.edge),
    removedSeconds: r3(duration - keptTotal),
    keptSounds: BigInt(holes.length),
    keptSoundSeconds: r3(fsum(holes.map((p) => p.end - p.start))),
  };

  // 删后全文：两个保留的词之间有删掉的东西就标 ‖，方便按播放顺序读一遍
  const parts: PyVal[] = [];
  let cutBetween = false;
  let started = false;
  for (const p of pieces) {
    if (p.kind === 'C') cutBetween = true;
    else if (p.kind === 'K') {
      const w = items[byId.get(hashKey(p.id))!];
      const fix: PyDict = fixes.get(hashKey(p.id)) ?? new Map();
      const text = add(dget(fix, 'text', dget(w, 'text', '')), dget(fix, 'punctuation', dget(w, 'punctuation', '')));
      if (started && cutBetween) parts.push(' ‖ ');
      parts.push(text);
      started = true;
      cutBetween = false;
    }
  }
  return { items, fixes, keeps: merged.map(([a, b]) => [a, b]), removed, cutWordIds: ids, stats, text: joinStr('', parts) };
}

/** set(punct or '') & SENTENCE_END。 */
function endsSentence(punct: PyVal): boolean {
  let hit = false;
  for (const x of iter(truthy(punct) ? punct : '')) {
    hashKey(x);
    if (typeof x === 'string' && SENTENCE_END.has(x)) hit = true;
  }
  return hit;
}

/** transcript.json：cues → words（格式沿用原来对接成峰剪辑时的）；句末标点后、停顿后的词另起一条 cue。改字只改 text 和标点。 */
export function transcriptOf(items: PyDict[], fixes: Map<string, PyDict>): PyDict {
  const cues: PyDict[] = [];
  let current: PyDict[] = [];
  const flush = () => {
    if (current.length) {
      cues.push(
        new Map<string, PyVal>([
          ['id', `cue-${String(cues.length + 1).padStart(4, '0')}`],
          ['start', current[0].get('start') as PyVal],
          ['end', current[current.length - 1].get('end') as PyVal],
          ['words', [...current]],
        ]),
      );
      current = [];
    }
  };
  for (const w of items) {
    const entry: PyDict = new Map<string, PyVal>([
      ['id', item(w, 'id')],
      ['text', dget(w, 'text', '')],
      ['start', toFloat(item(w, 'start'))],
      ['end', toFloat(item(w, 'end'))],
      ['isGap', truthy(dget(w, 'isGap'))],
    ]);
    let punct = dget(w, 'punctuation');
    const fix = fixes.get(hashKey(item(w, 'id')));
    if (fix && truthy(fix)) {
      entry.set('text', item(fix, 'text'));
      punct = dget(fix, 'punctuation', punct);
    }
    if (truthy(punct)) entry.set('punctuation', punct);
    if (!entry.get('isGap') && current.length && current[current.length - 1].get('isGap')) flush();
    current.push(entry);
    if (!entry.get('isGap') && endsSentence(punct)) flush();
  }
  flush();
  return new Map<string, PyVal>([
    ['schemaVersion', 1n],
    ['cues', cues],
  ]);
}

/** media_duration：原片可剪的长度，画面和声音都有时取短的那条。 */
async function mediaDuration(deps: Deps, path: string): Promise<number> {
  const out = await deps.exec(['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration', '-of', 'json', path]);
  if (out.code) throw new Exit(`ffprobe 读不了 ${path}：${tail(strip(out.stderr), 200)}`);
  const data = jsonLoads(out.stdout || '{}');
  const streams = iter(dget(data, 'streams', []));
  const codec = (s: PyVal) => dget(s, 'codec_type');
  if (!streams.some((s) => codec(s) === 'video')) throw new Exit(`${path} 里没有画面；粗剪要视频原片`);
  if (!streams.some((s) => codec(s) === 'audio')) throw new Exit(`${path} 里没有声音；口播粗剪要带声音的原片`);
  const fmtDur = dget(dget(data, 'format', new Map()), 'duration');
  const fmt = toFloat(truthy(fmtDur) ? fmtDur : 0n);
  const lengths: number[] = [];
  for (const s of streams) {
    const c = codec(s);
    if (c !== 'video' && c !== 'audio') continue;
    const d = dget(s, 'duration');
    if (toFloat(truthy(d) ? d : 0n) > 0) lengths.push(toFloat(item(s, 'duration')));
  }
  return lengths.length ? lengths.reduce((m, x) => fmin(m, x)) : fmt;
}

/** write_json：indent=1、不转义中文、末尾换行。 */
export function writeJson(deps: Deps, path: string, data: Dumpable): void {
  writeText(deps.cwd, path, jsonDumps(data, 1) + '\n');
}

function posixRel(deps: Deps, target: string, base: string): string {
  return pathStr(relpath(resolvePath(deps.cwd, target), resolvePath(deps.cwd, base)));
}

/** Path(job).mkdir(parents=True, exist_ok=True)。 */
function mkdirs(deps: Deps, job: string): void {
  try {
    mkdirSync(fsPath(deps.cwd, job), { recursive: true });
  } catch (err) {
    throw osError(err, job);
  }
  if (!statSync(fsPath(deps.cwd, job)).isDirectory()) throw new PyCrash('FileExistsError', `[Errno 17] File exists: ${repr(job)}`);
}

export type PlanOutput = { message: string; job: string; stats: Stats; stale: string[] };

/**
 * plan：写 project.json、transcript.json、cut-selection.json、edit-list.json；duration 给了就不用 ffprobe（测试用）。
 * jobArg、videoArg、wordsPath、cutsArg 是命令行上原样的字符串。
 */
export async function plan(deps: Deps, jobArg: string, videoArg: string, wordsPath: string, cutsArg: string | null, duration?: PyVal): Promise<PlanOutput> {
  const job = pathStr(jobArg);
  const video = pathStr(videoArg);
  const cutsPath = cutsArg ? pathStr(cutsArg) : pathJoin(job, 'cuts.json');
  if (!isFile(deps.cwd, video)) throw new Exit(`找不到原片 ${video}`);
  if (!isFile(deps.cwd, cutsPath)) throw new Exit(`找不到删词决定 ${cutsPath}；没有要删的也写一个 {"cutWordIds": []}`);
  if (duration === undefined) {
    if (!deps.which('ffprobe')) throw new Exit('缺少 ffprobe（brew install ffmpeg）');
    duration = await mediaDuration(deps, video);
  }
  const cuts = load(deps, cutsPath);
  const result = planCut(load(deps, pathStr(wordsPath), wordsPath), cuts, toFloat(duration));
  const dur = toFloat(duration);
  mkdirs(deps, job);
  const jobCuts = pathJoin(job, 'cuts.json');
  if (resolvePath(deps.cwd, cutsPath) !== resolvePath(deps.cwd, jobCuts)) copyFile(deps.cwd, cutsPath, jobCuts); // 删词决定和任务放在一起，日后能查为什么这么剪
  const stamp = isoSeconds8(deps.now());
  const source = posixRel(deps, video, job);
  const old = pathJoin(job, 'project.json');
  const prev = isFile(deps.cwd, old) ? dget(load(deps, old), 'createdAt') : null;
  const created = truthy(prev) ? prev : stamp;
  const name = pathName(resolvePath(deps.cwd, job));
  const cutsParams = cuts as PyDict;
  writeJson(deps, pathJoin(job, 'project.json'), {
    schemaVersion: 1n,
    jobId: name,
    title: name,
    status: 'auto_cut',
    inputVideo: source,
    source: { path: source, duration: r3(dur) },
    generator: 'talking_cut.py plan',
    createdAt: created,
    updatedAt: stamp,
    artifacts: {
      words: posixRel(deps, pathStr(wordsPath), job),
      cuts: 'cuts.json',
      transcript: 'transcript.json',
      cutSelection: 'cut-selection.json',
      editList: 'edit-list.json',
    },
  });
  writeJson(deps, pathJoin(job, 'transcript.json'), transcriptOf(result.items, result.fixes));
  writeJson(deps, pathJoin(job, 'cut-selection.json'), {
    schemaVersion: 3n,
    cutWordIds: result.cutWordIds,
    cutRanges: result.removed.map(([a, b]) => ({ start: a, end: b })),
    reasons: orEmpty(dget(cutsParams, 'reasons')),
    cutSpans: orEmpty(dget(cutsParams, 'cutSpans')),
    params: {
      maxPauseMs: roundInt(paramMs(cutsParams, 'maxPauseMs', MAX_PAUSE_MS) * 1000),
      edgePadMs: roundInt(paramMs(cutsParams, 'edgePadMs', EDGE_PAD_MS) * 1000),
      tighten: dget(cutsParams, 'tighten', true),
    },
    generator: 'talking_cut.py plan',
    updatedAt: stamp,
  });
  const segments: Dumpable[] = [];
  let timeline = 0.0;
  result.keeps.forEach(([a, b], n) => {
    segments.push({
      id: `a-roll-${String(n + 1).padStart(4, '0')}`,
      source,
      sourceStart: a,
      sourceEnd: b,
      timelineStart: r3(timeline),
      trackId: 'a-roll',
      playbackRate: 1n,
    });
    timeline += b - a;
  });
  const st = result.stats;
  writeJson(deps, pathJoin(job, 'edit-list.json'), {
    schemaVersion: 1n,
    projectId: name,
    sourceDuration: st.sourceDuration,
    mode: 'auto-cut',
    duration: st.duration,
    segments,
  });
  const stale = [pathJoin(job, 'a-roll.mp4'), pathJoin(job, 'captions.json')].filter((p) => isFile(deps.cwd, p)).map(pathName);
  const lines = [
    `${job}：原片 ${fmtF(st.sourceDuration, 2)} 秒 → 粗剪 ${fmtF(st.duration, 2)} 秒，${st.segments} 段`,
    `删词 ${st.cutWords} 个，连同前后多余的静音去掉 ${fmtF(st.cutSeconds, 2)} 秒；` +
      `压停顿 ${st.pauses} 处，去掉 ${fmtF(st.pauseSeconds, 2)} 秒；片头片尾去掉 ${fmtF(st.edgeSeconds, 2)} 秒`,
    `句中没转出字的声音（呼吸、咳嗽或漏转的字）保留 ${st.keptSounds} 处，共 ${fmtF(st.keptSoundSeconds, 2)} 秒`,
    '删后全文（‖ 是剪掉内容的地方，按播放顺序读一遍，读不通就改 cuts.json 重跑）：',
    result.text,
  ];
  if (stale.length) lines.push(`${stale.join('、')} 是上一次的，已过期：接着重跑 render 和 captions`);
  return { message: lines.join('\n'), job, stats: st, stale };
}

