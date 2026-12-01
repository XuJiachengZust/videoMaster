// 链接导入的核心类型：平台、错误码、退出码、标准元数据（字段名和 yt-dlp 的 info dict 对齐）、可下载的流、meta.json；
// 网页文章的站点、提取结果和 meta.json。接口见 docs/mvp.md“链接导入对标视频（vc fetch）”“知识库”；provider 接口在 provider.ts。

export const PLATFORMS = ['douyin', 'xiaohongshu', 'bilibili', 'youtube', 'shipinhao', 'other'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const ERROR_CODES = [
  'login_required',
  'captcha',
  'expired_or_private',
  'not_video',
  'unsupported',
  'parse_changed',
  'network',
  'rate_limited',
  'too_large',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** 退出码：0 成功；2 需要客户上传；3 链接无效或不支持；4 网络错误。 */
export type ExitCode = 0 | 2 | 3 | 4;

export function exitCodeFor(code: ErrorCode | null): ExitCode {
  if (!code) return 0;
  if (code === 'unsupported') return 3;
  if (code === 'network') return 4;
  return 2;
}

/** 失败的细分原因，只用来挑给客户的话。 */
export type FailHint =
  /** 要会员、付费、充电，或番剧、课程这类内容。 */
  | 'restricted'
  /** 年龄限制。 */
  | 'age'
  /** 地区限制。 */
  | 'region'
  /** 直播、预告。 */
  | 'live'
  /** 播放列表、频道、主页，不是单条视频。 */
  | 'not_single'
  /** 服务器没装 yt-dlp 这类后端。 */
  | 'backend_missing'
  /** 链接指向的是文件（PDF、压缩包……），不是网页。 */
  | 'file';

/** 抓取中途停下来的原因。allowDownload：知道作者允不允许下载时带上（决定让客户“保存到本地”还是录屏）。 */
export class FetchFail extends Error {
  readonly code: ErrorCode;
  readonly allowDownload: boolean | null;
  readonly hint: FailHint | null;
  /** 网络错误已经在后端（yt-dlp）里重试过了，外面不再重试。 */
  readonly retried: boolean;
  constructor(code: ErrorCode, message: string, opts: { allowDownload?: boolean | null; hint?: FailHint | null; retried?: boolean } = {}) {
    super(message);
    this.code = code;
    this.allowDownload = opts.allowDownload ?? null;
    this.hint = opts.hint ?? null;
    this.retried = opts.retried ?? false;
  }
}

/**
 * 标准元数据：字段名、单位和 yt-dlp 的 info dict 一致（timestamp 是秒，duration 是秒，不知道的为 null）。
 * collect_count（收藏数）是我们加的，yt-dlp 没有。
 */
export type VideoInfo = {
  id: string;
  title: string | null;
  description: string | null;
  uploader: string | null;
  uploader_id: string | null;
  timestamp: number | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  view_count: number | null;
  like_count: number | null;
  comment_count: number | null;
  repost_count: number | null;
  collect_count: number | null;
  tags: string[];
  thumbnail: string | null;
  webpage_url: string;
};

/** 一个可下载的地址（按顺序试）和下载时要带的请求头。 */
export type Source = { urls: string[]; headers?: Record<string, string> };

export type Track = Source & {
  codec?: string | null;
  width?: number | null;
  height?: number | null;
  /** 码率（bit/s）。 */
  bitrate?: number | null;
  /** 文件大小（字节），知道才有。 */
  bytes?: number | null;
};

/** 外部后端（yt-dlp）自己下载时的结果，路径相对输出目录。 */
export type ExternalFiles = { video: string; cover?: string; captions?: string };

/** 怎么下载：单个文件、音视频分轨（下载后 ffmpeg 合并）、交给外部后端（yt-dlp）。 */
export type MediaPlan =
  | { kind: 'progressive'; video: Track }
  | { kind: 'split'; video: Track; audio: Track }
  | {
      kind: 'external';
      /** 估计的大小（字节），不知道为 null。 */
      bytes: number | null;
      /** canary 用来确认流地址能用的一个地址。 */
      probe?: Source;
      download: (dir: string) => Promise<ExternalFiles>;
    };

export type SubtitleFormat = 'srt' | 'vtt' | 'bilibili-json' | 'douyin-utterances';

/** 平台自带字幕：给地址或直接给内容。provider 按偏好排好顺序，取第一个能拿到的。 */
export type Subtitle = { lang: string; format: SubtitleFormat; url?: string; data?: string; headers?: Record<string, string> };

/** provider.extract() 的结果：元数据 + 怎么下载 + 封面 + 字幕。 */
export type Extraction = {
  info: VideoInfo;
  media: MediaPlan;
  cover?: Source;
  subtitles: Subtitle[];
  /** 作者允不允许下载；不知道为 null。 */
  allowDownload: boolean | null;
  /** 和 provider 缺省不同的取法（比如小红书退到 yt-dlp），写进 meta.method。 */
  method?: string;
  /** 和 provider 缺省不同的解析器名，写进 meta.extractor。 */
  extractor?: string;
};

/** 输出目录里的文件名。 */
export type OutputFile = 'video.mp4' | 'cover.jpg' | 'captions.srt';

/** meta.json：yt-dlp 对齐的字段 + 我们自己的字段 + 旧字段（兼容一版，之后删）。 */
export type Meta = {
  status: 'ok' | 'needs_upload';
  platform: Platform | null;
  source_url: string | null;
  // —— 和 yt-dlp 对齐 ——
  webpage_url: string | null;
  extractor: string | null;
  id: string | null;
  title: string | null;
  description: string | null;
  uploader: string | null;
  uploader_id: string | null;
  timestamp: number | null;
  /** YYYYMMDD（按 UTC，同 yt-dlp）。 */
  upload_date: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  view_count: number | null;
  like_count: number | null;
  comment_count: number | null;
  repost_count: number | null;
  collect_count: number | null;
  tags: string[];
  thumbnail: string | null;
  // —— 我们的 ——
  files: OutputFile[];
  fetched_at: string;
  method: string;
  /** 同一个作品之前已经成功下过、文件还在，这次直接复用。 */
  reused?: true;
  error_code?: ErrorCode;
  customer_message?: string;
  // —— 旧字段（兼容一版） ——
  resolved_url: string | null;
  desc: string | null;
  author: { name: string | null; id: string | null };
  published_at: string | null;
  duration_s: number | null;
  stats: { likes: number | null; comments: number | null; shares: number | null; collects: number | null };
};

/** 次数之类的“1.2万”“3w”“10+”转成数字；解析不了为 null。 */
export function parseCount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*([\d.]+)\s*(万|w|W|亿)?\+?\s*$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const mult = m[2] === '亿' ? 1e8 : m[2] ? 1e4 : 1;
  return Math.round(n * mult);
}

/** 非空字符串，否则 null。 */
export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 有限数字，否则 null。 */
export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 空的元数据（provider 解析时从它开始填）。 */
export function emptyInfo(id: string, webpageUrl: string): VideoInfo {
  return {
    id,
    title: null,
    description: null,
    uploader: null,
    uploader_id: null,
    timestamp: null,
    duration: null,
    width: null,
    height: null,
    view_count: null,
    like_count: null,
    comment_count: null,
    repost_count: null,
    collect_count: null,
    tags: [],
    thumbnail: null,
    webpage_url: webpageUrl,
  };
}

// ---------- 网页文章 ----------

/** 文章来源：公众号文章、其他网页。 */
export const ARTICLE_SITES = ['wechat', 'web'] as const;
export type ArticleSite = (typeof ARTICLE_SITES)[number];

/** 文章 provider 提取出来的内容。 */
export type Article = {
  title: string | null;
  /** 署名作者。 */
  author: string | null;
  /** 来源：公众号名、网站名。 */
  site_name: string | null;
  /** 发布时间，unix 秒。 */
  timestamp: number | null;
  description: string | null;
  /** 正文 Markdown（图片只是原地址的链接）。 */
  markdown: string;
  /** 正文里的图片地址。 */
  images: string[];
  /** 首图地址（下载成 cover.jpg）。 */
  thumbnail: string | null;
  /** 页面声明的正式地址。 */
  canonical_url: string | null;
};

export type ArticleFile = 'article.md' | 'cover.jpg';

/** 网页文章的 meta.json（字段名尽量和视频的 meta.json 一致）。 */
export type ArticleMeta = {
  status: 'ok' | 'needs_upload';
  kind: 'article';
  site: ArticleSite | null;
  source_url: string;
  /** 实际读到的页面地址（跟随跳转之后）。 */
  webpage_url: string | null;
  extractor: string | null;
  /** 公众号文章的编号；其他网页为 null。 */
  id: string | null;
  title: string | null;
  author: string | null;
  site_name: string | null;
  timestamp: number | null;
  /** 发布时间（+08:00）。 */
  published_at: string | null;
  description: string | null;
  thumbnail: string | null;
  images: string[];
  word_count: number | null;
  files: ArticleFile[];
  fetched_at: string;
  method: string;
  error_code?: ErrorCode;
  customer_message?: string;
};
