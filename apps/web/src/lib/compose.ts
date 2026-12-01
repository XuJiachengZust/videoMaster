// 输入框的小机关：@ 引用（视频、资料、文件、成片、决策、风格，变成 refs）、/ 快捷指令、粘贴视频链接时提示加入知识库或拆模板（链接识别的全集见 knowledge.ts 的 detectLink）。纯函数，测试在 test/compose.test.ts。
import type { ContentFile, ContentItem, DecisionRecord, FinalVersion, IpRecord, Material, StyleRecord } from '../api/types.ts';
import { actions, type Action } from './intents.ts';
import { refOf, type Ref } from './refs.ts';
import { FILE_LABEL } from './stages.ts';

export interface Trigger {
  kind: '@' | '/';
  /** 触发符在文本里的位置 */
  start: number;
  /** 触发符后面已经打的字 */
  query: string;
}

/**
 * 光标前面是不是在打一个引用或指令：
 * - `@` 前面是开头或空白、标点，后面到光标没有空白；
 * - `/` 只在一行开头（避免路径里的斜杠误触）。
 */
export function findTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const at = /(^|[\s，。、；：！？（(])@([^\s@]{0,24})$/.exec(before);
  if (at) return { kind: '@', start: before.length - at[2].length - 1, query: at[2] };
  const slash = /(^|\n)\/([^\s/]{0,12})$/.exec(before);
  if (slash) return { kind: '/', start: before.length - slash[2].length - 1, query: slash[2] };
  return null;
}

/** 把触发符到光标这一段换成 insert，返回新文本和新光标位置。 */
export function applyTrigger(text: string, t: Trigger, caret: number, insert: string): { text: string; caret: number } {
  const next = text.slice(0, t.start) + insert + text.slice(caret);
  return { text: next, caret: t.start + insert.length };
}

export interface MentionItem {
  key: string;
  /** 类型：视频、资料、文件、成片、决策、风格、IP */
  kind: string;
  label: string;
  /** 补充说明：编号、阶段、来源；不放路径 */
  hint: string;
  /** 选中后加进输入框的引用（和面板上“加入对话”同一套 refs） */
  ref: Ref;
}

/** @ 能引用的东西。files、finals 是当前对话这条视频的成果。 */
export interface MentionSources {
  contents: ContentItem[];
  materials: Material[];
  files?: ContentFile[];
  finals?: FinalVersion[];
  contentId?: string | null;
  decisions?: DecisionRecord[];
  styles?: StyleRecord[];
  ips?: IpRecord[];
}

/** 候选：当前视频的成果排最前，其次视频、资料、决策、风格、IP；按名字、编号筛。 */
export function mentionItems(query: string, src: MentionSources, limit = 8): MentionItem[] {
  const q = query.trim().toLowerCase();
  const hit = (...s: (string | null | undefined)[]) => !q || s.some((x) => (x || '').toLowerCase().includes(q));
  const cid = src.contentId || '';
  const out: MentionItem[] = [];
  for (const f of src.files || []) {
    const label = FILE_LABEL[f.kind] && f.kind !== 'other' ? FILE_LABEL[f.kind] : f.name;
    if (hit(label, f.name, f.kind)) out.push({ key: `file:${f.path}`, kind: '文件', label, hint: cid, ref: refOf.file(f.path, label) });
  }
  for (const v of src.finals || []) {
    const ver = String(v.version).replace(/^v/i, '').padStart(3, '0');
    if (v.video && hit('成片', ver)) out.push({ key: `media:${v.video}`, kind: '成片', label: `成片 v${ver}`, hint: cid, ref: refOf.media(v.video, `成片 v${ver}`) });
  }
  for (const c of src.contents) {
    if (hit(c.id, c.title)) out.push({ key: `content:${c.id}`, kind: '视频', label: c.title || c.id, hint: [c.id, c.stage].filter(Boolean).join(' · '), ref: refOf.content(c) });
  }
  for (const m of [...src.materials].reverse()) {
    if (hit(m.name, m.title, m.uploader)) out.push({ key: `knowledge:${m.id}`, kind: '资料', label: m.title || m.name, hint: [m.uploader, m.scope && m.scope !== '_inbox' ? m.scope : null].filter(Boolean).join(' · '), ref: refOf.knowledge(m) });
  }
  for (const d of src.decisions || []) {
    if (hit(d.id, d.title)) out.push({ key: `decision:${d.id}`, kind: '决策', label: d.title || d.id, hint: [d.id, d.status].filter(Boolean).join(' · '), ref: refOf.decision(d) });
  }
  for (const st of src.styles || []) {
    if (hit(st.id, st.name)) out.push({ key: `style:${st.id}`, kind: st.kind === 'custom' ? '模板' : '风格', label: st.name, hint: st.id, ref: refOf.style(st) });
  }
  for (const ip of src.ips || []) {
    if (hit(ip.id, ip.name)) out.push({ key: `ip:${ip.id}`, kind: 'IP', label: ip.name, hint: ip.id, ref: refOf.ip(ip) });
  }
  return out.slice(0, limit);
}

/* ---------- 输入框里的引用名 ---------- */
// 选中 @ 候选后，输入框里只留名字「口播稿」（保留它在句子里的位置），引用本身进 refs；
// 退格紧挨着名字时一次删掉整个名字（连同引用）。名字就是普通文字，输入法、撤销、粘贴都照常。

/** 引用在输入框里的名字（不含括号）。 */
export function mentionName(r: Ref): string {
  const name = r.type === 'quote' ? r.label : r.label || ('id' in r ? r.id : '');
  return name.length > 16 ? `${name.slice(0, 16)}…` : name;
}

export const mentionToken = (r: Ref) => `「${mentionName(r)}」`;

/** 把 @关键词 换成「名字」，光标落在名字后面。 */
export function insertMention(text: string, t: Trigger, caret: number, r: Ref): { text: string; caret: number } {
  return applyTrigger(text, t, caret, mentionToken(r));
}

/** 光标紧挨着的「名字」：退格看前面，Delete 看后面。返回这段的位置和它对应的引用。 */
export function tokenAt(text: string, caret: number, refs: Ref[], dir: 'before' | 'after'): { start: number; end: number; ref: Ref } | null {
  for (const r of refs) {
    const tok = mentionToken(r);
    if (dir === 'before' && caret >= tok.length && text.slice(caret - tok.length, caret) === tok) return { start: caret - tok.length, end: caret, ref: r };
    if (dir === 'after' && text.slice(caret, caret + tok.length) === tok) return { start: caret, end: caret + tok.length, ref: r };
  }
  return null;
}

/** 删掉一个引用时，输入框里它的名字也一起删掉。 */
export function removeTokens(text: string, r: Ref): string {
  return text.split(mentionToken(r)).join('');
}

/** 输入框背后的高亮层：哪些字是引用名。 */
export function tokenSegments(text: string, refs: Ref[]): { text: string; mark: boolean }[] {
  const toks = [...new Set(refs.map(mentionToken))].sort((a, b) => b.length - a.length);
  if (!toks.length || !text) return [{ text, mark: false }];
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(toks.map(esc).join('|'), 'g');
  const out: { text: string; mark: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), mark: false });
    out.push({ text: m[0], mark: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mark: false });
  return out;
}

export interface Command {
  key: string;
  /** 输入 / 后可以打的字 */
  names: string[];
  label: string;
  hint: string;
  /** 动作：加动作标签（不写提示词）；没有就是界面动作 */
  act?: () => Action;
  action?: 'teleprompter' | 'board' | 'decisions' | 'styles' | 'knowledge' | 'video' | 'upload';
  /** 只在绑了视频的对话里出现 */
  video?: boolean;
}

export const COMMANDS: Command[] = [
  { key: 'next', names: ['下一步', 'next', 'xyb'], label: '继续下一步', hint: '让数字员工接着做这条视频', act: actions.continueVideo, video: true },
  { key: 'new', names: ['新视频', 'new', 'xsp'], label: '开新视频', hint: '说说想讲什么', act: actions.newVideo },
  { key: 'topics', names: ['选题', 'topic', 'xt'], label: '找选题', hint: '数字员工读你的资料', act: () => actions.findTopics() },
  { key: 'teardown', names: ['拆模板', 'template', 'cmb'], label: '拆成模板', hint: '贴对标视频链接', act: () => actions.makeTemplate() },
  { key: 'style', names: ['换风格', 'style', 'hfg'], label: '换风格', hint: '只改这一条', act: () => actions.changeStyle(), video: true },
  { key: 'ip', names: ['新建IP', 'ip', 'xjip'], label: '新建 IP', hint: '说说这个 IP 的定位', act: actions.newIp },
  { key: 'prompter', names: ['提词器', 'prompter', 'tcq'], label: '打开提词器', hint: '全屏念口播稿', action: 'teleprompter', video: true },
  { key: 'upload', names: ['上传', 'upload', 'sc'], label: '上传文件', hint: '口播、资料、对标视频', action: 'upload' },
  { key: 'knowledge', names: ['知识库', 'knowledge', 'zsk'], label: '打开知识库', hint: '资料、对标视频、网页文章', action: 'knowledge' },
  { key: 'video', names: ['这条视频', 'video', 'zt'], label: '打开这条视频', hint: '阶段、成果、决策', action: 'video', video: true },
  { key: 'board', names: ['看板', 'board', 'kb'], label: '视频看板', hint: '全部视频按阶段排', action: 'board' },
  { key: 'decisions', names: ['决策', 'decision', 'jc'], label: '决策记录', hint: '拍过板的事', action: 'decisions' },
];

export function commandItems(query: string, inVideo: boolean): Command[] {
  const q = query.trim().toLowerCase();
  return COMMANDS.filter((c) => (inVideo || !c.video) && (!q || c.names.some((n) => n.toLowerCase().startsWith(q)) || c.label.includes(q)));
}

export type LinkPlatform = '抖音' | '小红书' | 'B 站' | 'YouTube';

/** 一段文字里有没有对标视频链接（抖音、小红书、B 站、YouTube）。只有抖音、小红书能直接导入，其余要上传文件。 */
export function detectVideoLink(text: string): { platform: LinkPlatform; url: string; importable: boolean } | null {
  const m = /https?:\/\/[^\s，。、；！？“”"'<>）)]+/i.exec(text);
  if (!m) return null;
  const url = m[0];
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const is = (...hs: string[]) => hs.some((h) => host === h || host.endsWith(`.${h}`));
  if (is('douyin.com', 'iesdouyin.com')) return { platform: '抖音', url, importable: true };
  if (is('xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com')) return { platform: '小红书', url, importable: true };
  if (is('bilibili.com', 'b23.tv')) return { platform: 'B 站', url, importable: true };
  if (is('youtube.com', 'youtu.be')) return { platform: 'YouTube', url, importable: true };
  return null;
}
