// B 站：先普通请求视频页（固定桌面 UA），读页面内嵌的 window.__INITIAL_STATE__（元数据）和 window.__playinfo__（播放地址）；
// 没有内嵌播放地址时用无头浏览器打开页面，读页面自己（由它自己的脚本签名）请求回来的 playurl。我们自己不算 WBI 签名。
// 视频选兼容性最好的（avc／h264 优先，同编码取分辨率、码率高的），音频取码率最高的 aac，带 Referer 下载后 ffmpeg 合并。
// 要登录、大会员、充电专属、付费、番剧课程、地区限制的请客户上传。公开 CC 字幕：页面数据或页面自己请求的 player/v2 里有就取。
import { DESKTOP_UA, embeddedJson, getPage } from '../http.ts';
import { host, isHost } from '../links.ts';
import type { Provider } from '../provider.ts';
import { emptyInfo, FetchFail, num, str, type Extraction, type MediaPlan, type Subtitle, type Track } from '../types.ts';

const REFERER = 'https://www.bilibili.com/';
const HEADERS = { Referer: REFERER, 'User-Agent': DESKTOP_UA };
const BVID = /^BV[0-9A-Za-z]{10}$/;
const AVID = /^av(\d+)$/i;
/** 视频编码偏好：avc（h264）兼容性最好，其次 hevc，最后 av1。codecid：7 avc、12 hevc、13 av1。 */
const CODEC_RANK: Record<number, number> = { 7: 0, 12: 1, 13: 2 };

const https = (u: unknown): string | null => {
  const s = str(u);
  if (!s) return null;
  return s.startsWith('//') ? `https:${s}` : s.replace(/^http:\/\//, 'https://');
};
const urlsOf = (x: any): string[] =>
  [x?.baseUrl ?? x?.base_url, ...(x?.backupUrl ?? x?.backup_url ?? [])].filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u));

function codecRank(v: any): number {
  const id = num(v.codecid);
  if (id !== null && id in CODEC_RANK) return CODEC_RANK[id];
  const c = String(v.codecs ?? '');
  return /^avc/.test(c) ? 0 : /^(hev|hvc)/.test(c) ? 1 : 2;
}

/** 播放地址（playurl 的 data）→ 下载方案。只有试看、只有分段 flv 的都不行。 */
export function pickBiliStreams(play: Record<string, any>, duration: number | null): MediaPlan {
  if ((play.accept_description ?? []).some((d: unknown) => typeof d === 'string' && d.includes('试看')) || Number(play.is_preview) === 1) {
    throw new FetchFail('login_required', '只有试看片段（要付费或会员）', { hint: 'restricted' });
  }
  const videos: any[] = (play.dash?.video ?? []).filter((v: any) => urlsOf(v).length);
  const audios: any[] = (play.dash?.audio ?? []).filter((a: any) => urlsOf(a).length);
  if (videos.length && audios.length) {
    videos.sort((a, b) => codecRank(a) - codecRank(b) || (num(b.height) ?? 0) - (num(a.height) ?? 0) || (num(b.bandwidth) ?? 0) - (num(a.bandwidth) ?? 0));
    audios.sort((a, b) => (num(b.bandwidth) ?? 0) - (num(a.bandwidth) ?? 0));
    const v = videos[0];
    const a = audios[0];
    const estimate = (t: any) => num(t.size) ?? (duration && num(t.bandwidth) ? Math.round((num(t.bandwidth)! / 8) * duration) : null);
    const video: Track = { urls: urlsOf(v), headers: HEADERS, codec: str(v.codecs), width: num(v.width), height: num(v.height), bitrate: num(v.bandwidth), bytes: estimate(v) };
    const audio: Track = { urls: urlsOf(a), headers: HEADERS, codec: str(a.codecs), bitrate: num(a.bandwidth), bytes: estimate(a) };
    return { kind: 'split', video, audio };
  }
  const durl: any[] = play.durl ?? [];
  if (durl.length === 1 && str(durl[0]?.url)) {
    return { kind: 'progressive', video: { urls: [durl[0].url, ...(durl[0].backup_url ?? [])], headers: HEADERS, bytes: num(durl[0].size) } };
  }
  if (durl.length > 1) throw new FetchFail('parse_changed', `播放地址是 ${durl.length} 段 flv，暂不支持`);
  throw new FetchFail('parse_changed', '播放地址里没有可用的音视频流');
}

/** playurl 返回的 code → 停止原因（0 返回 null）。 */
function playError(body: Record<string, any>): FetchFail | null {
  const code = num(body?.code);
  if (code === 0) return null;
  const msg = str(body?.message) ?? '';
  if (code === -10403 || /地区/.test(msg)) return new FetchFail('expired_or_private', `地区限制：${msg}`, { hint: 'region' });
  if (code === 87007 || code === 87008 || /充电|大会员|付费/.test(msg)) return new FetchFail('login_required', `要会员或付费：${msg}`, { hint: 'restricted' });
  if (code === -101 || code === -403) return new FetchFail('login_required', `要登录：${msg}`);
  if (code === -404 || code === 62002 || code === 62004) return new FetchFail('expired_or_private', `视频不存在或不公开：${msg}`);
  if (code === -412 || code === -352) return new FetchFail('captcha', `被风控拦下：${msg}`);
  return new FetchFail('parse_changed', `playurl 返回 ${code}：${msg}`);
}

/** 公开 CC 字幕（subtitle_url），中文排前面。 */
export function biliSubtitles(list: unknown): Subtitle[] {
  const subs: Subtitle[] = [];
  for (const s of Array.isArray(list) ? list : []) {
    const url = https(s?.subtitle_url);
    if (url) subs.push({ lang: str(s.lan) ?? 'zh', format: 'bilibili-json', url, headers: HEADERS });
  }
  const zh = (s: Subtitle) => (/^(ai-)?zh/i.test(s.lang) ? 0 : 1);
  return subs.sort((a, b) => zh(a) - zh(b));
}

export type BiliPage = { state: Record<string, any>; playinfo: Record<string, any> | null };

/** 视频页 HTML → 内嵌数据。风控页、要登录、删了、结构变了都抛 FetchFail。 */
export function parseBiliPage(html: string): BiliPage {
  const state = embeddedJson(html, '__INITIAL_STATE__');
  if (!state) {
    if (/_riskdata_|v_voucher/.test(html)) throw new FetchFail('captcha', 'B 站风控（请求太频繁）');
    throw new FetchFail('parse_changed', '页面里没有 __INITIAL_STATE__');
  }
  const trueCode = num(state.error?.trueCode ?? state.error?.code);
  if (trueCode === -403) throw new FetchFail('login_required', '这条视频要登录才能看');
  if (trueCode === -404) throw new FetchFail('expired_or_private', '视频不存在、已删除，或者有地区限制');
  if (!state.videoData) throw new FetchFail('parse_changed', '__INITIAL_STATE__ 里没有 videoData');
  const raw = embeddedJson(html, '__playinfo__');
  return { state, playinfo: raw?.data && typeof raw.data === 'object' ? raw.data : null };
}

/** 内嵌数据 → 标准元数据（分 P 时 id 加 _pN、标题加 pNN 分P名，同 yt-dlp）。 */
export function biliInfo(page: BiliPage, part: number | undefined): { extraction: Omit<Extraction, 'media'>; cid: number; duration: number | null } {
  const { state } = page;
  const v = state.videoData;
  const pages: any[] = Array.isArray(v.pages) ? v.pages : [];
  const index = (part ?? 1) - 1;
  if (part && !pages[index]) throw new FetchFail('expired_or_private', `这条视频没有第 ${part} P`);
  const p = pages[index] ?? {};
  const multi = pages.length > 1;
  const bvid = String(v.bvid);
  const cid = num(p.cid) ?? num(v.cid);
  if (!cid) throw new FetchFail('parse_changed', '找不到 cid');
  if (v.is_upower_exclusive || Number(v.rights?.pay) === 1 || Number(v.rights?.ugc_pay) === 1 || Number(v.rights?.arc_pay) === 1) {
    throw new FetchFail('login_required', '充电专属或付费视频', { hint: 'restricted' });
  }
  const dim = p.dimension ?? v.dimension ?? {};
  const rotate = Number(dim.rotate) === 1;
  const duration = num(p.duration) ?? num(v.duration);
  const title = str(v.title);
  const webpage = `https://www.bilibili.com/video/${bvid}/${part ? `?p=${part}` : ''}`;
  return {
    cid,
    duration,
    extraction: {
      info: {
        ...emptyInfo(`${bvid}${part ? `_p${part}` : ''}`, webpage),
        title: multi && title ? `${title} p${String(index + 1).padStart(2, '0')} ${str(p.part) ?? ''}`.trim() : title,
        description: str(v.desc),
        uploader: str(state.upData?.name) ?? str(v.owner?.name),
        uploader_id: str(String(state.upData?.mid ?? v.owner?.mid ?? '')),
        timestamp: num(v.pubdate),
        duration,
        width: num(rotate ? dim.height : dim.width),
        height: num(rotate ? dim.width : dim.height),
        view_count: num(v.stat?.view),
        like_count: num(v.stat?.like),
        comment_count: num(v.stat?.reply),
        repost_count: num(v.stat?.share),
        collect_count: num(v.stat?.favorite),
        tags: Array.isArray(state.tags) ? state.tags.map((t: any) => str(t?.tag_name)).filter((t: string | null): t is string => Boolean(t)) : [],
        thumbnail: https(v.pic),
      },
      cover: https(v.pic) ? { urls: [https(v.pic)!], headers: HEADERS } : undefined,
      subtitles: biliSubtitles(v.subtitle?.list),
      allowDownload: null,
    },
  };
}

export const bilibili: Provider = {
  platform: 'bilibili',
  extractor: 'BiliBili',
  method: 'bilibili-page-playinfo',
  app: { name: 'B 站' },

  match(u) {
    if (host(u) === 'b23.tv' || isHost(u, 'b23.tv')) return { platform: 'bilibili', url: u.toString(), short: true };
    if (!isHost(u, 'bilibili.com')) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'bangumi' || parts[0] === 'cheese') {
      return { platform: 'bilibili', url: u.toString(), reject: { code: 'login_required', message: '番剧、课程不支持', hint: 'restricted' } };
    }
    if (parts[0] === 'video' && parts[1] && (BVID.test(parts[1]) || AVID.test(parts[1]))) {
      const p = Number(u.searchParams.get('p'));
      return { platform: 'bilibili', url: u.toString(), id: parts[1], ...(Number.isInteger(p) && p > 0 ? { part: p } : {}) };
    }
    return { platform: 'bilibili', url: u.toString(), reject: { code: 'unsupported', message: '不是 B 站单条视频的链接', hint: 'not_single' } };
  },

  async extract(ref, ctx) {
    const pageUrl = `https://www.bilibili.com/video/${ref.id}/${ref.part ? `?p=${ref.part}` : ''}`;
    const html = (
      await getPage(pageUrl, ctx.http, {
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9' },
        sameHostHops: 1,
        blockedStatus: [412],
        stop: (u) => (/^\/bangumi\//.test(u.pathname) ? new FetchFail('login_required', '跳到了番剧页', { hint: 'restricted' }) : null),
      })
    ).text;
    const page = parseBiliPage(html);
    const { extraction, cid, duration } = biliInfo(page, ref.part);
    let play = page.playinfo;
    let subtitles = extraction.subtitles;
    let method = bilibili.method;
    if (!play) {
      // 页面没内嵌播放地址：让浏览器打开同一页，读它自己请求回来的 playurl（和带字幕列表的 player/v2）
      method = 'bilibili-browser-playurl';
      const forCid = new RegExp(`[?&]cid=${cid}(&|$)`);
      const got = await ctx.browser(pageUrl, [
        { name: 'playurl', test: (u) => /\/x\/player\/(wbi\/)?playurl\?/.test(u) && forCid.test(u), required: true },
        { name: 'player', test: (u) => /\/x\/player\/(wbi\/)?v2\?/.test(u) && forCid.test(u) },
      ]);
      const body = got.json.playurl as Record<string, any> | undefined;
      if (!body) {
        if (got.captcha || /验证码|安全验证/.test(got.text)) throw new FetchFail('captcha', 'B 站出了验证');
        throw new FetchFail('parse_changed', '等了 25 秒没等到页面请求 playurl');
      }
      const stop = playError(body);
      if (stop) throw stop;
      play = body.data ?? body.result ?? null;
      const player = got.json.player as Record<string, any> | undefined;
      if (!subtitles.length) subtitles = biliSubtitles(player?.data?.subtitle?.subtitles);
      if (player?.data?.need_login_subtitle) ctx.log('B 站说字幕要登录才给，不取');
    }
    if (!play) throw new FetchFail('parse_changed', '没有播放地址');
    return { ...extraction, media: pickBiliStreams(play, duration), subtitles, method };
  },

  tests: [
    {
      name: '单 P 公开视频（yt-dlp 的测试用例）',
      url: 'https://www.bilibili.com/video/BV13x41117TL',
      expect: { id: 'BV13x41117TL', title: '阿滴英文｜英文歌分享#6 "Closer', uploader: '阿滴英文', uploader_id: '65880958', timestamp: 1488353834, duration: Number },
    },
    {
      name: '分 P 视频的第 1 P（yt-dlp 的测试用例）',
      url: 'https://www.bilibili.com/video/BV1bK411W797?p=1',
      expect: { id: 'BV1bK411W797_p1', title: /^物语中的人物是如何吐槽自己的OP的 p01 /, duration: Number },
    },
  ],
};
