// 工作区路径：回复里出现的 data/media/...、operations/...、reports/... 变成可点的链接，指向 /api/files/<路径>。

export const WORKSPACE_ROOTS = ['data/media/', 'operations/', 'reports/'] as const;

const VIDEO = /\.(mp4|mov|webm|m4v)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|avif)$/i;

// 路径里不会出现的字符：空白、引号、括号、中文标点。
const STOP = '\\s`\'"<>()\\[\\]{}|，。；：！？、“”‘’（）《》【】';
const PATH_RE = new RegExp(`(?<![\\w./\\-])(?:\\./|/workspace/)?((?:data/media|operations|reports)/[^${STOP}]+)`, 'g');

// 文件名后面直接跟中文时（“…/成片-v001.mp4里”），在已知扩展名处截断。
const KNOWN_EXT = /\.(mp4|mov|webm|m4v|m4a|mp3|wav|aac|png|jpe?g|gif|webp|avif|md|json|jsonl|srt|vtt|txt|html?|pdf|docx?|pptx?|xlsx?|csv|zip)(?=[^\x00-\x7f])/i;

/** 把 ./xx、/workspace/xx 这类写法规整成工作区相对路径；不是工作区路径返回 null。 */
export function normalizeWorkspacePath(raw: string): string | null {
  let p = raw.trim();
  if (!p) return null;
  try {
    if (/%[0-9a-f]{2}/i.test(p)) p = decodeURI(p);
  } catch {
    /* 保留原样 */
  }
  p = p.replace(/^\/workspace\//, '').replace(/^\.\//, '');
  p = p.split(/[?#]/)[0];
  if (!WORKSPACE_ROOTS.some((root) => p.startsWith(root) && p.length > root.length)) return null;
  if (p.split('/').some((s) => s === '..' || s === '.')) return null;
  return p;
}

/**
 * 决策页这类文件里的相对链接（`../口播稿.md`、`snapshot/封面.jpg`）按文件所在目录解析成工作区路径。
 * 带协议、以 / 或 # 开头的不算相对链接，返回 null。
 */
export function resolveRelative(baseDir: string, href: string): string | null {
  const h = href.trim();
  if (!h || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('/') || h.startsWith('#')) return null;
  const parts = baseDir.split('/').filter(Boolean);
  for (const seg of h.split(/[?#]/)[0].split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

export function fileUrl(path: string): string {
  return '/api/files/' + path.split('/').map(encodeURIComponent).join('/');
}

export function basename(path: string): string {
  const parts = path.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || path;
}

export function mediaKind(path: string): 'video' | 'image' | null {
  if (VIDEO.test(path)) return 'video';
  if (IMAGE.test(path)) return 'image';
  return null;
}

// 对话标题里的路径和链接（和 runner 的 sessionmeta.ts 同一套规则；旧标题是在这条规则之前起的）
const TITLE_URL = /https?:\/\/[^\s，。；、）)”"]+/g;
const TITLE_PATH = /(?:~|\.{1,2})?\/?(?:data|operations|\.video-core|\.agents|templates)\/[^\s，。；;、）)”"]*|\/(?:Users|home|workspace|tmp|var|private)\/[^\s，。；;、）)”"]*/g;
const TITLE_EDGE = /^[\s，。、：:；;,.!?！？…]+|[\s，。、：:；;,.!?！？…]+$/g;

/** 对话在界面上叫什么：标题去掉路径和链接；什么都不剩（或者还是 runner 的缺省“新会话”）就叫“新对话”。 */
export function sessionName(title: string | null | undefined): string {
  const t = (title || '').replace(TITLE_URL, ' ').replace(TITLE_PATH, ' ').replace(/\s+/g, ' ').replace(TITLE_EDGE, '');
  return !t || t === '新会话' ? '新对话' : t;
}

/** 工作区里常见成果文件的中文名（和“这条视频”面板的 FILE_LABEL 一致）。 */
const DOC_NAMES: Record<string, string> = {
  'topics.md': '选题对比',
  'brief.md': '选题说明',
  'script.md': '口播稿',
  'recording-guide.md': '录制指引',
  'storyboard.md': '分镜',
  'production-plan.md': '制作规划',
};

/**
 * 回复里的路径显示成引用标签：类别 + 名字，不露路径（路径放悬停提示）。
 * 成片写“成片 v001”，决策页写“决策页”，常见成果文件用中文名，其余去掉扩展名。
 */
export function pathTag(path: string): { kind: string; name: string } {
  const base = basename(path);
  const final = /^成片-v(\d+)\.\w+$/.exec(base);
  if (final) return { kind: '成片', name: `v${final[1].padStart(3, '0')}` };
  if (/\/decisions\/DEC-\d+\.md$/.test(path)) return { kind: '决策', name: '决策页' };
  if (DOC_NAMES[base]) return { kind: '文件', name: DOC_NAMES[base] };
  if (path.endsWith('/')) return { kind: '文件夹', name: base };
  const media = mediaKind(path);
  return { kind: media === 'video' ? '视频' : media === 'image' ? '图片' : '文件', name: base.replace(/\.[^.]+$/, '') || base };
}

/** 链接上显示的字：文件只显示文件名（完整路径放悬停提示），目录显示完整路径。 */
export function linkLabel(path: string): string {
  return path.endsWith('/') ? path : basename(path);
}

export interface PathMatch {
  start: number;
  end: number;
  path: string;
}

function trimMatch(path: string): string {
  let p = path;
  const ext = KNOWN_EXT.exec(p);
  if (ext) p = p.slice(0, ext.index + ext[0].length);
  p = p.replace(/[.,;:!?'"*_~]+$/, '');
  return p;
}

/** 在一段纯文本里找工作区路径。 */
export function findWorkspacePaths(text: string): PathMatch[] {
  const out: PathMatch[] = [];
  PATH_RE.lastIndex = 0;
  for (let m = PATH_RE.exec(text); m; m = PATH_RE.exec(text)) {
    const path = trimMatch(m[1]);
    const norm = normalizeWorkspacePath(path);
    if (!norm) continue;
    const prefix = m[0].length - m[1].length;
    out.push({ start: m.index, end: m.index + prefix + path.length, path: norm });
  }
  return out;
}
