// 小红书：固定 iPhone Safari UA，用 Node 原生 fetch 请求一次带 xsec_token 的长链接（不跟随跳转），
// 解析页面里的 window.__INITIAL_STATE__ 取笔记数据和 h264 视频地址。不用无头浏览器（会被风控），不带 cookie、不换 UA 重试。
// 跳到登录页、验证码、“安全限制”、404（当前笔记暂时无法浏览）都立刻停。页面结构变了（parse_changed）时用 yt-dlp 跑同一条长链接作备用。
import { embeddedJson, getPage, IPHONE_UA, type Http } from '../http.ts';
import { isHost } from '../links.ts';
import type { Provider } from '../provider.ts';
import { emptyInfo, FetchFail, num, parseCount, str, type Extraction, type Track } from '../types.ts';
import { ytdlpExtraction } from '../ytdlp.ts';
import { maxBytes } from '../limits.ts';

const XHS_ID = /^[0-9a-f]{24}$/i;
const LOGIN_PAGE = /<title>[^<]*登录[^<]*<\/title>|website-login|class="login-container"|手机号登录|扫码登录/;
const CAPTCHA_PAGE = /滑块|安全验证|IP\s*存在风险|请完成验证|verifyType=/;
const GONE_PAGE = /当前笔记暂时无法浏览|笔记不存在|内容已删除|你访问的页面不见了/;
const HEADERS = { 'User-Agent': IPHONE_UA, Referer: 'https://www.xiaohongshu.com/' };

/** 取出 __INITIAL_STATE__。没有或解析不了返回 null。 */
export function parseXhsState(html: string): Record<string, any> | null {
  return embeddedJson(html, '__INITIAL_STATE__');
}

/** 页面里那条笔记：手机页在 noteData.data.noteData，桌面页在 note.noteDetailMap[id].note。 */
function findNote(state: Record<string, any>): Record<string, any> | null {
  const mobile = state.noteData?.data?.noteData;
  if (mobile && typeof mobile === 'object' && Object.keys(mobile).length) return mobile;
  const map = state.note?.noteDetailMap;
  if (map && typeof map === 'object') {
    for (const v of Object.values(map) as any[]) if (v?.note && Object.keys(v.note).length) return v.note;
  }
  return null;
}

/** 选分辨率最高的 h264 流（同分辨率取码率高的）。 */
export function pickXhsStream(video: Record<string, any> | null | undefined): (Track & { duration: number | null }) | null {
  const streams: any[] = video?.media?.stream?.h264 ?? [];
  const usable = streams.filter((s) => s && (s.masterUrl || s.backupUrls?.length));
  if (!usable.length) return null;
  usable.sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) || (b.videoBitrate ?? b.avgBitrate ?? 0) - (a.videoBitrate ?? a.avgBitrate ?? 0));
  const best = usable[0];
  const urls = [best.masterUrl, ...(best.backupUrls ?? [])].filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u));
  const ms = num(best.duration ?? best.videoDuration) ?? (video?.capa?.duration ? video.capa.duration * 1000 : null);
  return {
    urls,
    codec: 'h264',
    width: num(best.width),
    height: num(best.height),
    bitrate: num(best.videoBitrate ?? best.avgBitrate),
    bytes: num(best.size),
    duration: ms && ms > 0 ? Math.round(ms / 10) / 100 : null,
  };
}

/** 页面 HTML → Extraction。登录页、验证页、打不开的、图文笔记、结构变了，都抛 FetchFail。 */
export function parseXhsNote(html: string, pageUrl: string): Extraction {
  const state = parseXhsState(html);
  if (!state) {
    if (CAPTCHA_PAGE.test(html)) throw new FetchFail('captcha', '小红书出了验证页');
    if (LOGIN_PAGE.test(html)) throw new FetchFail('login_required', '小红书要求登录');
    if (GONE_PAGE.test(html)) throw new FetchFail('expired_or_private', '笔记打不开');
    throw new FetchFail('parse_changed', '页面里没有 __INITIAL_STATE__');
  }
  const note = findNote(state);
  if (!note) {
    if (state.noteData?.hasError || GONE_PAGE.test(html)) throw new FetchFail('expired_or_private', '笔记打不开（页面标了错误）');
    if (LOGIN_PAGE.test(html)) throw new FetchFail('login_required', '小红书要求登录');
    throw new FetchFail('parse_changed', '__INITIAL_STATE__ 里找不到笔记');
  }
  const id = str(note.noteId) ?? str(note.id);
  if (!id) throw new FetchFail('parse_changed', '笔记没有编号');
  if (note.type !== 'video') throw new FetchFail('not_video', `这条笔记是 ${String(note.type ?? '未知类型')}，不是视频`);
  const stream = pickXhsStream(note.video);
  if (!stream || !stream.urls.length) throw new FetchFail('parse_changed', '视频笔记里没有 h264 地址');
  const rawDesc = typeof note.desc === 'string' ? note.desc : '';
  const tags: string[] = Array.isArray(note.tagList) ? note.tagList.map((t: any) => str(t?.name)).filter((t: string | null): t is string => Boolean(t)) : [];
  const time = num(note.time);
  const info = note.interactInfo ?? {};
  const cover = [note.imageList?.[0]?.url, note.imageList?.[0]?.urlDefault, note.imageList?.[0]?.infoList?.[0]?.url].find(
    (u): u is string => typeof u === 'string' && /^https?:\/\//.test(u),
  );
  const { duration, ...track } = stream;
  return {
    info: {
      ...emptyInfo(id, pageUrl),
      title: str(note.title),
      // 正文里的话题标记 “#程序员节[话题]#” 换成 “#程序员节”
      description: rawDesc ? rawDesc.replace(/#([^#\n[]+)\[话题\]#/g, '#$1').trim() : null,
      uploader: str(note.user?.nickName ?? note.user?.nickname),
      uploader_id: str(note.user?.userId),
      timestamp: time && time > 0 ? Math.floor(time / 1000) : null,
      duration,
      width: stream.width ?? null,
      height: stream.height ?? null,
      like_count: parseCount(info.likedCount),
      comment_count: parseCount(info.commentCount),
      repost_count: parseCount(info.shareCount),
      collect_count: parseCount(info.collectedCount),
      tags,
      thumbnail: cover ?? null,
    },
    media: { kind: 'progressive', video: { ...track, headers: HEADERS } },
    ...(cover ? { cover: { urls: [cover], headers: HEADERS } } : {}),
    subtitles: [],
    allowDownload: null,
  };
}

/** 请求一次笔记页：不跟随跳转、固定 UA、不带 cookie。 */
export function loadXhsPage(url: string, http: Http, timeoutMs = 20_000): Promise<string> {
  return getPage(url, http, {
    headers: { 'User-Agent': IPHONE_UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'zh-CN,zh;q=0.9' },
    timeoutMs,
    stop: xhsStop,
    // 小红书风控常用 461／471 之类的状态码
    blockedStatus: [403, 429, 461, 471],
  }).then((p) => p.text);
}

/** 小红书特有的停止条件：/404/sec_…?source=xhs_sec_server 是风控的“安全限制”（没有 error_code）。 */
function xhsStop(u: URL): FetchFail | null {
  const query = decodeURIComponent(u.search);
  if (/^\/404/.test(u.pathname) && /xhs_sec_server/.test(query) && !/error_code=/.test(query)) return new FetchFail('captcha', `被安全限制拦下：${u.origin}${u.pathname}`);
  return null;
}

export const xiaohongshu: Provider = {
  platform: 'xiaohongshu',
  extractor: 'XiaoHongShu',
  method: 'xhs-mobile-initial-state',
  app: { name: '小红书', save: '点右上角“…”→“保存视频”' },

  match(u) {
    if (isHost(u, 'xhslink.com') || isHost(u, 'xhslink.cn')) return { platform: 'xiaohongshu', url: u.toString(), short: true };
    if (!isHost(u, 'xiaohongshu.com') && !isHost(u, 'rednote.com')) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    let id: string | undefined;
    if (parts[0] === 'explore' && XHS_ID.test(parts[1] ?? '')) id = parts[1];
    if (parts[0] === 'discovery' && parts[1] === 'item' && XHS_ID.test(parts[2] ?? '')) id = parts[2];
    // rednote.com 是同一套笔记，换成 xiaohongshu.com 请求（xsec_token 跟笔记走，不跟域名）
    const url = isHost(u, 'rednote.com') ? `https://www.xiaohongshu.com${u.pathname}${u.search}` : u.toString();
    if (!id) return { platform: 'xiaohongshu', url, reject: { code: 'unsupported', message: '不是小红书笔记页' } };
    return { platform: 'xiaohongshu', url, id };
  },

  redirectStop: xhsStop,

  async extract(ref, ctx) {
    if (!new URL(ref.url).searchParams.get('xsec_token')) ctx.log('链接里没有 xsec_token，小红书多半会要求登录');
    const html = await loadXhsPage(ref.url, ctx.http);
    try {
      return parseXhsNote(html, ref.url);
    } catch (err) {
      // 页面改版解析不了：用 yt-dlp 跑同一条长链接作备用（登录、验证、图文这些不换方法）
      if (!(err instanceof FetchFail) || err.code !== 'parse_changed' || !ctx.ytdlp) throw err;
      ctx.log(`页面解析不了（${err.message}），改用 yt-dlp 试同一条链接`);
      const j = await ctx.ytdlp.dump(ref.url);
      return { ...ytdlpExtraction(j, ctx.ytdlp, { url: ref.url, maxBytes: () => maxBytes(ctx.env) }), method: 'xhs-ytdlp-fallback', extractor: 'XiaoHongShu' };
    }
  },

  tests: [
    {
      name: '公开视频笔记的分享短链（调研用过的链接，xsec_token 过期时会失败）',
      url: 'https://xhslink.cn/o/8ql3TpfRwkE',
      expect: { id: '6ade322d000000002c03beaf', title: /黑客松/, uploader_id: '60532d700000000001004873', duration: Number, width: Number },
    },
  ],
};
