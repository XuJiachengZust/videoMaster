// vc cut captions：把没删、不是停顿的词（transcript.json 里修过字的）换算到粗剪片时间线，输出 Remotion 的
// Caption[]：{text, startMs, endMs, timestampMs, confidence}。照 talking_cut.py 的 captions 改写。
import { load, segmentsOf, type Deps } from './common.ts';
import {
  add,
  dget,
  fmtF,
  hashKey,
  item,
  iter,
  jsonDumps,
  lt,
  max,
  min,
  mul,
  pathJoin,
  pathStr,
  roundInt,
  str,
  strip,
  sub,
  toFloat,
  truediv,
  truthy,
  writeText,
  type PyDict,
  type PyVal,
} from './py.ts';

export type CaptionsOutput = { message: string; out: string; words: number; duration: PyVal };

/** captions(job, out)：job、out 是命令行上原样的字符串；out 为空时写到 <任务目录>/captions.json。 */
export function captions(deps: Deps, jobArg: string, outArg: string | null): CaptionsOutput {
  const job = pathStr(jobArg);
  const { edit, segs } = segmentsOf(deps, job);
  const cutIds = new Set(iter(dget(load(deps, pathJoin(job, 'cut-selection.json')), 'cutWordIds', [])).map(hashKey));
  const result: { startMs: bigint; entry: PyDict }[] = [];
  for (const cue of iter(dget(load(deps, pathJoin(job, 'transcript.json')), 'cues', []))) {
    for (const word of iter(dget(cue, 'words', []))) {
      if (truthy(dget(word, 'isGap')) || cutIds.has(hashKey(item(word, 'id'))) || !strip(str(dget(word, 'text', ''))).length) continue;
      const start = toFloat(item(word, 'start'));
      const end = toFloat(item(word, 'end'));
      let best: PyDict | null = null;
      let overlap: PyVal = 0.0;
      for (const seg of segs) {
        const o = sub(min<PyVal>(end, item(seg, 'sourceEnd')), max<PyVal>(start, item(seg, 'sourceStart')));
        if (lt(overlap, o)) {
          best = seg;
          overlap = o;
        }
      }
      if (best === null) continue; // 词整个落在剪掉的范围里，不出字幕
      const seg = best;
      const toCut = (t: number) => sub(add(item(seg, 'timelineStart'), min<PyVal>(max<PyVal>(t, item(seg, 'sourceStart')), item(seg, 'sourceEnd'))), item(seg, 'sourceStart'));
      const s = toCut(start);
      const e = toCut(end);
      const entry: PyDict = new Map<string, PyVal>([
        ['text', add(item(word, 'text'), dget(word, 'punctuation', ''))],
        ['startMs', roundInt(mul(s, 1000n))],
        ['endMs', roundInt(mul(e, 1000n))],
        ['timestampMs', roundInt(truediv(add(s, e), 2n) * 1000)],
        ['confidence', null],
      ]);
      result.push({ startMs: entry.get('startMs') as bigint, entry });
    }
  }
  const sorted = result.map((r, i) => ({ ...r, i })).sort((a, b) => (a.startMs < b.startMs ? -1 : a.startMs > b.startMs ? 1 : a.i - b.i));
  const out = outArg ? pathStr(outArg) : pathJoin(job, 'captions.json');
  writeText(
    deps.cwd,
    out,
    jsonDumps(
      sorted.map((r) => r.entry),
      1,
    ),
  );
  const duration = dget(edit, 'duration', 0n);
  return { message: `${out}：${sorted.length} 个词，粗剪片 ${fmtF(duration, 2)} 秒`, out, words: sorted.length, duration };
}
