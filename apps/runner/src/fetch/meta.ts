// meta.json：字段名和 yt-dlp 的 info dict 对齐，加上我们的 status、platform、source_url、files、fetched_at、method、error_code、customer_message；
// 旧字段（resolved_url、desc、author、published_at、duration_s、stats）兼容一版，之后删。
import { isoTime } from '../util.ts';
import type { ErrorCode, Meta, OutputFile, Platform, VideoInfo } from './types.ts';

/** unix 秒 → YYYYMMDD（按 UTC，同 yt-dlp）。 */
export function uploadDate(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp)) return null;
  return new Date(timestamp * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

export type MetaInput = {
  platform: Platform | null;
  source_url: string | null;
  extractor: string | null;
  method: string;
  info: VideoInfo | null;
  /** 没有完整元数据时（失败）也尽量给出的作品编号和页面地址。 */
  id?: string | null;
  webpage_url?: string | null;
  files: OutputFile[];
  fetchedAt: number;
  error?: { code: ErrorCode; message: string } | null;
  reused?: boolean;
};

/** 拼 meta.json（键的顺序固定：状态 → yt-dlp 字段 → 我们的 → 旧字段）。 */
export function buildMeta(m: MetaInput): Meta {
  const i = m.info;
  const webpage = i?.webpage_url ?? m.webpage_url ?? null;
  const meta: Meta = {
    status: m.error ? 'needs_upload' : 'ok',
    platform: m.platform,
    source_url: m.source_url,
    webpage_url: webpage,
    extractor: m.extractor,
    id: i?.id || m.id || null,
    title: i?.title ?? null,
    description: i?.description ?? null,
    uploader: i?.uploader ?? null,
    uploader_id: i?.uploader_id ?? null,
    timestamp: i?.timestamp ?? null,
    upload_date: uploadDate(i?.timestamp ?? null),
    duration: i?.duration ?? null,
    width: i?.width ?? null,
    height: i?.height ?? null,
    view_count: i?.view_count ?? null,
    like_count: i?.like_count ?? null,
    comment_count: i?.comment_count ?? null,
    repost_count: i?.repost_count ?? null,
    collect_count: i?.collect_count ?? null,
    tags: i?.tags ?? [],
    thumbnail: i?.thumbnail ?? null,
    files: m.files,
    fetched_at: isoTime(m.fetchedAt),
    method: m.method,
    ...(m.reused ? { reused: true as const } : {}),
    ...(m.error ? { error_code: m.error.code, customer_message: m.error.message } : {}),
    resolved_url: webpage,
    desc: i?.description ?? null,
    author: { name: i?.uploader ?? null, id: i?.uploader_id ?? null },
    published_at: i?.timestamp ? isoTime(i.timestamp * 1000) : null,
    duration_s: i?.duration ?? null,
    stats: { likes: i?.like_count ?? null, comments: i?.comment_count ?? null, shares: i?.repost_count ?? null, collects: i?.collect_count ?? null },
  };
  return meta;
}
