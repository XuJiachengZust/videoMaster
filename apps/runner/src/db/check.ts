// vc check：只查不拦。库里登记的文件都在、记录之间的关联对得上、operations/ 下 Markdown 的相对链接不断、
// 没有游离在库外的内容目录和决策页。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { pending } from '../material.ts';
import { getAccount, listContents, listIps } from './archive.ts';
import type { Db } from './db.ts';
import { listDecisions, pageStatus } from './decisions.ts';
import { abs } from './paths.ts';
import { loadMaterials, loadSessions } from './records.ts';
import { listStyles } from './styles.ts';

export type Problem = { kind: string; id?: string; path?: string; text: string };

const LINK = /\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)|href="([^"]+)"/g;

/** 去掉围栏代码块和行内代码（决策页里抄的快照全文在围栏里，里面的相对链接不算）。 */
function stripCode(text: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.trim().slice(m[1].length).trim()) fence = null;
      out.push('');
      continue;
    }
    if (m) {
      fence = m[1];
      out.push('');
      continue;
    }
    out.push(line.replace(/`+[^`]*`+/g, ''));
  }
  return out.join('\n');
}

function markdownFiles(workspace: string, rel: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(abs(workspace, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) markdownFiles(workspace, child, out);
    else if (e.name.endsWith('.md')) out.push(child);
  }
  return out;
}

function brokenLinks(workspace: string, rel: string): string[] {
  let text: string;
  try {
    text = readFileSync(abs(workspace, rel), 'utf8');
  } catch {
    return [];
  }
  const broken: string[] = [];
  for (const m of stripCode(text).matchAll(LINK)) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) continue;
    let target = raw.split('#')[0].split('?')[0];
    try {
      target = decodeURIComponent(target);
    } catch {
      // 原样
    }
    if (!target) continue;
    const resolved = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(dirname(rel), target));
    if (resolved.startsWith('..') || !existsSync(abs(workspace, resolved))) broken.push(raw);
  }
  return broken;
}

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export function checkWorkspace(db: Db, workspace: string): Problem[] {
  const problems: Problem[] = [];
  const add = (p: Problem) => problems.push(p);

  const ips = listIps(db);
  for (const ip of ips) {
    if (ip.doc && !existsSync(abs(workspace, ip.doc))) add({ kind: '文件不在', id: ip.id, path: ip.doc, text: `${ip.id} 的定位说明不在：${ip.doc}` });
  }

  const contents = listContents(db);
  for (const c of contents) {
    if (!isDir(abs(workspace, c.dir))) add({ kind: '文件不在', id: c.id, path: c.dir, text: `${c.id} 的成果目录不在：${c.dir}` });
    if (c.account) {
      const acc = getAccount(db, c.account);
      if (acc && c.ip && acc.ip !== c.ip) add({ kind: '关联不对', id: c.id, text: `${c.id} 的账号 ${c.account} 属于 ${acc.ip}，内容属于 ${c.ip}` });
    }
  }

  const styles = listStyles(db).filter((s) => s.kind === 'custom');
  for (const s of styles) {
    if (s.file && !existsSync(abs(workspace, s.file))) add({ kind: '文件不在', id: s.id, path: s.file, text: `${s.id} 的风格文件不在：${s.file}` });
    if (s.doc && !existsSync(abs(workspace, s.doc))) add({ kind: '文件不在', id: s.id, path: s.doc, text: `${s.id} 的模板说明不在：${s.doc}` });
  }
  const styleFiles = new Set(styles.flatMap((s) => [s.file, s.doc]));
  try {
    for (const name of readdirSync(abs(workspace, 'operations/styles'))) {
      const f = `operations/styles/${name}`;
      if (/^STY-\d+\.(json|md)$/.test(name) && !styleFiles.has(f)) add({ kind: '没登记', path: f, text: `风格文件没在库里登记：${f}` });
    }
  } catch {
    // 还没有
  }

  const decisions = listDecisions(db);
  for (const d of decisions) {
    const status = pageStatus(workspace, d);
    if (status === 'missing') add({ kind: '文件不在', id: d.id, path: d.page, text: `${d.id} 的决策页不在：${d.page}` });
    else if (status === 'mismatch') add({ kind: '页面不一致', id: d.id, path: d.page, text: `${d.id} 的决策页状态和库里的“${d.status}”对不上：${d.page}` });
  }

  for (const m of loadMaterials(db)) {
    // 链接、文章还在排队时条目目录还没建；处理完了再查目录和记下的文字、联系表、封面
    if (m.origin !== 'upload' && pending(m)) continue;
    const label = m.origin === 'upload' ? `素材 ${m.name} 的文件` : `资料 ${m.id} 的目录`;
    if (!existsSync(abs(workspace, m.path))) {
      add({ kind: '文件不在', id: m.id, path: m.path, text: `${label}不在：${m.path}` });
      continue;
    }
    for (const f of [...m.texts, ...m.sheets, ...(m.cover ? [m.cover] : [])]) {
      if (!existsSync(abs(workspace, f))) add({ kind: '文件不在', id: m.id, path: f, text: `资料 ${m.id} 记下的文件不在：${f}` });
    }
  }

  for (const s of loadSessions(db)) {
    const log = `.video-core/sessions/${s.id}.jsonl`;
    if (!existsSync(abs(workspace, log))) add({ kind: '文件不在', id: s.id, path: log, text: `会话 ${s.title} 的事件日志不在：${log}` });
  }

  // 游离在库外的：内容目录、决策页、IP 说明
  const contentIds = new Set(contents.map((c) => c.dir));
  let dirs: string[] = [];
  try {
    dirs = readdirSync(abs(workspace, 'operations/contents'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => `operations/contents/${e.name}`);
  } catch {
    // 还没有
  }
  for (const dir of dirs) if (!contentIds.has(dir)) add({ kind: '没登记', path: dir, text: `内容目录没在库里登记：${dir}` });

  const pages = new Set(decisions.map((d) => d.page));
  const md = markdownFiles(workspace, 'operations');
  for (const f of md) {
    if (/(^|\/)decisions\/DEC-\d+\.md$/.test(f) && !pages.has(f)) add({ kind: '没登记', path: f, text: `决策页没在库里登记：${f}` });
  }
  const docs = new Set(ips.map((i) => i.doc));
  for (const f of md) {
    if (/^operations\/ips\/[^/]+\.md$/.test(f) && !docs.has(f)) add({ kind: '没登记', path: f, text: `IP 定位说明没在库里登记：${f}` });
  }

  for (const f of md) {
    for (const link of brokenLinks(workspace, f)) add({ kind: '断链', path: f, text: `${f}: 断链 ${link}` });
  }
  return problems;
}
