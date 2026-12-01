// mock 的决策记录：一次拍板一页，决策页就是记录（docs/mvp.md“存储与档案”）。真实实现在 runner 的客户库里。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DecisionOption } from '../src/api/types.ts';
import type { Workspace } from './workspace.ts';

export type Kind = '选题' | '脚本' | '成片' | '其他';

export interface Decision {
  id: string;
  kind: Kind;
  title: string;
  question: string;
  options: DecisionOption[];
  allowText: boolean;
  status: '待决定' | '已决定' | '作废';
  content: string | null;
  createdAt: string;
  decidedAt: string | null;
  page: string;
  snapshot: string[];
  /** 快照在发起时抄下来，之后成果文件再改也不影响 */
  snapshotText: string;
  result?: { at: string; source: string; actor: string; option: string | null; words: string };
  session: string | null;
  /** mock 用：选了以后替数字员工改风格（target 是 IP 或视频编号） */
  styleTarget?: string;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function sha(abs: string): string {
  return createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

function snapshot(ws: Workspace, rel: string): string {
  const abs = ws.abs(rel);
  if (!fs.existsSync(abs)) return `### ${rel}\n\n（发起时文件不存在）\n`;
  const st = fs.statSync(abs);
  const ext = path.extname(rel).toLowerCase();
  if (['.md', '.txt', '.srt', '.json'].includes(ext)) {
    const text = fs.readFileSync(abs, 'utf8');
    return `### ${rel}\n\nsha256 \`${sha(abs).slice(0, 16)}…\`\n\n${text.split('\n').map((l) => `> ${l}`).join('\n')}\n`;
  }
  const extra = ext === '.mp4' ? ' · 8 秒 · 360×640' : ext === '.jpg' ? ' · 360×640' : '';
  return `### ${rel}\n\n${Math.round(st.size / 1024)} KB${extra} · sha256 \`${sha(abs).slice(0, 16)}…\`\n`;
}

export class Decisions {
  ws: Workspace;
  list: Decision[] = [];
  counter = 0;

  constructor(ws: Workspace) {
    this.ws = ws;
  }

  open(
    d: { kind: Kind; title: string; question: string; options: DecisionOption[]; allowText: boolean; content: string | null; snapshot?: string[]; session: string | null; styleTarget?: string },
    at: number,
  ): Decision {
    const id = `DEC-${String(++this.counter).padStart(4, '0')}`;
    const page = d.content ? `operations/contents/${d.content}/decisions/${id}.md` : `operations/decisions/${id}.md`;
    const rec: Decision = {
      ...d,
      id,
      status: '待决定',
      createdAt: iso(at),
      decidedAt: null,
      page,
      snapshot: d.snapshot || [],
      snapshotText: (d.snapshot || []).map((p) => snapshot(this.ws, p)).join('\n'),
    };
    this.list.push(rec);
    this.write(rec);
    return rec;
  }

  close(id: string, words: string, optionId: string | null, source: string, at: number, actor = '李总'): Decision | null {
    const rec = this.list.find((d) => d.id === id);
    if (!rec || rec.status !== '待决定') return null;
    const option = optionId ? rec.options.find((o) => o.id === optionId)?.label || optionId : null;
    rec.status = '已决定';
    rec.decidedAt = iso(at);
    rec.result = { at: rec.decidedAt, source, actor, option, words };
    this.write(rec);
    return rec;
  }

  /** 客户直接打字回复（没点卡片）：mock 里替 agent 记到这个会话最近一个待决定的决策上。 */
  closeLatestOpen(session: string, words: string, at: number): Decision | null {
    const open = [...this.list].reverse().find((d) => d.session === session && d.status === '待决定');
    if (!open) return null;
    const opt = open.options.find((o) => words.startsWith(`选择：${o.label}`));
    return this.close(open.id, words, opt ? opt.id : null, '网页', at);
  }

  cancel(id: string, at: number) {
    const rec = this.list.find((d) => d.id === id);
    if (!rec || rec.status !== '待决定') return;
    rec.status = '作废';
    rec.decidedAt = iso(at);
    this.write(rec);
  }

  summary(filter: { content?: string | null; status?: string | null }) {
    return this.list
      .filter((d) => (!filter.content || d.content === filter.content) && (!filter.status || d.status === filter.status))
      .map(({ id, kind, title, status, content, createdAt, decidedAt, page }) => ({ id, kind, title, status, content, createdAt, decidedAt, page }));
  }

  private write(d: Decision) {
    const lines = [
      '---',
      `id: ${d.id}`,
      `kind: ${d.kind}`,
      `content: ${d.content ?? ''}`,
      `status: ${d.status}`,
      `opened: ${d.createdAt}`,
      '---',
      '',
      `# ${d.title}`,
      '',
      '## 问题',
      '',
      d.question,
      '',
      '## 选项',
      '',
      ...d.options.map((o) => `- \`${o.id}\` ${o.label}${o.detail ? `：${o.detail}` : ''}`),
      ...(d.allowText ? ['- 也可以直接写文字回复'] : []),
      '',
    ];
    if (d.snapshotText) lines.push('## 快照', '', '发起时抄下的成果，之后文件再改也以这里为准。', '', d.snapshotText);
    lines.push('## 结果', '');
    if (d.result) {
      lines.push(`- 时间：${d.result.at}`, `- 来源：${d.result.source}`, `- 谁：${d.result.actor}`, `- 选了：${d.result.option ?? '（文字回复）'}`, `- 原话：${d.result.words}`, '');
    } else lines.push('待决定。', '');
    this.ws.write(d.page, lines.join('\n'));
  }
}
