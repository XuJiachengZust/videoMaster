// 抖音：无头浏览器以匿名访客打开 https://www.douyin.com/video/<id>，读页面自己请求的 /aweme/v1/web/aweme/detail/ 返回，
// 选分辨率最高的 h264 流，带 Referer: https://www.douyin.com/ 下载。作品数据里有字幕就取（同 yt-dlp 的 _get_subtitles）。
import { isHost } from '../links.ts';
import type { LinkRef, Provider } from '../provider.ts';
import { emptyInfo, FetchFail, num, parseCount, str, type Extraction, type Subtitle, type SubtitleFormat, type Track } from '../types.ts';

export const DOUYIN_REFERER = 'https://www.douyin.com/';
const DIGITS = /^\d{6,30}$/;

/**
 * 真弹了验证：页面去要验证码题目（captcha/get、verify.*.com）。
 * 只加载 verifycenter 的 SDK 脚本（rmc-nocaptcha 之类）不算：正常访问也会加载，detail 照样会来。
 */
export const CAPTCHA_API = /\/captcha\/(get|verify)\b|\/\/verify\.(zijieapi|snssdk|douyin)\.com\//i;

const urlsOf = (addr: any): string[] => (Array.isArray(addr?.url_list) ? addr.url_list.filter((u: unknown): u is string => typeof u === 'string' && /^https?:\/\//.test(u)) : []);

export type DouyinStream = Track & { gear: string | null; h264: boolean };

/** bit_rate 里分辨率最高的 h264（同分辨率取码率高的）；没有 h264 就退到 play_addr_h264、play_addr。 */
export function pickDouyinStream(video: Record<string, any> | null | undefined): DouyinStream | null {
  const rates: any[] = Array.isArray(video?.bit_rate) ? video!.bit_rate : [];
  const h264 = rates
    .filter((b) => b && !Number(b.is_h265) && !Number(b.is_bytevc1) && !/h265|bytevc1|hevc/i.test(String(b.video_codec_type ?? b.gear_name ?? '')) && urlsOf(b.play_addr).length)
    .map(
      (b): DouyinStream => ({
        urls: urlsOf(b.play_addr),
        width: num(b.play_addr?.width),
        height: num(b.play_addr?.height),
        bitrate: num(b.bit_rate),
        bytes: num(b.play_addr?.data_size),
        codec: 'h264',
        gear: str(b.gear_name),
        h264: true,
      }),
    )
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
  if (h264.length) return h264[0];
  for (const [addr, isH264] of [
    [video?.play_addr_h264, true],
    [video?.play_addr, !Number(video?.is_h265)],
  ] as const) {
    if (urlsOf(addr).length) {
      return { urls: urlsOf(addr), width: num(addr.width), height: num(addr.height), bitrate: null, bytes: num(addr.data_size), codec: isH264 ? 'h264' : null, gear: null, h264: isH264 };
    }
  }
  return null;
}

const CAPTION_EXT: Record<string, SubtitleFormat> = { srt: 'srt', webvtt: 'vtt', vtt: 'vtt' };

/** 作品数据里的字幕，取法和顺序同 yt-dlp：interaction_stickers 的自动字幕 → video.cla_info → video.subtitleInfos。中文排前面。 */
export function douyinSubtitles(a: Record<string, any>): Subtitle[] {
  const headers = { Referer: DOUYIN_REFERER };
  const out: Subtitle[] = [];
  for (const sticker of Array.isArray(a.interaction_stickers) ? a.interaction_stickers : []) {
    for (const c of sticker?.auto_video_caption_info?.auto_captions ?? []) {
      const url = urlsOf(c?.url)[0];
      if (url) out.push({ lang: str(c.language) ?? 'zh', format: 'douyin-utterances', url, headers });
    }
  }
  if (!out.length) {
    for (const c of a.video?.cla_info?.caption_infos ?? []) {
      const format = CAPTION_EXT[String(c?.Format ?? '').toLowerCase()];
      if (c?.url && format) out.push({ lang: str(c.lang) ?? 'zh', format, url: c.url, headers });
    }
  }
  if (!out.length) {
    for (const c of a.video?.subtitleInfos ?? []) {
      const format = CAPTION_EXT[String(c?.Format ?? '').toLowerCase()] ?? 'vtt';
      if (c?.Url) out.push({ lang: str(c.LanguageCodeName) ?? 'zh', format, url: c.Url, headers });
    }
  }
  const zh = (s: Subtitle) => (/^(zh|cmn)/i.test(s.lang) ? 0 : 1);
  return out.sort((x, y) => zh(x) - zh(y));
}

/** aweme/detail 的返回 → Extraction。图文、删了或不公开、结构变了都抛 FetchFail。 */
export function parseDouyinDetail(json: unknown): Extraction {
  const body = json as Record<string, any> | null;
  if (!body || typeof body !== 'object') throw new FetchFail('parse_changed', 'detail 不是 JSON 对象');
  const a = body.aweme_detail;
  if (!a) {
    const reason = str(body.filter_detail?.filter_reason) ?? str(body.filter_detail?.detail_msg) ?? str(body.status_msg);
    throw new FetchFail('expired_or_private', `作品打不开${reason ? `：${reason}` : ''}（status_code ${body.status_code ?? '无'}）`);
  }
  const allowDownload = typeof a.video_control?.allow_download === 'boolean' ? a.video_control.allow_download : null;
  const status = a.status ?? {};
  if (status.is_delete || status.is_prohibited || Number(status.private_status) > 0) {
    throw new FetchFail('expired_or_private', '作品已删除、被限制或不公开', { allowDownload });
  }
  // 图文：aweme_type 2／68／150，或者带 images
  if ((Array.isArray(a.images) && a.images.length) || [2, 68, 150].includes(Number(a.aweme_type))) {
    throw new FetchFail('not_video', `这是图文作品（aweme_type ${a.aweme_type}）`, { allowDownload });
  }
  const stream = pickDouyinStream(a.video);
  if (!stream) throw new FetchFail('parse_changed', 'detail 里没有可用的视频地址', { allowDownload });
  const id = String(a.aweme_id ?? '');
  const desc = str(a.desc);
  const tags = new Set<string>();
  for (const t of Array.isArray(a.text_extra) ? a.text_extra : []) {
    const name = str(t?.hashtag_name);
    if (name) tags.add(name);
  }
  for (const m of (desc ?? '').matchAll(/#([^\s#]+)/g)) tags.add(m[1]);
  const ms = num(a.video?.duration ?? a.duration);
  const st = a.statistics ?? {};
  const cover = [...urlsOf(a.video?.origin_cover), ...urlsOf(a.video?.cover)];
  return {
    info: {
      ...emptyInfo(id, `https://www.douyin.com/video/${id}`),
      title: str(a.item_title) ?? str(a.preview_title) ?? (desc ? desc.split('\n')[0].replace(/#[^\s#]+/g, '').trim() || null : null),
      description: desc,
      uploader: str(a.author?.nickname),
      uploader_id: str(a.author?.unique_id) ?? str(a.author?.short_id) ?? str(a.author?.sec_uid) ?? str(String(a.author?.uid ?? '')),
      timestamp: num(a.create_time),
      duration: ms && ms > 0 ? Math.round(ms / 10) / 100 : null,
      width: stream.width ?? null,
      height: stream.height ?? null,
      view_count: parseCount(st.play_count) || null,
      like_count: parseCount(st.digg_count),
      comment_count: parseCount(st.comment_count),
      repost_count: parseCount(st.share_count),
      collect_count: parseCount(st.collect_count),
      tags: [...tags],
      thumbnail: cover[0] ?? null,
    },
    media: { kind: 'progressive', video: { ...stream, headers: { Referer: DOUYIN_REFERER } } },
    cover: { urls: cover, headers: { Referer: DOUYIN_REFERER } },
    subtitles: douyinSubtitles(a),
    allowDownload,
  };
}

export const douyin: Provider = {
  platform: 'douyin',
  extractor: 'Douyin',
  method: 'douyin-web-detail',
  app: { name: '抖音', save: '点“分享”→“保存本地”' },

  match(u) {
    if (!isHost(u, 'douyin.com') && !isHost(u, 'iesdouyin.com')) return null;
    const url = u.toString();
    if (u.hostname.toLowerCase() === 'v.douyin.com') return { platform: 'douyin', url, short: true };
    const modal = u.searchParams.get('modal_id');
    if (modal && DIGITS.test(modal)) return { platform: 'douyin', url, id: modal };
    // douyin.com/video/<id>、iesdouyin.com/share/video/<id>；/note/ 是图文
    const parts = u.pathname.split('/').filter(Boolean);
    const i = parts.findIndex((p) => p === 'video' || p === 'note');
    if (i >= 0 && DIGITS.test(parts[i + 1] ?? '')) {
      const ref: LinkRef = { platform: 'douyin', url, id: parts[i + 1] };
      if (parts[i] === 'note') ref.reject = { code: 'not_video', message: '抖音图文作品' };
      return ref;
    }
    return { platform: 'douyin', url, reject: { code: 'unsupported', message: '不是抖音作品页' } };
  },

  async extract(ref, ctx) {
    const id = ref.id!;
    const page = await ctx.browser(
      `https://www.douyin.com/video/${id}`,
      [{ name: 'detail', test: (u) => u.includes('/aweme/v1/web/aweme/detail/') && u.includes(`aweme_id=${id}`), required: true }],
      { captchaApi: CAPTCHA_API },
    );
    if (page.json.detail !== undefined) return parseDouyinDetail(page.json.detail);
    if (page.captcha || /验证码|安全验证|拖动滑块|请完成验证/.test(page.text)) throw new FetchFail('captcha', '抖音出了验证');
    if (/\/login|passport/.test(page.finalUrl)) throw new FetchFail('login_required', `抖音要求登录：${page.finalUrl}`);
    if (/作品不存在|视频不存在|已删除|仅作者可见|私密/.test(page.text)) throw new FetchFail('expired_or_private', '作品不存在或不公开');
    throw new FetchFail('parse_changed', '等了 25 秒没等到页面请求 aweme/detail');
  },

  tests: [
    {
      name: '公开作品（调研用过的链接）',
      url: 'https://www.douyin.com/video/7660061608801996068',
      expect: { id: '7660061608801996068', title: '2026年爆款短视频 来看看！', uploader: '小宝的百货', uploader_id: '91338405505', duration: Number, width: Number, height: Number },
    },
  ],
};
