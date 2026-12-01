// 知识库条目怎么给人看：全文（vc knowledge text、GET /api/knowledge/<编号> 的 text）、详情、命令行的一行摘要、搜索用的文字。
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { wordCount } from '../fetch/article.ts';
import type { Material } from '../material.ts';
import { clock, parseSrt, PLATFORM_NAMES, readHead, readText } from './common.ts';

/** 上传的文件里直接就是文字的（原文件就是它的文本）。 */
const TEXT_EXT = ['.txt', '.md', '.markdown', '.srt', '.csv'];
export const isTextFile = (name: string) => TEXT_EXT.includes(extname(name).toLowerCase());

const STATUS_NAMES: Record<Material['status'], string> = {
  stored: '已保存',
  queued: '排队中',
  processing: '处理中',
  done: '已处理',
  error: '处理出错',
  needs_upload: '需要客户上传',
};
export const statusName = (s: Material['status']) => STATUS_NAMES[s] ?? s;

const ORIGIN_NAMES: Record<Material['origin'], string> = { upload: '上传', link: '视频链接', article: '文章' };

/** 一个文本文件给人读的样子：字幕和转写按时间一行一句，其他原样。 */
function render(ws: string, rel: string): { label: string; text: string } | null {
  const raw = readText(join(ws, rel));
  if (raw === null) return null;
  const base = rel.split('/').pop() ?? rel;
  if (base.endsWith('.srt')) {
    const label = base === 'captions.srt' ? '平台字幕' : '转写（未校对）';
    return { label, text: parseSrt(raw).map((c) => `[${clock(c.start)}] ${c.text}`).join('\n') };
  }
  const label = base === 'article.md' ? '正文' : base === 'text.md' ? '抽出来的文字（未校对）' : base;
  return { label, text: raw.trim() };
}

/** 全文：字幕／转写按时间、文章按段落；有几份就按顺序拼起来，每份前面一行说明是什么。没有文字返回 ''。 */
export function knowledgeText(ws: string, m: Material): string {
  const parts: string[] = [];
  for (const rel of m.texts) {
    const r = render(ws, rel);
    if (!r || !r.text) continue;
    parts.push(m.texts.length > 1 || r.label !== '正文' ? `## ${r.label}（${rel}）\n\n${r.text}` : r.text);
  }
  if (m.origin === 'link') {
    const desc = sourceMeta(ws, m)?.description;
    if (typeof desc === 'string' && desc.trim()) parts.unshift(`## 简介\n\n${desc.trim()}`);
  }
  return parts.join('\n\n');
}

/** 一个文本文件里的正文（算字数、搜索用）：字幕和转写只要台词；Markdown 去掉 `# 标题`、文章的来源行和 `## 第 N 页`。 */
function bodyOf(rel: string, raw: string): string {
  if (rel.endsWith('.srt')) return parseSrt(raw).map((c) => c.text).join('\n');
  return raw
    .replace(/^# .*\n?/, '')
    .replace(/^> .*原文：\S+\s*$/m, '')
    .replace(/^## 第 \d+ 页\s*$/gm, '');
}

/** 字数：各文本文件正文的字数加起来（汉字一个算一个，英文按词，同文章 meta.json 的 word_count）；没有文字为 null。 */
export function charCount(ws: string, m: Material): number | null {
  if (!m.texts.length) return null;
  let total = 0;
  for (const rel of m.texts) {
    const raw = readText(join(ws, rel));
    if (raw !== null) total += wordCount(bodyOf(rel, raw));
  }
  return total;
}

/** 搜索用的文字：标题、作者、简介、标签和全文（存在 material.search_text，不出现在接口里）。 */
export function searchText(ws: string, m: Material): string {
  const meta = sourceMeta(ws, m);
  const tags = Array.isArray(meta?.tags) ? meta.tags.join(' ') : '';
  const body = m.texts
    .map((rel) => {
      const raw = readHead(join(ws, rel));
      if (raw === null) return '';
      return bodyOf(rel, raw).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\]\([^)]*\)/g, ']');
    })
    .join('\n');
  return [m.title, m.uploader, meta?.site_name, meta?.author, meta?.description, tags, body].filter((v) => typeof v === 'string' && v).join('\n').slice(0, 500_000);
}

/** 链接、文章导入时写的 meta.json。 */
export function sourceMeta(ws: string, m: Material): Record<string, any> | null {
  const file = m.outputs.meta;
  if (!file) return null;
  try {
    return JSON.parse(readText(join(ws, file)) ?? 'null');
  } catch {
    return null;
  }
}

/** 原视频现在在哪（相对工作区）：上传的视频是原文件，链接导入的只有重新导入、还没删时才有。 */
export function videoPath(ws: string, m: Material): string | null {
  const rel = m.origin === 'upload' ? (m.kind === 'video' ? m.path : null) : (m.outputs.video ?? null);
  return rel && existsSync(join(ws, rel)) ? rel : null;
}

export type KnowledgeDetail = Material & { video: string | null; text: string; sourceMeta: Record<string, any> | null };

/** 详情：记录 + 原视频路径 + 全文 + meta.json。 */
export function knowledgeDetail(ws: string, m: Material): KnowledgeDetail {
  return { ...m, video: videoPath(ws, m), text: knowledgeText(ws, m), sourceMeta: sourceMeta(ws, m) };
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/** vc knowledge list 的一行。 */
export function listLine(m: Material): string {
  const platform = m.origin === 'upload' ? ORIGIN_NAMES.upload : (PLATFORM_NAMES[m.platform ?? ''] ?? m.platform ?? ORIGIN_NAMES[m.origin]);
  const where = m.customerUpload ? `${platform}（客户上传补上的）` : platform;
  const title = m.title ?? m.name;
  return [m.id, statusName(m.status), where, m.scope, title, m.uploader ?? '', day(m.publishedAt)].filter(Boolean).join('  ');
}

/** vc knowledge show 给人看的几行。 */
export function showLines(d: KnowledgeDetail): string[] {
  const lines = [`${d.id}  ${d.title ?? d.name}`];
  const where = d.origin === 'upload' ? `上传（${d.via === 'web' ? '网页' : d.via === 'scan' ? '复制进来' : '旧记录'}）` : `${PLATFORM_NAMES[d.platform ?? ''] ?? d.platform}${d.origin === 'article' ? '文章' : '视频'}`;
  lines.push(`  ${where}，归属 ${d.scope}，状态 ${statusName(d.status)}${d.status === 'needs_upload' && d.errorCode ? `（${d.errorCode}）` : ''}`);
  if (d.customerMessage) lines.push(`  customer_message：${d.customerMessage}`);
  if (d.status === 'error' && d.error) lines.push(`  出错：${d.error}`);
  if (d.sourceUrl) lines.push(`  链接 ${d.sourceUrl}`);
  if (d.customerUpload) lines.push(`  客户上传补上的：链接导入不了，客户 ${d.customerUpload.uploadedAt.slice(0, 16).replace('T', ' ')} 上传了 ${d.customerUpload.name}`);
  // 文章的 meta.json 里 author 是署名作者（视频的是兼容旧字段的对象，不用）
  const author = typeof d.sourceMeta?.author === 'string' && d.sourceMeta.author !== d.uploader ? d.sourceMeta.author : null;
  const by = [d.uploader, author].filter(Boolean).join('，');
  if (by || d.publishedAt) lines.push(`  ${by ? `作者 ${by}` : ''}${by && d.publishedAt ? '，' : ''}${d.publishedAt ? `发布 ${d.publishedAt.slice(0, 16).replace('T', ' ')}` : ''}`);
  const s = d.stats;
  if (s) {
    const parts = [['播放', s.views], ['点赞', s.likes], ['评论', s.comments], ['分享', s.shares], ['收藏', s.collects]].filter(([, v]) => v !== null && v !== undefined);
    if (parts.length) lines.push(`  ${parts.map(([k, v]) => `${k} ${v}`).join('，')}`);
  }
  if (d.duration) lines.push(`  时长 ${clock(d.duration)}`);
  if (d.chars !== null) lines.push(`  字数 ${d.chars}`);
  for (const step of d.steps) lines.push(`  · ${step.name}：${{ running: '进行中', done: '完成', skipped: '跳过', error: '出错' }[step.status]}${step.detail ? `（${step.detail}）` : ''}`);
  if (d.outputs.meta) lines.push(`  meta.json ${d.outputs.meta}`);
  if (d.cover) lines.push(`  封面 ${d.cover}`);
  for (const t of d.texts) lines.push(`  文字 ${t}`);
  if (d.outputs.evidence) lines.push(`  evidence.md ${d.outputs.evidence}`);
  for (const sh of d.sheets) lines.push(`  联系表 ${sh}`);
  if (d.video) lines.push(`  原视频 ${d.video}${d.keepUntil ? `（保留到 ${d.keepUntil.slice(0, 16).replace('T', ' ')}，用完 vc knowledge release ${d.id}）` : ''}`);
  else if (d.origin === 'link' && d.videoDeleted) lines.push(`  原视频已删（要看画面：vc knowledge add "${d.sourceUrl}" --refetch --wait）`);
  if (d.origin === 'upload') lines.push(`  文件 ${d.path}`);
  if (d.usedBy.length) lines.push(`  用在 ${d.usedBy.join('、')}`);
  return lines;
}
