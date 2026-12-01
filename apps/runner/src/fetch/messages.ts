// 失败时直接发给客户的一两句大白话：怎么保存或录屏后上传。按错误码、平台和细分原因挑。
import type { ErrorCode, FailHint, Platform } from './types.ts';

export type MessageContext = {
  platform: Platform | null;
  /** provider 声明的 App 名字和“保存到本地”的操作。 */
  app?: { name: string; save?: string } | null;
  allowDownload?: boolean | null;
  hint?: FailHint | null;
  /** too_large 时用：时长（秒）。 */
  duration?: number | null;
};

const SAVE_OR_RECORD = '保存到手机（或者录屏）后直接发给我';

export function customerMessage(code: ErrorCode, ctx: MessageContext): string {
  const app = ctx.app;
  if (code === 'rate_limited') return `今天导入链接的次数用完了。麻烦把这条视频${SAVE_OR_RECORD}。`;
  if (code === 'too_large') {
    const minutes = ctx.duration ? `（${Math.round(ctx.duration / 60)} 分钟）` : '';
    return `这条视频太长或太大${minutes}，我这边不直接下载。麻烦把要参考的那一段录屏或剪出来发给我。`;
  }
  if (code === 'unsupported') {
    if (ctx.platform === 'shipinhao') return '视频号的视频我这边拿不到。麻烦在微信里打开这条视频，用手机录屏完整播一遍，再把录屏发给我。';
    if (ctx.hint === 'backend_missing') return `${app?.name ?? '这个平台'}的视频我这边暂时导入不了。麻烦把视频${SAVE_OR_RECORD}。`;
    if (ctx.hint === 'live') return '直播我这边导入不了。等它有回放了再发我回放链接，或者录屏发给我。';
    if (ctx.hint === 'not_single') return '这个链接不是单条视频（像是主页、合集或播放列表）。麻烦把要参考的那一条视频的链接发我。';
    if (ctx.platform === 'other') return '我这边只能导入抖音、小红书、B 站和 YouTube 的链接。麻烦把这条视频保存到手机或者录屏，再直接发给我。';
    return '没在你发的内容里找到能导入的视频链接。麻烦把抖音、小红书、B 站或 YouTube 的分享链接发我，或者直接上传视频文件。';
  }
  if (code === 'not_video') return '这条是图文，不是视频。要拆的是视频的话，麻烦把视频的链接发我，或者直接上传视频文件。';
  if (code === 'expired_or_private') {
    if (ctx.hint === 'region') return `这条视频在我这边所在的地区看不了。你那边能看的话，麻烦${SAVE_OR_RECORD}。`;
    return '这条视频打不开，可能已经删了或者设了仅自己可见。你那边还能看到的话，麻烦保存到手机或录屏后发给我。';
  }
  if (code === 'network') return '这会儿连不上，我稍后再试一次；着急的话也可以把视频保存到手机后直接发给我。';
  if (code === 'login_required' && ctx.hint === 'restricted') {
    return `这条要会员、付费或者是番剧课程这类内容，我这边拿不到。你那边能看的话，麻烦用手机录屏把要参考的部分播一遍，再把录屏发给我。`;
  }
  if (code === 'login_required' && ctx.hint === 'age') return `这条视频有年龄限制，要登录才能看，我这边拿不到。麻烦${SAVE_OR_RECORD}。`;
  if (!app) return `这条视频我这边拿不到。麻烦把视频${SAVE_OR_RECORD}。`;
  if (ctx.allowDownload === false) return `这条${app.name}作者没开放下载。麻烦用手机录屏把它完整播一遍，再把录屏发给我。`;
  if (!app.save) return `这条${app.name}视频我这边下不下来。麻烦把视频${SAVE_OR_RECORD}。`;
  if (ctx.allowDownload === true) return `这条${app.name}我这边下不下来。麻烦在${app.name} App 里打开它，${app.save}，再把视频发给我。`;
  return `这条${app.name}我这边下不下来。麻烦在${app.name} App 里打开它，${app.save}后发给我；没有这个按钮的话，用手机录屏发给我也行。`;
}

// ---------- 网页文章 ----------

export type ArticleMessageContext = {
  /** provider 的叫法：“公众号文章”“网页”。 */
  label: string;
  hint?: FailHint | null;
};

const SEND_TEXT = '把全文复制成文档（或者存成 PDF、截图）发给我';

/** 网页文章导入不了时给客户的话：请他把正文复制或存成文件发来。 */
export function articleMessage(code: ErrorCode, ctx: ArticleMessageContext): string {
  const what = ctx.label === '公众号文章' ? '这篇公众号文章' : '这个网页';
  if (code === 'rate_limited') return `今天导入网页文章的次数用完了。麻烦${SEND_TEXT}。`;
  if (code === 'unsupported') {
    if (ctx.hint === 'file') return '这个链接是一个文件，不是网页。麻烦把文件下载下来直接发给我。';
    return '没在你发的内容里找到能导入的链接。麻烦把文章或视频的链接发我，或者直接上传文件。';
  }
  if (code === 'login_required' && ctx.hint === 'restricted') return `${what}要付费或开会员才能看全文，我这边拿不到。你那边能看的话，麻烦${SEND_TEXT}。`;
  if (code === 'login_required') return `${what}要登录才能看全文，我这边拿不到。麻烦${SEND_TEXT}。`;
  if (code === 'captcha') return `${what}要先做人机验证，我这边打不开。麻烦${SEND_TEXT}。`;
  if (code === 'expired_or_private') return `${what}打不开，可能已经删了或者不公开了。你那边还能看到的话，麻烦${SEND_TEXT}。`;
  if (code === 'network') return `这会儿连不上${what}，我稍后再试一次；着急的话也可以${SEND_TEXT}。`;
  if (code === 'too_large') return `${what}太大了，我这边不直接读。麻烦把要参考的部分${SEND_TEXT.replace('把全文', '')}。`;
  return `${what}我没提取到正文。麻烦${SEND_TEXT}。`;
}
