// YouTube：yt-dlp 后端（匿名、不带 cookie、不配 PO Token、--ignore-config，用 Node 跑播放器脚本求解）。
// 只认单条视频（watch?v=、shorts/、youtu.be/）；播放列表、频道、直播不支持。“登录确认不是机器人”时停下请客户上传。
// 服务器所在网络能不能访问 YouTube 由部署决定（VC_FETCH_PROXY），访问不了就是网络错误。
import { host, isHost } from '../links.ts';
import { maxBytes } from '../limits.ts';
import type { LinkRef, Provider } from '../provider.ts';
import { FetchFail } from '../types.ts';
import { ytdlpExtraction } from '../ytdlp.ts';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export const youtube: Provider = {
  platform: 'youtube',
  extractor: 'youtube',
  method: 'ytdlp',
  app: { name: 'YouTube' },

  match(u) {
    const youtuBe = host(u) === 'youtu.be';
    if (!youtuBe && !isHost(u, 'youtube.com')) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    const single = (id: string | undefined): LinkRef | null =>
      id && VIDEO_ID.test(id) ? { platform: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, id } : null;
    const found = youtuBe ? single(parts[0]) : parts[0] === 'watch' ? single(u.searchParams.get('v') ?? undefined) : parts[0] === 'shorts' ? single(parts[1]) : null;
    if (found) return found;
    if (parts[0] === 'live') return { platform: 'youtube', url: u.toString(), reject: { code: 'unsupported', message: '直播不支持', hint: 'live' } };
    return { platform: 'youtube', url: u.toString(), reject: { code: 'unsupported', message: '不是单条视频（播放列表、频道这类不支持）', hint: 'not_single' } };
  },

  async extract(ref, ctx) {
    if (!ctx.ytdlp) throw new FetchFail('unsupported', '这台服务器没装 yt-dlp（VC_YTDLP）', { hint: 'backend_missing' });
    const j = await ctx.ytdlp.dump(ref.url);
    const live = String(j.live_status ?? '');
    if (['is_live', 'is_upcoming', 'post_live'].includes(live)) throw new FetchFail('unsupported', `直播或预告（${live}）`, { hint: 'live' });
    const availability = String(j.availability ?? '');
    if (['needs_auth', 'subscriber_only', 'premium_only'].includes(availability)) {
      throw new FetchFail('login_required', `要登录或会员（${availability}）`, { hint: availability === 'needs_auth' ? null : 'restricted' });
    }
    if (availability === 'private') throw new FetchFail('expired_or_private', '私密视频');
    return ytdlpExtraction(j, ctx.ytdlp, { url: ref.url, maxBytes: () => maxBytes(ctx.env) });
  },

  tests: [
    {
      name: '公开视频（需要能访问 YouTube：设 VC_FETCH_PROXY 或部署网络本来就通）',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      expect: { id: 'dQw4w9WgXcQ', title: /Never Gonna Give You Up/, uploader: 'Rick Astley', uploader_id: '@RickAstleyYT', duration: 213, timestamp: Number },
    },
  ],
};
