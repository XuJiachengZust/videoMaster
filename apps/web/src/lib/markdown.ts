// agent 回复：Markdown → 清洗过的 HTML，工作区路径变链接，成片视频和图片直接内嵌。
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { fileUrl, findWorkspacePaths, linkLabel, mediaKind, normalizeWorkspacePath, pathTag, resolveRelative } from './paths.ts';

const marked = new Marked({ gfm: true, breaks: true });

const FORBID_TAGS = ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'video', 'audio', 'source', 'link', 'meta', 'base'];

/** 回复里的工作区路径：显示成引用标签（类别 + 名字），点开在右侧面板（Markdown 组件接管点击）；路径放悬停提示。 */
function pathLink(doc: Document, path: string): HTMLAnchorElement {
  const a = doc.createElement('a');
  a.href = fileUrl(path);
  a.className = 'path path-tag';
  a.title = path;
  a.dataset.path = path;
  const tag = pathTag(path);
  const kind = doc.createElement('span');
  kind.className = 'kind';
  kind.textContent = tag.kind;
  const name = doc.createElement('span');
  name.className = 'name';
  name.textContent = tag.name;
  a.append(kind, name);
  return a;
}

function insideAny(node: Node, tags: string[]): boolean {
  for (let p = node.parentElement; p; p = p.parentElement) if (tags.includes(p.tagName)) return true;
  return false;
}

function mediaFigure(doc: Document, path: string, kind: 'video' | 'image'): HTMLElement {
  const fig = doc.createElement('figure');
  fig.className = `media media-${kind}`;
  fig.dataset.path = path;
  const url = fileUrl(path);
  if (kind === 'video') {
    const v = doc.createElement('video');
    v.src = url;
    v.controls = true;
    v.preload = 'metadata';
    v.setAttribute('playsinline', '');
    fig.append(v);
  } else {
    const a = doc.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    const img = doc.createElement('img');
    img.src = url;
    img.alt = linkLabel(path);
    img.loading = 'lazy';
    a.append(img);
    fig.append(a);
  }
  const cap = doc.createElement('figcaption');
  const name = doc.createElement('span');
  name.textContent = linkLabel(path);
  name.title = path;
  const dl = doc.createElement('a');
  dl.href = url;
  dl.textContent = '下载';
  dl.setAttribute('download', linkLabel(path));
  cap.append(name, dl);
  fig.append(cap);
  return fig;
}

export interface RenderOptions {
  /** 文件所在目录（工作区相对）。给了就把相对链接按它解析，决策页用。 */
  base?: string;
  /** 这些文件由对话里的卡片显示，不再内嵌播放器或图片（链接照留） */
  skipMedia?: Set<string>;
}

/** 在已清洗的 DOM 上做增强。只往里加我们自己造的节点，不再放进 agent 的原始 HTML。 */
export function enhance(root: DocumentFragment | HTMLElement, opts: RenderOptions = {}): void {
  const doc = root.ownerDocument || document;
  const media: { path: string; anchor: Element }[] = [];
  const shown = new Set<string>();
  const toPath = (raw: string): string | null => {
    const direct = normalizeWorkspacePath(raw);
    if (direct || opts.base === undefined) return direct;
    let decoded = raw;
    try {
      decoded = decodeURI(raw);
    } catch {
      /* 原样 */
    }
    const rel = resolveRelative(opts.base, decoded);
    return rel ? normalizeWorkspacePath(rel) : null;
  };

  // 1. 已有的链接和图片：工作区相对路径改到 /api/files/。
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    const path = toPath(a.getAttribute('href') || '');
    // 外面的网页在新标签页开；工作区文件在右侧面板开（Markdown 组件接管点击）
    if (!path) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
      continue;
    }
    a.setAttribute('href', fileUrl(path));
    a.classList.add('path');
    a.setAttribute('title', path);
    a.setAttribute('data-path', path);
    media.push({ path, anchor: a });
  }
  for (const img of Array.from(root.querySelectorAll('img[src]'))) {
    const path = toPath(img.getAttribute('src') || '');
    img.setAttribute('loading', 'lazy');
    if (!path) continue;
    img.setAttribute('src', fileUrl(path));
    shown.add(path);
  }

  // 2. 行内代码整段就是一个路径：包成链接。
  for (const code of Array.from(root.querySelectorAll('code'))) {
    if (insideAny(code, ['PRE', 'A'])) continue;
    const path = normalizeWorkspacePath(code.textContent || '');
    if (!path || /\s/.test((code.textContent || '').trim())) continue;
    const a = pathLink(doc, path);
    code.replaceWith(a);
    media.push({ path, anchor: a });
  }

  // 3. 正文里的裸路径。
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  for (const t of texts) {
    if (insideAny(t, ['A', 'CODE', 'PRE'])) continue;
    const value = t.nodeValue || '';
    const hits = findWorkspacePaths(value);
    if (!hits.length) continue;
    const frag = doc.createDocumentFragment();
    let at = 0;
    for (const h of hits) {
      if (h.start > at) frag.append(value.slice(at, h.start));
      const a = pathLink(doc, h.path);
      frag.append(a);
      media.push({ path: h.path, anchor: a });
      at = h.end;
    }
    if (at < value.length) frag.append(value.slice(at));
    t.replaceWith(frag);
  }

  // 4. 视频、图片：在所在段落后面内嵌播放器／图片，同一个文件只放一次。
  const after = new Map<Element, Element>();
  for (const { path, anchor } of media) {
    const kind = mediaKind(path);
    if (!kind || shown.has(path) || opts.skipMedia?.has(path)) continue;
    shown.add(path);
    let block: Element = anchor;
    while (block.parentNode && block.parentNode !== root) block = block.parentNode as Element;
    const fig = mediaFigure(doc, path, kind);
    const prev = after.get(block) || block;
    prev.after(fig);
    after.set(block, fig);
  }
}

export function renderMarkdown(text: string, opts: RenderOptions = {}): string {
  const html = marked.parse(text || '', { async: false }) as string;
  const frag = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS,
    FORBID_ATTR: ['style', 'srcset'],
  }) as DocumentFragment;
  enhance(frag, opts);
  const box = document.createElement('div');
  box.append(frag);
  return box.innerHTML;
}

/** 文件开头的 YAML front matter（--- 包起来的 key: value 行）拆出来，只认简单的一层键值。 */
export function splitFrontMatter(text: string): { meta: [string, string][]; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { meta: [], body: text };
  const meta: [string, string][] = [];
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([^:#\s][^:]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const value = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value && value !== '[]' && value !== '{}' && value !== 'null') meta.push([kv[1].trim(), value]);
  }
  return { meta, body: text.slice(m[0].length) };
}

/** 用户消息、操作摘要这类纯文本：只把工作区路径变成链接（返回 React 能用的片段描述）。 */
export function splitPaths(text: string): ({ text: string } | { path: string })[] {
  const out: ({ text: string } | { path: string })[] = [];
  let at = 0;
  for (const h of findWorkspacePaths(text)) {
    if (h.start > at) out.push({ text: text.slice(at, h.start) });
    out.push({ path: h.path });
    at = h.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
