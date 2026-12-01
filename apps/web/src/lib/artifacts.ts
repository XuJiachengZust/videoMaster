// 对话里数字员工交付的东西：从回复里认出口播稿、录制指引、成片，把紧跟着的确认卡并进去；解析稿子给口播稿卡和提词器用。
// 纯函数，测试在 test/artifacts.test.ts。
import type { DecisionEvent, DecisionRecord, StyleRecord } from '../api/types.ts';
import type { ViewItem } from './derive.ts';
import { findWorkspacePaths } from './paths.ts';

export type Artifact =
  | { kind: 'script'; path: string; contentId: string | null }
  | { kind: 'guide'; path: string; contentId: string | null }
  | { kind: 'final'; path: string; contentId: string | null; cover: string | null; version: string };

const CONTENT_OF = /(?:operations\/contents|data\/media)\/(CNT-\d{4,})\//;

/** 回复里提到的口播稿（script.md）、录制指引（recording-guide.md）、成片（final/成片-vNNN.mp4），按出现顺序，同一个文件只算一次。 */
export function extractArtifacts(text: string): Artifact[] {
  const out: Artifact[] = [];
  const seen = new Set<string>();
  const paths = findWorkspacePaths(text).map((m) => m.path);
  for (const path of paths) {
    if (seen.has(path)) continue;
    const contentId = CONTENT_OF.exec(path)?.[1] ?? null;
    if (/^operations\/contents\/CNT-\d{4,}\/script\.md$/.test(path)) out.push({ kind: 'script', path, contentId });
    else if (/^operations\/contents\/CNT-\d{4,}\/recording-guide\.md$/.test(path)) out.push({ kind: 'guide', path, contentId });
    else {
      const f = /^data\/media\/(CNT-\d{4,})\/final\/成片-v(\d+)\.(mp4|mov|webm)$/i.exec(path);
      if (!f) continue;
      const cover = paths.find((p) => new RegExp(`^data/media/${f[1]}/final/封面-v${f[2]}\\.(jpe?g|png)$`, 'i').test(p)) ?? null;
      out.push({ kind: 'final', path, contentId, cover, version: f[2] });
      if (cover) seen.add(cover);
    }
    seen.add(path);
  }
  return out;
}

/** 卡片自己会显示的文件：Markdown 渲染时不再内嵌它们。 */
export function artifactPaths(list: Artifact[]): Set<string> {
  const s = new Set<string>();
  for (const a of list) {
    s.add(a.path);
    if (a.kind === 'final' && a.cover) s.add(a.cover);
  }
  return s;
}

export type DecisionVariant = 'choice' | 'confirm' | 'style';

/** 决策卡长什么样：选项都是风格编号 → 风格横排预览；只有一个 confirm → 确认条；其余是可点的选项块。 */
export function decisionVariant(d: Pick<DecisionEvent, 'options'>, styles: Pick<StyleRecord, 'id'>[] = []): DecisionVariant {
  const ids = d.options.map((o) => o.id);
  if (ids.length === 1 && ids[0] === 'confirm') return 'confirm';
  const known = new Set(styles.map((s) => s.id));
  const styleLike = (id: string) => known.has(id) || /^STY-\d{4,}$/.test(id) || ['clean', 'knowledge', 'variety', 'business'].includes(id);
  if (ids.length >= 2 && ids.every(styleLike)) return 'style';
  return 'choice';
}

export type CardItem = Extract<ViewItem, { type: 'assistant' }> & {
  artifacts: Artifact[];
  bound?: Extract<ViewItem, { type: 'decision' }>;
  /** 回复里不再内嵌的图（紧跟着的风格卡已经横排显示了这些预览图） */
  skip?: string[];
};

/** 同一轮里接下来的那张决策卡（遇到下一条用户消息或回复就停）。 */
function nextDecision(items: ViewItem[], i: number): Extract<ViewItem, { type: 'decision' }> | null {
  for (let j = i + 1; j < items.length; j++) {
    const nx = items[j];
    if (nx.type === 'user' || nx.type === 'assistant') return null;
    if (nx.type === 'decision') return nx;
  }
  return null;
}

/**
 * 把交付物和紧跟着的确认卡并成一张卡：一条回复里有口播稿或成片，同一轮里接着出了只有 confirm 一个选项的决策，
 * 就把这张决策放进交付卡（卡上直接“确认脚本”“确认成片”），列表里不再单独出现。
 */
export function bindArtifacts(items: ViewItem[], records: Map<string, DecisionRecord> = new Map()): (ViewItem | CardItem)[] {
  const out: (ViewItem | CardItem)[] = [];
  const taken = new Set<string>();
  items.forEach((it, i) => {
    if (taken.has(it.key)) return;
    if (it.type !== 'assistant') {
      out.push(it);
      return;
    }
    const artifacts = extractArtifacts(it.event.text);
    const dec = nextDecision(items, i);
    const skip = dec && decisionVariant(dec.event) === 'style' ? findWorkspacePaths(it.event.text).map((m) => m.path).filter((p) => p.startsWith('data/media/_styles/')) : [];
    if (!artifacts.length && !skip.length) {
      out.push(it);
      return;
    }
    const card: CardItem = { ...it, artifacts, ...(skip.length ? { skip } : {}) };
    const target = artifacts.find((a) => a.kind === 'final') || artifacts.find((a) => a.kind === 'script');
    if (target) {
      for (let j = i + 1; j < items.length; j++) {
        const nx = items[j];
        if (nx.type === 'user' || nx.type === 'assistant') break;
        if (nx.type !== 'decision') continue;
        const rec = nx.event.decisionId ? records.get(nx.event.decisionId) : undefined;
        const kindOk = !rec || rec.kind === (target.kind === 'final' ? '成片' : '脚本');
        if (decisionVariant(nx.event) === 'confirm' && kindOk) {
          card.bound = nx;
          taken.add(nx.key);
        }
        break;
      }
    }
    out.push(card);
  });
  return out;
}

export interface ScriptSegment {
  label: string;
  /** 句子：按 。！？ 切，保留标点 */
  sentences: string[];
}

const stripMd = (s: string) =>
  s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/／\s*/g, '')
    .trim();

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const re = /[^。！？!?]+[。！？!?”」』]*|[^。！？!?]+$/g;
  for (const m of text.matchAll(re)) {
    const s = m[0].trim();
    if (s) out.push(s);
  }
  return out;
}

/**
 * 口播稿：优先取“完整口播”（或标题带“口播”“稿”的）一节，每行“第 N 段：……”是一段；
 * 没有这一节就取全文里的正文段落（跳过标题、表格、列表）。
 */
export function parseScript(md: string): ScriptSegment[] {
  const lines = md.replace(/\r/g, '').split('\n');
  const sectionStart = lines.findIndex((l) => /^##+\s*(完整口播|口播全文|口播稿|全文)\s*$/.test(l.trim()));
  let body: string[];
  if (sectionStart >= 0) {
    const end = lines.findIndex((l, i) => i > sectionStart && /^##?\s/.test(l.trim()) && !/^###/.test(l.trim()));
    body = lines.slice(sectionStart + 1, end < 0 ? undefined : end);
  } else body = lines;
  const segs: ScriptSegment[] = [];
  for (const raw of body) {
    const l = raw.trim();
    if (!l || /^#/.test(l) || /^\|/.test(l) || /^[-*]\s/.test(l) || /^>?\s*$/.test(l)) continue;
    const text = l.replace(/^>\s*/, '');
    const m = /^(?:\*\*)?(第\s*\d+\s*段|开头|事件|转折|落点|结尾|第[一二三四五六七八九十]+条)(?:\*\*)?\s*[：:]\s*(.+)$/.exec(stripMd(text));
    if (m) segs.push({ label: m[1].replace(/\s+/g, ' '), sentences: splitSentences(stripMd(m[2])) });
    else segs.push({ label: '', sentences: splitSentences(stripMd(text)) });
  }
  return segs.filter((s) => s.sentences.length);
}

export interface PrompterSegment {
  label: string;
  note: string;
  /** 一段里的若干小节（按 ／ 换气切开），每节里的 **加重** 保留成 strong 标记 */
  beats: { text: string; strong: boolean }[][];
}

function beatsOf(line: string): { text: string; strong: boolean }[][] {
  return line
    .split(/\s*／\s*/)
    .map((part) => {
      const pieces: { text: string; strong: boolean }[] = [];
      let last = 0;
      for (const m of part.matchAll(/\*\*(.+?)\*\*/g)) {
        if (m.index! > last) pieces.push({ text: part.slice(last, m.index), strong: false });
        pieces.push({ text: m[1], strong: true });
        last = m.index! + m[0].length;
      }
      if (last < part.length) pieces.push({ text: part.slice(last), strong: false });
      return pieces.filter((p) => p.text.trim());
    })
    .filter((b) => b.length);
}

/**
 * 提词稿：录制指引里的“分段提词稿”一节（**第 N 段**（约 9 秒）＋说明，下一行是要念的话，／ 是换气）；
 * 没有就退回口播稿的段落。
 */
export function parsePrompter(guideMd: string | null, scriptMd: string | null): PrompterSegment[] {
  if (guideMd) {
    const lines = guideMd.replace(/\r/g, '').split('\n');
    const start = lines.findIndex((l) => /^##+\s*.*提词/.test(l.trim()));
    if (start >= 0) {
      const segs: PrompterSegment[] = [];
      let cur: PrompterSegment | null = null;
      for (let i = start + 1; i < lines.length; i++) {
        const l = lines[i].trim();
        if (/^##?\s/.test(l) && !/^###/.test(l)) break;
        if (!l) continue;
        const head = /^\*\*(第\s*\d+\s*段)\*\*\s*(.*)$/.exec(l);
        if (head) {
          cur = { label: head[1].replace(/\s+/g, ' '), note: head[2].replace(/[（(]|[）)]/g, (c) => (c === '（' || c === '(' ? '' : ' ')).replace(/\s+/g, ' ').trim(), beats: [] };
          segs.push(cur);
        } else if (cur) cur.beats.push(...beatsOf(l));
      }
      if (segs.some((s) => s.beats.length)) return segs.filter((s) => s.beats.length);
    }
  }
  if (scriptMd) {
    return parseScript(scriptMd).map((s, i) => ({ label: s.label || `第 ${i + 1} 段`, note: '', beats: s.sentences.map((t) => [{ text: t, strong: false }]) }));
  }
  return [];
}

/** 秒数 → 00:12、1:02:03。 */
export function timecode(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

