// teardown 的纯函数部分，和 teardown.py 一一对应：逐词（words）、分句（clauses）、统计（stats）、采样时间、DTW 预设、
// ffmpeg／ffprobe 输出解析、evidence.md。数值、舍入、排序、字符串处理都按 Python 的语义写（见 py.ts），
// 对比测试拿 teardown.py 的输出逐字节比（test/parity/teardown/gen_golden.py）。
import {
  asStr,
  dget,
  ditem,
  firstChar,
  floatDivmod,
  formatFixed,
  formatInt,
  intDivmod,
  isDict,
  isPyNum,
  isPySpace,
  iter,
  lastChar,
  pathName,
  PyError,
  pyFloat,
  pyLoads,
  pyMax,
  pyMaxOf,
  pyMin,
  pyMinOf,
  pyRound,
  pyRoundAny,
  pyRoundInt,
  pyRstrip,
  pySplitlines,
  pyStr,
  pyStrip,
  pyTypeName,
  seEncode,
  toFloat,
  utf8Replace,
  utf8Strict,
  type PyDict,
  type PyNum,
  type PyValue,
} from './py.ts';

export const ZH_PROMPT = '以下是普通话的句子，使用简体中文。';
export const GAP = 6;
export const WEAK_FLOOR = 0.08;
export const CLAUSE_PUNCT = '，,。？?！!；;：:…';
export const CLAUSE_GAP_MS = 600;
export const WORD_PUNCT = CLAUSE_PUNCT + '、."\'“”‘’《》「」『』（）()—';
const CLAUSE_SET = new Set(CLAUSE_PUNCT);
const WORD_SET = new Set(WORD_PUNCT);
/** 英文、数字被 whisper 切成几段（Chat、GPT；3、.、5）时拼回一个词；字符集同成峰剪辑的分词。 */
const ASCII_WORD = /^[A-Za-z0-9+.#_-]$/;
/** 停顿项：超过 0.1 秒才记，每项不超过 1 秒，同成峰剪辑云端转写。 */
export const GAP_MIN = 0.1;
export const GAP_CHUNK = 1.0;
/** silencedetect 默认阈值（Python 里是 int -35，写进说明时是“-35”）和最短静音。 */
export const SILENCE_DB = -35n;
export const SILENCE_MIN = 0.12;
/** 每段静音两侧各让给说话 0.04 秒，留住字尾和起音。 */
export const SILENCE_PAD = 0.04;
/** 静音离片段头尾不到 0.05 秒就算到头尾。 */
export const EDGE_SNAP = 0.05;
/** 每个词至少这么长。 */
export const WORD_MIN = 0.04;
/** DTW 时间比实际起音晚约 0.15 秒，词与词的分界放在下一个词的 DTW 时间前 0.12 秒。 */
export const DTW_LAG = 0.12;
/** 模型文件名 → whisper-cli -dtw 预设；长的写在前面，先匹配 large-v3-turbo 再匹配 large-v3。 */
export const DTW_PRESETS: [string, string][] = [
  ['large-v3-turbo', 'large.v3.turbo'], ['large-v3', 'large.v3'], ['large-v2', 'large.v2'], ['large-v1', 'large.v1'],
  ['medium.en', 'medium.en'], ['medium', 'medium'], ['small.en', 'small.en'], ['small', 'small'],
  ['base.en', 'base.en'], ['base', 'base'], ['tiny.en', 'tiny.en'], ['tiny', 'tiny'],
];
/** --transcribe-only 因缺 whisper-cli 或模型没转写时的退出码。 */
export const SKIPPED = 3;

export type Pair = [number, number];
export type Seg = { from: number; to: number; text: string };
export type Frame = { time: number; cut: boolean; file: string };
export type Sheet = { file: string; frames: Frame[] };
export type Meta = { duration: number; width: PyValue; height: PyValue; fps: number | null; has_video: boolean; has_audio: boolean };
export type Info = {
  source: string;
  generated_at: string;
  meta: Meta;
  start: number;
  end: number;
  interval: number;
  threshold: number;
  cols: bigint;
  cuts: Pair[];
  weak_changes: Pair[];
  frames: Frame[];
  sheets: Sheet[];
  transcript: Seg[] | null;
  transcript_note: string;
  stats: PyDict;
};

/** 00:00.0（分:秒，秒保留一位）。 */
export function fmt(t: number): string {
  const [m, s] = floatDivmod(pyMax(t, 0.0), 60);
  return `${formatInt(Math.trunc(m), 2)}:${formatFixed(s, 1, 4)}`;
}

/** Python 的元组比较（两个 float）。 */
const pairCmp = (a: Pair, b: Pair) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] < b[1] ? -1 : b[1] < a[1] ? 1 : 0);

/** 按 key 稳定升序（Python 的 sorted(key=...) 只用 <）。 */
function sortBy<T>(items: T[], key: (x: T) => number): T[] {
  return items.slice().sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return x < y ? -1 : y < x ? 1 : 0;
  });
}

/** detect_changes 里解析 ffmpeg 输出的部分：返回 (切镜, 弱变化候选)。 */
export function parseSceneScores(stderr: string, threshold: number, start: number, end: number): { cuts: Pair[]; weak: Pair[] } {
  const points: Pair[] = [];
  let pending: number | null = null;
  for (const line of pySplitlines(stderr)) {
    let m = /pts_time:([\p{Nd}.]+)/u.exec(line);
    if (m) {
      pending = pyFloat(m[1]);
      continue;
    }
    m = /lavfi\.scene_score=([\p{Nd}.]+)/u.exec(line);
    if (m && pending !== null) {
      if (start < pending && pending < end) points.push([pyRound(pending, 3), pyRound(pyFloat(m[1]), 3)]);
      pending = null;
    }
  }
  const cuts = points.filter((p) => p[1] > threshold);
  const weak = sortBy(points.filter((p) => p[1] <= threshold), (p) => -p[1]).slice(0, 10).sort(pairCmp);
  return { cuts, weak };
}

/** 等间隔采样加每个切镜后的首帧；离切镜太近的等间隔帧去掉。 */
export function sampleTimes(start: number, end: number, interval: number, cuts: Pair[], fps: number | null): [number, boolean][] {
  const lead = fps !== null && fps !== 0 ? 2 / fps : 0.08;
  const cutTimes = cuts.map(([c]) => pyRound(pyMin(c + lead, end - 0.05), 3));
  const near = pyMin(0.25, interval / 3);
  const grid: number[] = [];
  let t = start;
  while (t < end - 0.05) {
    if (cutTimes.every((c) => Math.abs(t - c) > near)) grid.push(pyRound(t, 3));
    t += interval;
  }
  const marks: [number, boolean][] = [...grid.map((x): [number, boolean] => [x, false]), ...cutTimes.map((x): [number, boolean] => [x, true])];
  marks.sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : Number(a[1]) - Number(b[1])));
  return marks.filter((m, i) => i === 0 || m[0] !== marks[i - 1][0] || m[1] !== marks[i - 1][1]);
}

/** 按模型文件名找 -dtw 预设，认不出返回 null（这时不用 DTW，词时间退回 token 偏移）。 */
export function dtwPreset(model: string): string | null {
  let name = pathName(model).toLowerCase();
  if (name.startsWith('ggml-')) name = name.slice(5);
  for (const [key, preset] of DTW_PRESETS) if (name.startsWith(key)) return preset;
  return null;
}

/** ffmpeg silencedetect 的输出 → 相对 wav 开头的 [(起, 止)]。 */
export function parseSilence(stderr: string, span: number): Pair[] {
  const spans: Pair[] = [];
  let begin: number | null = null;
  for (const line of pySplitlines(stderr)) {
    const m = /silence_(start|end): (-?[\p{Nd}.]+)/u.exec(line);
    if (!m) continue;
    const t = pyMax(0.0, pyFloat(m[2]));
    if (m[1] === 'start') begin = t;
    else if (begin !== null) {
      spans.push([begin, pyMin(t, span)]);
      begin = null;
    }
  }
  if (begin !== null) spans.push([begin, span]);
  return spans;
}

/** float(x)：x 可以是 str、int、float、bool。 */
function floatOf(v: PyValue): number {
  if (typeof v === 'string') return pyFloat(v);
  if (isPyNum(v)) return toFloat(v);
  throw new PyError('TypeError', `float() argument must be a string or a number, not '${pyTypeName(v)}'`);
}

/** probe() 里解析 ffprobe JSON 的部分。 */
export function parseProbe(stdout: string): Meta {
  const data = pyLoads(stdout);
  const streams = iter(ditem(data, 'streams'));
  const found = streams.find((s) => dget(s, 'codec_type') === 'video');
  const video: PyDict = found !== undefined && isDict(found) && Object.keys(found).length ? found : {};
  const rate = dget(video, 'avg_frame_rate', '0/1');
  if (typeof rate !== 'string') throw new PyError('AttributeError', `'${pyTypeName(rate)}' object has no attribute 'partition'`);
  const slash = rate.indexOf('/');
  const num = slash < 0 ? rate : rate.slice(0, slash);
  const den = slash < 0 ? '' : rate.slice(slash + 1);
  let fps: number | null = null;
  if (den) {
    const d = pyFloat(den);
    if (d !== 0) fps = pyRound(pyFloat(num) / d, 3);
  }
  return {
    duration: floatOf(ditem(ditem(data, 'format'), 'duration')),
    width: dget(video, 'width'),
    height: dget(video, 'height'),
    fps,
    has_video: Object.keys(video).length > 0,
    has_audio: streams.some((s) => dget(s, 'codec_type') === 'audio'),
  };
}

/** frame_size() 里解析 ffprobe JSON 的部分。 */
export function parseFrameSize(stdout: string): [PyValue, PyValue] {
  const streams = ditem(pyLoads(stdout), 'streams');
  if (!Array.isArray(streams) || !streams.length) throw new PyError('IndexError', 'list index out of range');
  return [ditem(streams[0], 'width'), ditem(streams[0], 'height')];
}

/** token 的文字按 surrogateescape 还原成字节；同一个 token 只编一次。 */
function tokenBytes(cache: Map<PyValue, Uint8Array>, toks: PyValue[], key: (t: PyValue) => string): Uint8Array {
  const parts = toks.map((t) => {
    let b = cache.get(t);
    if (!b) cache.set(t, (b = seEncode(key(t))));
    return b;
  });
  return parts.length === 1 ? parts[0] : Buffer.concat(parts);
}

/** "".join(...) 的元素必须是 str。 */
function joinItem(v: PyValue): string {
  if (typeof v !== 'string') throw new PyError('TypeError', `sequence item: expected str instance, ${pyTypeName(v)} found`);
  return v;
}

/** 把 whisper 的 token 时间拼成分句：遇到标点或超过 CLAUSE_GAP_MS 的停顿就断开。 */
export function clauses(data: PyValue, start: number): Seg[] {
  const segs: Seg[] = [];
  const buf: PyValue[] = [];
  const cache = new Map<PyValue, Uint8Array>();
  const flush = () => {
    if (!buf.length) return;
    const text = pyStrip(utf8Replace(tokenBytes(cache, buf, (t) => joinItem(ditem(t, 'text')))));
    if (pyStrip(text, CLAUSE_PUNCT + ' ')) {
      segs.push({
        from: pyRound(start + toFloat(ditem(ditem(buf[0], 'offsets'), 'from')) / 1000, 2),
        to: pyRound(start + toFloat(ditem(ditem(buf[buf.length - 1], 'offsets'), 'to')) / 1000, 2),
        text,
      });
    }
    buf.length = 0;
  };
  for (const seg of iter(dget(data, 'transcription', []))) {
    for (const tok of iter(dget(seg, 'tokens', []))) {
      const text = asStr(dget(tok, 'text', ''));
      if (text.startsWith('[_')) continue;
      if (buf.length) {
        const gap = numSubGt(ditem(ditem(tok, 'offsets'), 'from'), ditem(ditem(buf[buf.length - 1], 'offsets'), 'to'), CLAUSE_GAP_MS);
        if (gap) flush();
      }
      buf.push(tok);
      const body = pyStrip(text);
      if (body && CLAUSE_SET.has(lastChar(body))) flush();
    }
    flush();
  }
  return segs;
}

/** a - b > limit（int 和 float 都可能）。 */
function numSubGt(a: PyValue, b: PyValue, limit: number): boolean {
  if (!isPyNum(a) || !isPyNum(b)) throw new PyError('TypeError', `unsupported operand type(s) for -: '${pyTypeName(a)}' and '${pyTypeName(b)}'`);
  if (typeof a !== 'number' && typeof b !== 'number') return BigInt(a) - BigInt(b) > BigInt(limit);
  return toFloat(a) - toFloat(b) > limit;
}

/** x >= 0，x 是 int、float 或 bool。 */
const nonNegative = (x: PyNum) => (typeof x === 'number' ? x >= 0 : typeof x === 'bigint' ? x >= 0n : true);

type Pending = { text: string; tail: string; toks: PyValue[] };
type Item = { text: string; punctuation: string; anchor: number; dtw: number | null; confidence: PyValue };

/**
 * 把 whisper 的 token 整理成逐词列表，时间换算回原片秒数；静音记成停顿项。规则见 teardown.py 的 words()：
 * 跳过 [_BEG_] 这类特殊 token；半个字的 token 和后面的拼到能解码为止；只有标点的 token 记到前一个词的 punctuation；
 * 英文、数字的分段拼回一个词。时间：静音两侧各让出 SILENCE_PAD，超过 GAP_MIN 的记停顿项（每项不超过 GAP_CHUNK），
 * 其余是说话区段；词按 DTW 锚点分到区段里铺满。没有 silences 时不出停顿项。
 */
export function words(data: PyValue, start: number, end: number | null = null, silences: Pair[] | null = null): PyDict[] {
  const out: Pending[] = [];
  let pending: PyValue[] | null = null;
  const cache = new Map<PyValue, Uint8Array>();
  const textOf = (t: PyValue) => asStr(dget(t, 'text', ''));

  const add = (text: string, toks: PyValue[]) => {
    const body = pyStrip(text);
    if (!body) return;
    const prev = out.length ? out[out.length - 1] : null;
    if (prev && !prev.tail && !isPySpace(text.codePointAt(0)!) && ASCII_WORD.test(firstChar(body)) && ASCII_WORD.test(lastChar(prev.text))) {
      prev.text += body;
      prev.toks.push(...toks);
      return;
    }
    if ([...body].every((c) => WORD_SET.has(c))) {
      if (prev) prev.tail += body;
      return;
    }
    out.push({ text: body, tail: '', toks });
  };

  for (const seg of iter(dget(data, 'transcription', []))) {
    for (const tok of iter(dget(seg, 'tokens', []))) {
      if (textOf(tok).startsWith('[_')) continue;
      pending = pending ? [...pending, tok] : [tok];
      const text = utf8Strict(tokenBytes(cache, pending, textOf));
      if (text === null) continue;
      add(text, pending);
      pending = null;
    }
  }
  if (pending) add(utf8Replace(tokenBytes(cache, pending, textOf)), pending);

  const items: Item[] = [];
  let floor = start;
  for (const w of out) {
    const text = pyRstrip(w.text, WORD_PUNCT);
    if (!text) continue;
    const first = w.toks[0];
    const raw = dget(first, 't_dtw', -1n);
    // t_dtw 单位是 10 毫秒
    const dtw = isPyNum(raw) && nonNegative(raw) ? start + toFloat(raw) / 100 : null;
    const anchor = pyMax(floor, dtw !== null ? dtw : start + toFloat(ditem(ditem(first, 'offsets'), 'from')) / 1000);
    floor = anchor;
    const probs = w.toks.filter((t) => isPyNum(dget(t, 'p'))).map((t) => ditem(t, 'p') as PyNum);
    items.push({ text, punctuation: w.text.slice(text.length) + w.tail, anchor, dtw, confidence: probs.length ? pyRoundAny(pyMinOf(probs), 3) : null });
  }
  if (!items.length) return [];

  const finish = end !== null ? end : start + toFloat(pyMaxOf(out.flatMap((w) => w.toks.map((t) => ditem(ditem(t, 'offsets'), 'to'))))) / 1000;
  let quiet: Pair[] = [];
  for (const [sa, sb] of (silences ?? []).slice().sort(pairCmp)) {
    let a = sa - start <= EDGE_SNAP ? start : sa + SILENCE_PAD;
    let b = finish - sb <= EDGE_SNAP ? finish : sb - SILENCE_PAD;
    [a, b] = [pyRound(pyMax(a, start), 3), pyRound(pyMin(b, finish), 3)];
    // 按毫秒比，免得浮点误差把 0.1 秒算成停顿
    if (pyRound(b - a, 3) > GAP_MIN) quiet.push([a, b]);
  }
  let regions: Pair[] = [];
  let cursor = pyRound(start, 3);
  for (const [a, b] of quiet) {
    if (a > cursor) regions.push([cursor, a]);
    cursor = pyMax(cursor, b);
  }
  if (cursor < finish) regions.push([cursor, pyRound(finish, 3)]);
  if (!regions.length) {
    // 整段都检测成静音却转出了字：不出停顿项，什么都不让剪
    quiet = [];
    regions = [[pyRound(start, 3), pyRound(finish, 3)]];
  }

  const groups: Item[][] = regions.map(() => []);
  let ri = 0;
  for (const item of items) {
    while (ri < regions.length - 1 && item.anchor >= regions[ri][1]) ri++;
    groups[ri].push(item);
  }

  const result: PyDict[] = [];
  regions.forEach(([r0, r1], gi) => {
    const group = groups[gi];
    const k = group.length;
    if (!k) return;
    let bounds: number[];
    if (r1 - r0 < k * WORD_MIN) bounds = Array.from({ length: k + 1 }, (_, i) => r0 + ((r1 - r0) * i) / k);
    else {
      bounds = [r0];
      for (let i = 1; i < k; i++) {
        const lag = group[i].dtw !== null ? DTW_LAG : 0;
        const want = group[i].anchor - lag;
        bounds.push(pyMin(pyMax(want, bounds[bounds.length - 1] + WORD_MIN), r1 - (k - i) * WORD_MIN));
      }
      bounds.push(r1);
    }
    group.forEach((item, j) => {
      const a = pyRound(bounds[j], 3);
      const b = pyRound(bounds[j + 1], 3);
      const word: PyDict = { id: null, text: item.text, start: a, end: b };
      if (item.punctuation) word.punctuation = item.punctuation;
      const stamp = item.dtw !== null ? item.dtw : (a + b) / 2;
      const startMs = pyRoundInt(a * 1000);
      const endMs = pyRoundInt(b * 1000);
      const raised = startMs > pyRoundInt(stamp * 1000) ? startMs : pyRoundInt(stamp * 1000);
      word.startMs = startMs;
      word.endMs = endMs;
      word.timestampMs = endMs < raised ? endMs : raised;
      word.confidence = item.confidence;
      result.push(word);
    });
  });

  for (const [a, b] of quiet) {
    let c = a;
    while (c < b - 0.0005) {
      const next = pyRound(pyMin(c + GAP_CHUNK, b), 3);
      result.push({ id: null, text: '', start: c, end: next, isGap: true, startMs: pyRoundInt(c * 1000), endMs: pyRoundInt(next * 1000), timestampMs: null, confidence: null });
      c = next;
    }
  }
  const sorted = sortBy(result, (e) => e.start as number);
  // 词和停顿共用一个序号，w- 是词、g- 是停顿
  sorted.forEach((entry, n) => {
    entry.id = `${entry.isGap ? 'g' : 'w'}-${formatInt(n + 1, 6)}`;
  });
  return sorted;
}

export function textAt(segs: Seg[] | null, t: number): string {
  for (const s of segs ?? []) if (s.from <= t && t < s.to) return s.text;
  return '';
}

export function stats(start: number, end: number, cuts: Pair[], segs: Seg[] | null): PyDict {
  const bounds = [start, ...cuts.map((c) => c[0]), end];
  const shots: number[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) if (bounds[i + 1] - bounds[i] > 0) shots.push(bounds[i + 1] - bounds[i]);
  const span = end - start;
  const any = shots.length > 0;
  const result: PyDict = {
    shots: BigInt(shots.length),
    avg_shot: any ? pyRound(shots.reduce((s, x) => s + x, 0) / shots.length, 2) : null,
    min_shot: any ? pyRound(pyMinOf(shots), 2) : null,
    max_shot: any ? pyRound(pyMaxOf(shots), 2) : null,
    cuts_per_10s: span !== 0 ? pyRound((cuts.length / span) * 10, 2) : null,
  };
  if (segs && segs.length) {
    const chars = segs.reduce((n, s) => n + (s.text.match(/[\u4e00-\u9fffA-Za-z0-9]/gu)?.length ?? 0), 0);
    const voiced = segs.reduce((v, s) => v + (s.to - s.from), 0);
    result.speech_chars = BigInt(chars);
    result.speech_seconds = pyRound(voiced, 1);
    result.chars_per_second = voiced !== 0 ? pyRound(chars / voiced, 2) : null;
  }
  return result;
}

/** evidence.md 的全文。 */
export function markdown(info: Info): string {
  const m = info.meta;
  const st = info.stats;
  const segs = info.transcript;
  const name = pathName(info.source);
  const lines = [
    `# 拆解证据：${name}`,
    '',
    `生成 ${info.generated_at}，脚本 teardown.py。源文件 \`${info.source}\`。` + '本文件只整理证据：切镜点是画面差异检测，转写未经人工校对，拆解时逐条复核。',
    '',
    '## 基本信息',
    '',
    `- 时长 ${formatFixed(m.duration, 1)} 秒，${pyStr(m.width)}×${pyStr(m.height)}，${pyStr(m.fps)} fps，` +
      `${m.has_audio ? '有' : '无'}音轨；本次范围 ${fmt(info.start)}–${fmt(info.end)}。`,
    `- 切镜 ${info.cuts.length} 处（阈值 ${pyStr(info.threshold)}），${pyStr(st.shots)} 个镜头，` +
      `平均 ${pyStr(st.avg_shot)} 秒，最短 ${pyStr(st.min_shot)} 秒，最长 ${pyStr(st.max_shot)} 秒，` +
      `每 10 秒 ${pyStr(st.cuts_per_10s)} 次。`,
  ];
  if ('speech_chars' in st) {
    lines.push(`- 转写 ${pyStr(st.speech_chars)} 字，覆盖 ${pyStr(st.speech_seconds)} 秒，约 ${pyStr(st.chars_per_second)} 字/秒（按转写段估算，含段内停顿）。`);
  }
  lines.push(`- 转写：${info.transcript_note}。`);
  lines.push('', '## 切镜点', '', '| # | 时间 | 画面差异分 | 距上一切镜 |', '| --- | --- | --- | --- |');
  let prev = info.start;
  info.cuts.forEach(([t, score], i) => {
    lines.push(`| ${i + 1} | ${fmt(t)} | ${pyStr(score)} | ${formatFixed(t - prev, 1)} 秒 |`);
    prev = t;
  });
  if (!info.cuts.length) lines.push('| - | 未检测到 | - | - |');
  lines.push(
    '',
    '## 弱变化候选',
    '',
    `差异分低于阈值、高于 ${pyStr(WEAK_FLOOR)} 的最高 10 处，可能是口播跳剪、渐变或滑动转场、快速动效，` + '也可能只是人物动作。未抽帧，需要时用 --start/--end 加小 --interval 精读。',
    '',
  );
  if (info.weak_changes.length) lines.push(info.weak_changes.map(([t, s]) => `${fmt(t)}（${pyStr(s)}）`).join('、'));
  else lines.push('无。');
  lines.push('', '## 联系表', '', `每张 ${pyStr(info.cols)} 列，按行从左到右排列；红框表示切镜后首帧。` + '下表把格子位置对到时间和当时的转写。', '');
  for (const sheet of info.sheets) {
    lines.push(`### [${sheet.file}](${sheet.file})`, '', '| 位置 | 时间 | 切镜 | 当时转写 |', '| --- | --- | --- | --- |');
    sheet.frames.forEach((f, i) => {
      const [row, col] = intDivmod(BigInt(i), info.cols);
      lines.push(`| ${row + 1n}-${col + 1n} | ${fmt(f.time)} | ${f.cut ? '切' : ''} ` + `| ${textAt(segs, f.time).replaceAll('|', '/')} |`);
    });
    lines.push('');
  }
  lines.push('## 转写（未校对）', '');
  if (segs && segs.length) {
    lines.push('| 起 | 止 | 文本 |', '| --- | --- | --- |');
    for (const s of segs) lines.push(`| ${fmt(s.from)} | ${fmt(s.to)} | ${s.text.replaceAll('|', '/')} |`);
  } else lines.push('无。原因见上方“转写”说明；需要时请用户提供字幕或文案。');
  return lines.join('\n') + '\n';
}

/** 没给 --interval 时按时长选的采样间隔。 */
export function autoInterval(span: number): number {
  return span <= 90 ? 1.0 : span <= 300 ? 2.0 : pyRound(span / 150, 1);
}

/** 抽帧文件名：0001_0012.34s_cut.jpg。 */
export function frameName(i: number, t: number, isCut: boolean): string {
  return `${formatInt(i, 4)}_${formatFixed(t, 2, 7)}s${isCut ? '_cut' : ''}.jpg`;
}

/** 联系表的 xstack 布局。 */
export function sheetLayout(count: number, cols: bigint, cw: bigint, ch: bigint): string {
  const g = BigInt(GAP);
  return Array.from({ length: count }, (_, i) => {
    const [row, col] = intDivmod(BigInt(i), cols);
    return `${col * (cw + g)}_${row * (ch + g)}`;
  }).join('|');
}

// ---------- 外部命令（参数和 teardown.py 传给 subprocess 的逐项相同） ----------

export const probeCmd = (path: string) => ['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', path];

export function sceneCmd(video: string, threshold: number): string[] {
  const floor = pyMin(WEAK_FLOOR, threshold);
  return ['ffmpeg', '-hide_banner', '-nostats', '-i', video, '-an', '-vf', `scale=320:-2,select='gt(scene,${pyStr(floor)})',metadata=print:key=lavfi.scene_score`, '-f', 'null', '-'];
}

export function grabCmd(video: string, t: number, path: string, width: bigint, isCut: boolean): string[] {
  let vf = `scale=${width}:-2`;
  if (isCut) vf += ',drawbox=x=0:y=0:w=iw:h=ih:color=red:t=8';
  return ['ffmpeg', '-v', 'error', '-ss', formatFixed(t, 3), '-i', video, '-frames:v', '1', '-vf', vf, '-q:v', '3', '-y', path];
}

export const frameSizeCmd = (path: string) => ['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', path];

export function sheetCmd(paths: string[], out: string, cols: bigint, cw: bigint, ch: bigint): string[] {
  const pads = paths.map((_, i) => `[${i}:v]`).join('');
  const layout = sheetLayout(paths.length, cols, cw, ch);
  return ['ffmpeg', '-v', 'error', ...paths.flatMap((p) => ['-i', p]), '-filter_complex', `${pads}xstack=inputs=${paths.length}:layout=${layout}:fill=white`, '-frames:v', '1', '-q:v', '3', '-y', out];
}

export const silenceCmd = (wav: string, db: number | bigint, minSeconds: number) => ['ffmpeg', '-hide_banner', '-nostats', '-i', wav, '-af', `silencedetect=n=${pyStr(db)}dB:d=${pyStr(minSeconds)}`, '-f', 'null', '-'];

export const wavCmd = (video: string, start: number, end: number, wav: string) => ['ffmpeg', '-v', 'error', '-ss', formatFixed(start, 3), '-to', formatFixed(end, 3), '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav];

/** whisper-cli 的基本参数；有 DTW 预设时另加 -nfa -dtw <预设>。 */
export function whisperCmd(model: string, lang: string, wav: string, base: string, prompt: string | null): string[] {
  const cmd = ['whisper-cli', '-m', model, '-l', lang, '-f', wav, '-ojf', '-osrt', '-of', base, '-np'];
  if (prompt) cmd.push('--prompt', prompt);
  return cmd;
}
