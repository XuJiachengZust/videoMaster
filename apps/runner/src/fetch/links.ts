// 链接解析：从链接或整段分享文案里取第一个链接，按注册表的顺序让各 provider 认；短链只解析一跳（不自动跟随）。
import { IPHONE_UA, redirectStop, type Http } from './http.ts';
import type { LinkRef, Provider } from './provider.ts';
import { FetchFail } from './types.ts';

const STOP = /[\s<>"'`，。！？、；：（）【】《》「」『』“”‘’|^{}\\]/;
const KNOWN =
  /(?:^|[^\w.-])((?:[\w-]+\.)*(?:douyin\.com|iesdouyin\.com|xiaohongshu\.com|xhslink\.com|xhslink\.cn|rednote\.com|bilibili\.com|b23\.tv|youtube\.com|youtu\.be|weixin\.qq\.com)\/[^\s]*)/i;

function trimUrl(raw: string): string {
  let end = raw.length;
  for (let i = 0; i < raw.length; i++) {
    if (STOP.test(raw[i])) {
      end = i;
      break;
    }
  }
  return raw.slice(0, end).replace(/[.,!?;:)\]}>]+$/, '');
}

/** 文案里的第一个链接（带 http(s):// 的优先；没有就找已知域名开头的）。没有返回 null。 */
export function findLink(text: string): string | null {
  const scheme = /https?:\/\/[^\s]+/i.exec(text);
  if (scheme) {
    const url = trimUrl(scheme[0]);
    if (/^https?:\/\/[^/\s]+/i.test(url)) return url;
  }
  const bare = KNOWN.exec(text);
  if (bare) return 'https://' + trimUrl(bare[1]);
  return null;
}

export const host = (u: URL) => u.hostname.toLowerCase();
/** 域名是 domain 或它的子域名。 */
export const isHost = (u: URL, domain: string) => host(u) === domain || host(u).endsWith('.' + domain);

/** 不支持、一律请客户上传的平台（不是 provider）。 */
function shipinhao(u: URL): boolean {
  const parts = u.pathname.split('/').filter(Boolean);
  return host(u) === 'channels.weixin.qq.com' || (isHost(u, 'weixin.qq.com') && parts[0] === 'sph');
}

/** 我们不支持的视频站（快手、西瓜、TikTok……）：和视频号一样请客户上传；知识库靠它不把这些当网页文章读。 */
const OTHER_VIDEO_SITES = [
  'kuaishou.com',
  'kuaishouapp.com',
  'gifshow.com',
  'chenzhongtech.com',
  'ixigua.com',
  'tiktok.com',
  'instagram.com',
  'vimeo.com',
  'v.qq.com',
  'weishi.qq.com',
  'iqiyi.com',
  'youku.com',
  'haokan.baidu.com',
  'video.weibo.com',
  'acfun.cn',
  'huya.com',
  'douyu.com',
];

export function otherVideoSite(u: URL): boolean {
  return OTHER_VIDEO_SITES.some((d) => isHost(u, d));
}

/** 按注册表顺序认链接：第一个认的 provider 说了算；视频号单独认；都不认就是 other。 */
export function matchUrl(raw: string, providers: readonly Provider[]): LinkRef {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { platform: 'other', url: raw };
  }
  for (const p of providers) {
    const ref = p.match(u);
    if (ref) return ref;
  }
  if (shipinhao(u)) return { platform: 'shipinhao', url: u.toString() };
  return { platform: 'other', url: u.toString() };
}

export function providerOf(platform: string, providers: readonly Provider[]): Provider | null {
  return providers.find((p) => p.platform === platform) ?? null;
}

/** 短链解析一跳：不跟随，从 Location 取长链接再认一次（要还是同一个平台、要有作品编号）。 */
export async function resolveShort(ref: LinkRef, http: Http, providers: readonly Provider[]): Promise<LinkRef> {
  const res = await http(ref.url, { redirect: 'manual', headers: { 'User-Agent': IPHONE_UA }, signal: AbortSignal.timeout(20_000) });
  await res.body?.cancel().catch(() => {});
  if (res.status === 404 || res.status === 410) throw new FetchFail('expired_or_private', `短链打不开（HTTP ${res.status}）`);
  const location = res.headers.get('location');
  if (res.status < 300 || res.status >= 400 || !location) throw new FetchFail('parse_changed', `短链没有跳转（HTTP ${res.status}）`);
  const target = new URL(location, ref.url);
  const provider = providerOf(ref.platform, providers);
  const stop = provider?.redirectStop?.(target) ?? redirectStop(target.toString());
  if (stop) throw stop;
  const next = matchUrl(target.toString(), providers);
  if (next.platform !== ref.platform || next.short || (!next.id && !next.reject)) {
    throw new FetchFail('parse_changed', `短链跳到了认不出的地址：${target.toString().slice(0, 200)}`);
  }
  return next;
}
