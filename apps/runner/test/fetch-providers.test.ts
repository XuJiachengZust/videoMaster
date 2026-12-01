// 各 provider 的解析（夹具）：抖音 detail 选流和字幕、小红书 __INITIAL_STATE__、B 站页面内嵌数据和 playurl、
// YouTube 的 yt-dlp JSON、yt-dlp 报错归类和字幕选择、假 yt-dlp 验证参数。全程不连外网。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { ProviderContext } from '../src/fetch/provider.ts';
import { biliInfo, biliSubtitles, parseBiliPage, pickBiliStreams } from '../src/fetch/providers/bilibili.ts';
import { douyinSubtitles, parseDouyinDetail, pickDouyinStream } from '../src/fetch/providers/douyin.ts';
import { bilibili, PROVIDERS, youtube } from '../src/fetch/providers/index.ts';
import { loadXhsPage, parseXhsNote, parseXhsState } from '../src/fetch/providers/xiaohongshu.ts';
import { FetchFail } from '../src/fetch/types.ts';
import { classifyYtDlpError, createYtDlp, findYtDlp, infoFromYtDlp, pickYtSubtitle, ytdlpBytes } from '../src/fetch/ytdlp.ts';
import { IPHONE_UA } from '../src/fetch/http.ts';
import { makeWorkspace } from './helpers.ts';
import { FAKE_YTDLP, fakeBrowser, fakeHttp, fx, fxJson, noBrowser } from './fetch-helpers.ts';

async function failsWith(p: Promise<unknown> | (() => unknown), code: string, message?: RegExp): Promise<FetchFail> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (err) {
    assert.ok(err instanceof FetchFail, `应该抛 FetchFail，实际是 ${err}`);
    assert.equal(err.code, code, err.message);
    if (message) assert.match(err.message, message);
    return err;
  }
  assert.fail(`应该失败（${code}）`);
}

const ctxOf = (over: Partial<ProviderContext> = {}): ProviderContext => ({
  http: fakeHttp({}).http,
  browser: noBrowser,
  ytdlp: null,
  env: process.env,
  log: () => {},
  ...over,
});

describe('provider 注册表', () => {
  test('每个 provider 都声明了解析器名、取法、App 名字和至少一条联网测试用例；测试链接自己认得', () => {
    assert.deepEqual(PROVIDERS.map((p) => [p.platform, p.extractor]), [
      ['douyin', 'Douyin'],
      ['xiaohongshu', 'XiaoHongShu'],
      ['bilibili', 'BiliBili'],
      ['youtube', 'youtube'],
    ]);
    for (const p of PROVIDERS) {
      assert.ok(p.method && p.app.name && p.tests.length, p.platform);
      for (const t of p.tests) {
        const ref = p.match(new URL(t.url));
        assert.ok(ref && !ref.reject, `${p.platform} 认不出自己的测试链接 ${t.url}`);
        assert.ok(Object.keys(t.expect).length >= 3);
      }
    }
  });
});

describe('抖音', () => {
  const detail = () => fxJson('douyin/detail.json');

  test('选分辨率最高的 h264（跳过 h265、bytevc1），同分辨率取码率高的；没有 bit_rate 退到 play_addr_h264', () => {
    const s = pickDouyinStream(detail().aweme_detail.video)!;
    assert.deepEqual([s.gear, s.width, s.height, s.bitrate, s.bytes, s.h264], ['normal_1080_1', 1080, 1920, 3327784, 27431344, true]);
    assert.deepEqual(s.urls, ['https://v1.dy-cdn.test/h264-1080-high.mp4?sig=a', 'https://v2.dy-cdn.test/h264-1080-high.mp4?sig=b']);
    assert.equal(pickDouyinStream({ ...detail().aweme_detail.video, bit_rate: [] })!.urls[0], 'https://v1.dy-cdn.test/play-addr-h264.mp4?sig=a');
    assert.equal(pickDouyinStream({}), null);
  });

  test('作品数据 → 标准元数据（yt-dlp 字段）、Referer、允不允许下载', () => {
    const x = parseDouyinDetail(detail());
    assert.deepEqual(x.info, {
      id: '7660061608801996068',
      title: '三分钟讲清获客',
      description: '三分钟讲清获客 #创业 #获客技巧',
      uploader: '小宝的百货',
      uploader_id: '91338405505',
      timestamp: 1783497078,
      duration: 65.95,
      width: 1080,
      height: 1920,
      view_count: null,
      like_count: 12034,
      comment_count: 56,
      repost_count: 7,
      collect_count: 890,
      tags: ['创业', '获客技巧'],
      thumbnail: 'https://p3.dy-img.test/origin-cover.jpeg',
      webpage_url: 'https://www.douyin.com/video/7660061608801996068',
    });
    assert.equal(x.media.kind, 'progressive');
    assert.deepEqual(x.media.kind === 'progressive' && x.media.video.headers, { Referer: 'https://www.douyin.com/' });
    assert.deepEqual([x.allowDownload, x.subtitles, x.cover?.urls.length], [false, [], 2]);
  });

  test('字幕（取法同 yt-dlp）：interaction_stickers 的自动字幕，中文排前面；没有再看 cla_info、subtitleInfos', () => {
    const subs = parseDouyinDetail(fxJson('douyin/detail-captions.json')).subtitles;
    assert.deepEqual(subs.map((s) => [s.lang, s.format, s.url]), [
      ['zh', 'douyin-utterances', 'https://lf-caption.dy-cdn.test/zh.json'],
      ['en', 'douyin-utterances', 'https://lf-caption.dy-cdn.test/en.json'],
    ]);
    assert.deepEqual(
      douyinSubtitles({ video: { cla_info: { caption_infos: [{ lang: 'cmn-Hans-CN', Format: 'webvtt', url: 'https://c.test/a.vtt' }, { lang: 'x', Format: 'creator_caption', url: 'https://c.test/b' }] } } }).map((s) => [s.lang, s.format]),
      [['cmn-Hans-CN', 'vtt']],
    );
    assert.deepEqual(douyinSubtitles({ video: { subtitleInfos: [{ LanguageCodeName: 'zh-Hans', Url: 'https://c.test/s.srt', Format: 'srt' }] } }).map((s) => [s.lang, s.format]), [['zh-Hans', 'srt']]);
  });

  test('图文 → not_video（带上作者允许下载）；删了或仅自己可见 → expired_or_private；结构变了 → parse_changed', async () => {
    const img = await failsWith(() => parseDouyinDetail(fxJson('douyin/detail-images.json')), 'not_video');
    assert.equal(img.allowDownload, true);
    await failsWith(() => parseDouyinDetail(fxJson('douyin/detail-gone.json')), 'expired_or_private', /status_self_see/);
    const d = detail();
    d.aweme_detail.status.private_status = 1;
    await failsWith(() => parseDouyinDetail(d), 'expired_or_private');
    await failsWith(() => parseDouyinDetail('<html>'), 'parse_changed');
    const nov = detail();
    nov.aweme_detail.video = { duration: 1 };
    await failsWith(() => parseDouyinDetail(nov), 'parse_changed');
  });
});

describe('小红书', () => {
  const url = 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=a';

  test('视频笔记：里面的 undefined 能解析；标题、正文、话题、作者、时间、互动数，选分辨率最高的 h264', () => {
    const html = fx('xiaohongshu/video.html');
    assert.ok(html.includes('undefined'));
    assert.ok(parseXhsState(html));
    const x = parseXhsNote(html, url);
    assert.deepEqual(x.info, {
      id: '6ade322d000000002c03beaf',
      title: '程序员节黑客松 ｜智能体百变应用进入屏幕',
      description: '三天黑客松的成果～\n#程序员节 #黑客松巅峰赛 #ai',
      uploader: '阿杰的 AI 笔记',
      uploader_id: '60532d700000000001004873',
      timestamp: 1792946733,
      duration: 877.53,
      width: 1920,
      height: 1080,
      view_count: null,
      like_count: 12000,
      comment_count: 86,
      repost_count: 10,
      collect_count: 3456,
      tags: ['程序员节', '黑客松巅峰赛', 'ai'],
      thumbnail: 'https://sns-webpic.xhscdn.test/cover!h5_1080jpg',
      webpage_url: url,
    });
    assert.ok(x.media.kind === 'progressive');
    if (x.media.kind === 'progressive') {
      assert.deepEqual(x.media.video.urls, ['http://sns-video.xhscdn.test/1080.mp4?sign=b', 'http://sns-bak.xhscdn.test/1080.mp4']);
      assert.equal(x.media.video.headers?.['User-Agent'], IPHONE_UA);
    }
  });

  test('图文 → not_video；登录页 → login_required；打不开 → expired_or_private；验证页 → captcha；结构变了 → parse_changed', async () => {
    await failsWith(() => parseXhsNote(fx('xiaohongshu/image.html'), url), 'not_video', /normal/);
    await failsWith(() => parseXhsNote(fx('xiaohongshu/login.html'), url), 'login_required');
    await failsWith(() => parseXhsNote(fx('xiaohongshu/gone.html'), url), 'expired_or_private');
    await failsWith(() => parseXhsNote(fx('xiaohongshu/captcha.html'), url), 'captcha');
    await failsWith(() => parseXhsNote('<html><script>window.__INITIAL_STATE__={"global":{}}</script></html>', url), 'parse_changed');
    await failsWith(() => parseXhsNote('<html><body>空页面</body></html>', url), 'parse_changed');
    const noStream = fx('xiaohongshu/video.html').replace(/"h264": \[[\s\S]*?\],\s*"h265"/, '"h264": [], "h265"');
    assert.notEqual(noStream, fx('xiaohongshu/video.html'));
    await failsWith(() => parseXhsNote(noStream, url), 'parse_changed', /h264/);
  });

  test('笔记页：请求一次、不跟随；风控状态码 461 → captcha；跳到安全限制 → captcha', async () => {
    const blocked = fakeHttp({ [url]: () => new Response('', { status: 461 }) });
    await failsWith(loadXhsPage(url, blocked.http), 'captcha', /461/);
    const sec = fakeHttp({ [url]: () => new Response('', { status: 302, headers: { Location: 'https://www.xiaohongshu.com/404/sec_x?source=xhs_sec_server' } }) });
    await failsWith(loadXhsPage(url, sec.http), 'captcha', /安全限制/);
    assert.deepEqual([sec.calls.length, sec.calls[0].redirect, sec.calls[0].headers['user-agent']], [1, 'manual', IPHONE_UA]);
  });
});

describe('B 站', () => {
  test('页面内嵌的 __INITIAL_STATE__ → 标准元数据（同 yt-dlp 的字段）', () => {
    const page = parseBiliPage(fx('bilibili/video-page.html'));
    assert.equal(page.playinfo, null, '匿名访客的页面现在不内嵌 __playinfo__');
    const { extraction, cid, duration } = biliInfo(page, undefined);
    assert.deepEqual([cid, duration], [14694589, 554]);
    assert.deepEqual(extraction.info, {
      id: 'BV13x41117TL',
      title: '阿滴英文｜英文歌分享#6 "Closer',
      description: '滴妹今天唱Closer給你聽! 有史以来，被推最多次也是最久的歌曲，其实歌词跟我原本想像差蛮多的，不过还是好听！ 微博@阿滴英文',
      uploader: '阿滴英文',
      uploader_id: '65880958',
      timestamp: 1488353834,
      duration: 554,
      width: 640,
      height: 360,
      view_count: 5628,
      like_count: 24,
      comment_count: 17,
      repost_count: 39,
      collect_count: 78,
      tags: ['发现《Closer》', '英语', '文化', '公开课', '阿滴英文'],
      thumbnail: 'https://i2.hdslb.com/bfs/archive/49267ce20bc246be6304bf369a3ded0256854c23.jpg',
      webpage_url: 'https://www.bilibili.com/video/BV13x41117TL/',
    });
  });

  test('分 P：?p= 取那一 P 的 cid 和时长，id 加 _pN、标题加 pNN 分P名；没有这一 P → expired_or_private', async () => {
    const page = parseBiliPage(fx('bilibili/multi-page.html'));
    const { extraction, cid, duration } = biliInfo(page, 2);
    assert.deepEqual([extraction.info.id, extraction.info.title, cid, duration, extraction.info.webpage_url], [
      'BV1bK411W797_p2',
      '物语中的人物是如何吐槽自己的OP的 p02 帰り道/894+羽川',
      191559297,
      98,
      'https://www.bilibili.com/video/BV1bK411W797/?p=2',
    ]);
    await failsWith(() => biliInfo(page, 9), 'expired_or_private', /第 9 P/);
  });

  test('选流：avc（h264）优先、同编码取高分辨率；音频取码率最高的；带 Referer；大小按码率估', () => {
    const plan = pickBiliStreams(fxJson('bilibili/playurl.json').data, 554);
    assert.equal(plan.kind, 'split');
    if (plan.kind !== 'split') return;
    assert.deepEqual([plan.video.codec, plan.video.width, plan.video.height, plan.video.urls], [
      'avc1.64001F',
      852,
      480,
      ['https://upos-sz-mirror.bilivideo.test/v32-7.m4s?e=x', 'https://upos-sz-mirror.bilivideo.test/v32-7-bak.m4s?e=x'],
    ]);
    assert.deepEqual([plan.audio.codec, plan.audio.bitrate, plan.audio.urls[0]], ['mp4a.40.2', 190926, 'https://upos-sz-mirror.bilivideo.test/a30280.m4s?e=x']);
    assert.equal(plan.video.headers?.Referer, 'https://www.bilibili.com/');
    assert.equal(plan.video.bytes, Math.round((789485 / 8) * 554));
    // 只有 av1 时退到 av1
    const av1Only = fxJson('bilibili/playurl.json').data;
    av1Only.dash.video = av1Only.dash.video.filter((v: any) => v.codecid === 13);
    const p2 = pickBiliStreams(av1Only, 554);
    assert.ok(p2.kind === 'split' && /^av01/.test(p2.video.codec ?? ''));
  });

  test('试看、分段 flv、没有流 → 停；页面要登录、删了、风控 → 停', async () => {
    const play = fxJson('bilibili/playurl.json').data;
    await failsWith(() => pickBiliStreams({ ...play, accept_description: ['试看'] }, 1), 'login_required', /试看/);
    await failsWith(() => pickBiliStreams({ durl: [{ url: 'a' }, { url: 'b' }] }, 1), 'parse_changed', /flv/);
    await failsWith(() => pickBiliStreams({}, 1), 'parse_changed');
    const state = (extra: string) => `<script>window.__INITIAL_STATE__={"error":${extra}};(function(){})()</script>`;
    await failsWith(() => parseBiliPage(state('{"trueCode":-403}')), 'login_required');
    await failsWith(() => parseBiliPage(state('{"trueCode":-404}')), 'expired_or_private');
    await failsWith(() => parseBiliPage('<script>window._riskdata_={"v_voucher":"x"}</script>'), 'captcha');
    const paid = fx('bilibili/video-page.html').replace('"pay": 0', '"pay": 1');
    assert.notEqual(paid, fx('bilibili/video-page.html'));
    await failsWith(() => biliInfo(parseBiliPage(paid), undefined), 'login_required', /付费/);
  });

  test('公开 CC 字幕：中文（含 AI 中文）排前面，// 开头补 https', () => {
    assert.deepEqual(biliSubtitles(fxJson('bilibili/player-v2.json').data.subtitle.subtitles).map((s) => [s.lang, s.url]), [
      ['ai-zh', 'https://aisubtitle.hdslb.test/bfs/ai_subtitle/zh.json'],
      ['en-US', 'https://aisubtitle.hdslb.test/bfs/subtitle/en.json'],
    ]);
  });

  test('extract：页面内嵌了播放地址就不开浏览器；没内嵌才开，读页面自己的 playurl；playurl 报地区限制 → 停', async () => {
    const page = 'https://www.bilibili.com/video/BV13x41117TL/';
    let http = fakeHttp({ [page]: () => new Response(fx('bilibili/video-page-playinfo.html')) });
    let x = await bilibili.extract({ platform: 'bilibili', url: page, id: 'BV13x41117TL' }, ctxOf({ http: http.http, browser: noBrowser }));
    assert.deepEqual([x.method, x.media.kind], ['bilibili-page-playinfo', 'split']);
    assert.equal(http.calls[0].headers['user-agent']?.includes('Chrome'), true);
    http = fakeHttp({ [page]: () => new Response(fx('bilibili/video-page.html')) });
    const b = fakeBrowser({ playurl: fxJson('bilibili/playurl.json'), player: fxJson('bilibili/player-v2.json') });
    x = await bilibili.extract({ platform: 'bilibili', url: page, id: 'BV13x41117TL' }, ctxOf({ http: http.http, browser: b.browser }));
    assert.deepEqual([x.method, b.calls.length, x.subtitles.map((s) => s.lang)], ['bilibili-browser-playurl', 1, ['ai-zh', 'en-US']]);
    const region = fakeBrowser({ playurl: { code: -10403, message: '抱歉您所在地区不可观看！' } });
    const e = await failsWith(bilibili.extract({ platform: 'bilibili', url: page, id: 'BV13x41117TL' }, ctxOf({ http: http.http, browser: region.browser })), 'expired_or_private');
    assert.equal(e.hint, 'region');
    const nothing = fakeBrowser({});
    await failsWith(bilibili.extract({ platform: 'bilibili', url: page, id: 'BV13x41117TL' }, ctxOf({ http: http.http, browser: nothing.browser })), 'parse_changed', /playurl/);
    const blocked = fakeHttp({ [page]: () => new Response('', { status: 412 }) });
    await failsWith(bilibili.extract({ platform: 'bilibili', url: page, id: 'BV13x41117TL' }, ctxOf({ http: blocked.http })), 'captcha', /412/);
  });
});

describe('YouTube（yt-dlp 后端）', () => {
  let env: ReturnType<typeof makeWorkspace>;
  beforeEach(() => (env = makeWorkspace()));
  afterEach(() => env.cleanup());

  test('找 yt-dlp：VC_YTDLP 优先；PATH 上的单文件；App 自带的目录版（bin/yt-dlp/ 里的 yt-dlp 或 yt-dlp_macos）', () => {
    const bin = join(env.ws, 'bin');
    const dir = join(bin, 'yt-dlp');
    mkdirSync(dir, { recursive: true });
    assert.equal(findYtDlp({ PATH: bin }), null);
    writeFileSync(join(dir, 'yt-dlp_macos'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findYtDlp({ PATH: `/nope:${bin}` }), join(dir, 'yt-dlp_macos'));
    writeFileSync(join(dir, 'yt-dlp'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findYtDlp({ PATH: bin }), join(dir, 'yt-dlp'));
    const single = join(env.ws, 'single');
    mkdirSync(single);
    writeFileSync(join(single, 'yt-dlp'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findYtDlp({ PATH: `${single}:${bin}` }), join(single, 'yt-dlp'));
    assert.equal(findYtDlp({ PATH: bin, VC_YTDLP: join(single, 'yt-dlp') }), join(single, 'yt-dlp'));
  });

  test('yt-dlp 的 JSON → 标准元数据（字段本来就同名）、大小、字幕选择', () => {
    const j = fxJson('youtube/info.json');
    assert.deepEqual(infoFromYtDlp(j, 'x'), {
      id: 'dQw4w9WgXcQ',
      title: 'Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)',
      description: j.description,
      uploader: 'Rick Astley',
      uploader_id: '@RickAstleyYT',
      timestamp: 1256453853,
      duration: 213,
      width: 1920,
      height: 1080,
      view_count: 1831499213,
      like_count: 19491713,
      comment_count: 2400000,
      repost_count: null,
      collect_count: null,
      tags: j.tags,
      thumbnail: 'https://i.ytimg.com/vi_webp/dQw4w9WgXcQ/maxresdefault.webp',
      webpage_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    assert.equal(ytdlpBytes(j), 80911999 + 3449447);
    assert.equal(ytdlpBytes({ requested_formats: [{ filesize: 1 }, {}] }), null, '有一路不知道大小就不估');
  });

  test('字幕：人工中文 → 自动识别的中文原话 → 人工英文 → 自动识别的英文原话 → 自动翻译的中文', () => {
    const pick = (subtitles: string[], auto: string[]) => pickYtSubtitle({ subtitles: Object.fromEntries(subtitles.map((k) => [k, []])), automatic_captions: Object.fromEntries(auto.map((k) => [k, []])) });
    assert.deepEqual(pick(['en', 'zh-Hant', 'zh-Hans'], ['zh-Hans-orig']), { lang: 'zh-Hans', auto: false });
    assert.deepEqual(pick(['en'], ['zh-Hans-orig', 'en']), { lang: 'zh-Hans-orig', auto: true });
    assert.deepEqual(pick(['en-US', 'ja'], ['zh-Hans', 'en-orig']), { lang: 'en-US', auto: false });
    assert.deepEqual(pick(['ja'], ['zh-Hans', 'en', 'en-orig']), { lang: 'en-orig', auto: true });
    assert.deepEqual(pick([], ['zh-Hant', 'zh-Hans', 'de']), { lang: 'zh-Hans', auto: true });
    assert.equal(pick(['live_chat'], ['de']), null);
  });

  test('yt-dlp 的报错 → 我们的错误码', () => {
    const cases: [string, string, string | null][] = [
      ['ERROR: [youtube] x: Sign in to confirm you’re not a bot. This helps protect our community.', 'captcha', null],
      ["ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.", 'login_required', 'age'],
      ['ERROR: [youtube] x: Join this channel to get access to members-only content like this video', 'login_required', 'restricted'],
      ['ERROR: [youtube] x: Private video. Sign in if you\'ve been granted access to this video', 'expired_or_private', null],
      ['ERROR: [youtube] x: This live event will begin in 3 hours.', 'unsupported', 'live'],
      ['ERROR: [youtube] x: The uploader has not made this video available in your country', 'expired_or_private', 'region'],
      ['ERROR: [youtube] BaW_jenozKc: This video is unavailable', 'expired_or_private', null],
      ['ERROR: [youtube] x: Unable to download API page: HTTP Error 429: Too Many Requests', 'captcha', null],
      ['ERROR: [youtube] x: Unable to download webpage: <urlopen error [Errno 8] nodename nor servname provided>', 'network', null],
      ['ERROR: [youtube] x: Requested format is not available', 'parse_changed', null],
      ['ERROR: something new', 'parse_changed', null],
    ];
    for (const [stderr, code, hint] of cases) {
      const f = classifyYtDlpError(`WARNING: x\n${stderr}\n`);
      assert.deepEqual([f.code, f.hint], [code, hint], stderr);
    }
    assert.equal(classifyYtDlpError('ERROR: Unable to download webpage: timed out').retried, true, 'yt-dlp 自己重试过，外面不再重试');
  });

  test('假 yt-dlp：dump 的参数（--ignore-config、--no-playlist、--js-runtimes node、没有 cookie、去掉代理变量）；VC_YTDLP 不在 → 当作没装', async () => {
    const log = join(env.ws, 'calls.jsonl');
    const info = join(env.ws, 'info.json');
    writeFileSync(info, fx('youtube/info.json'));
    const ytEnv = { ...process.env, VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_LOG: log, FAKE_YTDLP_INFO: info, http_proxy: 'http://x:1', ALL_PROXY: 'socks5://x:2' };
    const yt = createYtDlp(ytEnv)!;
    assert.equal(yt.bin, FAKE_YTDLP);
    const x = await youtube.extract({ platform: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', id: 'dQw4w9WgXcQ' }, ctxOf({ ytdlp: yt, env: ytEnv }));
    const [call] = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(call.argv.slice(0, 11), ['--ignore-config', '--no-playlist', '--js-runtimes', 'node', '--no-progress', '--socket-timeout', '20', '--extractor-retries', '1', '--proxy', '']);
    assert.ok(!call.argv.some((a: string) => /cookie|po_token|impersonate/i.test(a)));
    assert.deepEqual(call.proxyVars, []);
    assert.equal(x.media.kind, 'external');
    if (x.media.kind === 'external') {
      assert.equal(x.media.bytes, 80911999 + 3449447);
      assert.equal(x.media.probe?.urls[0], 'https://rr1---sn-test.googlevideo.test/videoplayback?itag=137');
    }
    assert.equal(createYtDlp({ ...process.env, VC_YTDLP: '/nope/yt-dlp' }), null);
  });

  test('yt-dlp 下载时说超过 max-filesize（退出码 0 但没文件）→ too_large', async () => {
    const info = fxJson('youtube/info.json');
    const yt = createYtDlp({ ...process.env, VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_TOO_LARGE: '1' })!;
    await failsWith(yt.download(info, env.ws, { subtitle: null, maxBytes: 1000 }), 'too_large');
  });

  test('直播、预告、要会员 → 停（元数据里就看得出来）', async () => {
    const info = join(env.ws, 'info.json');
    const run = async (extra: Record<string, unknown>) => {
      writeFileSync(info, JSON.stringify({ ...fxJson('youtube/info.json'), ...extra }));
      const yt = createYtDlp({ ...process.env, VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_INFO: info })!;
      return youtube.extract({ platform: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', id: 'dQw4w9WgXcQ' }, ctxOf({ ytdlp: yt }));
    };
    assert.equal((await failsWith(run({ live_status: 'is_live' }), 'unsupported')).hint, 'live');
    assert.equal((await failsWith(run({ live_status: 'is_upcoming' }), 'unsupported')).hint, 'live');
    assert.equal((await failsWith(run({ availability: 'subscriber_only' }), 'login_required')).hint, 'restricted');
    await failsWith(run({ availability: 'private' }), 'expired_or_private');
    await failsWith(youtube.extract({ platform: 'youtube', url: 'x', id: 'dQw4w9WgXcQ' }, ctxOf({ ytdlp: null })), 'unsupported', /没装 yt-dlp/);
  });
});

describe('canary（联网测试用例的跑法）', () => {
  test('字段校验：字面值、正则、Number／String；结果表', async () => {
    const { checkField, checkInfo, formatTable, runCase } = await import('../src/fetch/canary.ts');
    assert.deepEqual([checkField(213, 213), checkField(213, Number), checkField('x', String), checkField('', String), checkField('abc', /b/), checkField(1, '1')], [true, true, true, false, true, false]);
    const x = parseDouyinDetail(fxJson('douyin/detail.json'));
    assert.deepEqual(checkInfo(x.info, { id: '7660061608801996068', duration: Number, title: /获客/ }), []);
    assert.deepEqual(checkInfo(x.info, { uploader: '别人', view_count: Number }), ['uploader="小宝的百货"（要 别人）', 'view_count=null（要 数字）']);
    // 用假的 fetch 和浏览器跑一条用例：元数据对、流地址取得到头 1 KB
    const { http, calls } = fakeHttp({ 'https://v1.dy-cdn.test/h264-1080-high.mp4': () => new Response(Buffer.alloc(1024), { status: 206 }) });
    const { douyin } = await import('../src/fetch/providers/douyin.ts');
    const ok = await runCase(douyin, { name: 't', url: 'https://www.douyin.com/video/7660061608801996068', expect: { id: '7660061608801996068', width: 1080 } }, ctxOf({ http, browser: fakeBrowser({ detail: fxJson('douyin/detail.json') }).browser }));
    assert.deepEqual([ok.status, ok.detail], ['ok', '7660061608801996068，65.95 秒，1080×1920，单文件']);
    assert.equal(calls[0].headers.range, 'bytes=0-1023');
    const bad = await runCase(douyin, { name: 't', url: 'https://www.douyin.com/video/7660061608801996068', expect: { width: 720 } }, ctxOf({ http, browser: fakeBrowser({ detail: fxJson('douyin/detail.json') }).browser }));
    assert.deepEqual([bad.status, bad.detail], ['fail', '字段不对：width=1080（要 720）']);
    const skipped = await runCase(douyin, { name: 't', url: 'x', expect: {}, requires: () => '要代理' }, ctxOf());
    assert.deepEqual([skipped.status, skipped.detail], ['skip', '要代理']);
    const table = formatTable([ok, bad]);
    assert.match(table, /^平台 {2,}用例 {2,}结果 {2,}用时 {2,}说明\n/);
    assert.match(table, /douyin +t +通过/);
  });
});
