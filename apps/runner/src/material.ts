// 素材记录 = 知识库条目（客户库 material 表）。上传的文件、平台视频链接、网页文章都是一条。
// 这里只放类型和纯函数；排队处理在 materials.ts，知识库的导入流水线在 knowledge/。
import { extname } from 'node:path';
import { isoTime } from './util.ts';

export type StepStatus = 'running' | 'done' | 'skipped' | 'error';
export type Step = { name: string; status: StepStatus; detail: string };
export type MaterialKind = 'video' | 'audio' | 'image' | 'doc' | 'other';
/** stored：只保存不处理（文档）；needs_upload：导入停在边界上（要登录、验证码……），请客户上传。 */
export type MaterialStatus = 'stored' | 'queued' | 'processing' | 'done' | 'error' | 'needs_upload';
/** 知识库的来源：上传的文件、平台视频链接、网页文章。 */
export type MaterialOrigin = 'upload' | 'link' | 'article';
/** 怎么进来的：网页上传接口、扫描 uploads/ 发现、从旧 materials.json 迁来、贴链接。 */
export type MaterialVia = 'web' | 'scan' | 'legacy' | 'link';
/** keep：处理完不删视频（--refetch 新导入的）；refetch：已处理过的条目只重新下载视频。 */
export type MaterialJob = 'keep' | 'refetch';

/** 导入不了的链接条目由客户上传视频补上：原文件名、存放路径（相对工作区，处理完删）、大小、时间。 */
export type CustomerUpload = { name: string; file: string; size: number; uploadedAt: string };

export type KnowledgeStats = { views: number | null; likes: number | null; comments: number | null; shares: number | null; collects: number | null };

export type Material = {
  id: string;
  name: string;
  kind: MaterialKind;
  scope: string;
  /** 上传的文件：文件路径；链接、文章：条目目录 data/media/_knowledge/<编号>。 */
  path: string;
  size: number;
  created: string;
  status: MaterialStatus;
  steps: Step[];
  meta: { duration?: number | null; width?: number | null; height?: number | null; fps?: number | null; has_audio?: boolean };
  outputs: Record<string, string>;
  thumbnail?: string;
  error?: string | null;
  origin: MaterialOrigin;
  via: MaterialVia;
  // —— 知识库字段（mvp.md“知识库”）——
  platform: string | null;
  sourceUrl: string | null;
  title: string | null;
  uploader: string | null;
  publishedAt: string | null;
  duration: number | null;
  stats: KnowledgeStats | null;
  cover: string | null;
  /** 字幕、转写、正文等文本文件（相对工作区）。 */
  texts: string[];
  /** 联系表（相对工作区）。 */
  sheets: string[];
  videoDeleted: boolean;
  /** 用在了哪些视频（CNT）和模板（STY）。 */
  usedBy: string[];
  errorCode: string | null;
  /** 停下来时直接发给客户的一句话。 */
  customerMessage: string | null;
  job: MaterialJob | null;
  /** 重新导入的视频保留到什么时候（之后定时任务删）。 */
  keepUntil: string | null;
  /** 文字的字数（文章正文、文档抽出的文字、字幕或转写；汉字一个算一个，英文按词）；没有文字为 null。 */
  chars: number | null;
  /** 客户上传补上的视频（链接导入不了时）；没有为 null。 */
  customerUpload: CustomerUpload | null;
};

/** 归属：_inbox（还没归到哪条视频）或内容编号。 */
export const SCOPE = /^(CNT|EXP|RES)-\d{4,}$/;
export const INBOX = '_inbox';

const KINDS: Record<Exclude<MaterialKind, 'other'>, string[]> = {
  video: ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'],
  audio: ['.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg'],
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic'],
  doc: ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.csv', '.txt', '.md', '.json', '.srt'],
};

export function kindOf(name: string): MaterialKind {
  const ext = extname(name).toLowerCase();
  for (const [kind, exts] of Object.entries(KINDS)) if (exts.includes(ext)) return kind as MaterialKind;
  return 'other';
}

/** 保留中文和常见字符，去掉路径、控制字符和开头的点。 */
export function safeName(name: string): string {
  let base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  base = base.normalize('NFC').trim().replace(/[\x00-\x1f\x7f/:*?"<>|]/g, '_').replace(/^\.+/, '');
  return [...base].slice(0, 120).join('') || 'upload';
}

/** 新记录：知识库字段都给空值。 */
export function newMaterial(fields: Pick<Material, 'id' | 'name' | 'kind' | 'scope' | 'path' | 'size' | 'status' | 'origin' | 'via'> & Partial<Material>): Material {
  return {
    created: isoTime(),
    steps: [],
    meta: {},
    outputs: {},
    platform: null,
    sourceUrl: null,
    title: fields.name,
    uploader: null,
    publishedAt: null,
    duration: null,
    stats: null,
    cover: null,
    texts: [],
    sheets: [],
    videoDeleted: false,
    usedBy: [],
    errorCode: null,
    customerMessage: null,
    job: null,
    keepUntil: null,
    chars: null,
    customerUpload: null,
    ...fields,
  };
}

/** 还没处理完（排队或正在处理）。 */
export const pending = (m: Pick<Material, 'status'>) => m.status === 'queued' || m.status === 'processing';

/** 导入失败（停在边界上，或处理出错）。 */
export const failed = (m: Pick<Material, 'status'>) => m.status === 'needs_upload' || m.status === 'error';
