// vc fetch 的共用部分：链接解析和注册表、HTTP 和边界判断、短链一跳（假服务器）、下载和分轨合并、字幕转换、
// 限额去重日志、整条流程（假的 fetch／浏览器／yt-dlp）、命令行。全程不连外网。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { openDb, type Db } from '../src/db/db.ts';
import { download, downloadMedia } from '../src/fetch/download.ts';
import { embeddedJson, getPage, IPHONE_UA, redirectStop, retryNetwork, type Http } from '../src/fetch/http.ts';
import { findLink, matchUrl, resolveShort } from '../src/fetch/links.ts';
import { customerMessage } from '../src/fetch/messages.ts';
import { uploadDate } from '../src/fetch/meta.ts';
import { saveCaptions, srtTime, toSrt } from '../src/fetch/post.ts';
import { PROVIDERS, xiaohongshu } from '../src/fetch/providers/index.ts';
import { runFetch, type FetchDeps } from '../src/fetch/run.ts';
import { FetchFail, parseCount } from '../src/fetch/types.ts';
import { createYtDlp } from '../src/fetch/ytdlp.ts';
import { makeWorkspace, vcAsync, vcBin } from './helpers.ts';
import { FAKE_YTDLP, FFMPEG, failsWith, fakeBrowser, fakeHttp, fx, fxJson, jpeg, json, makeMedia, mp4, noBrowser } from './fetch-helpers.ts';

const match = (url: string) => matchUrl(url, PROVIDERS);

describe('链接解析和注册表', () => {
  test('从整段分享文案里取第一个链接，去掉尾巴上的标点', () => {
    assert.equal(
      findLink('7.43 复制打开抖音，看看【小宝的百货的作品】2026年爆款短视频 来看看！ https://v.douyin.com/iRNBho6u/ JiP:/ 08/12 M@w.FH'),
      'https://v.douyin.com/iRNBho6u/',
    );
    assert.equal(findLink('【程序员节黑客松 - 阿杰 | 小红书】😆 abc 😆 http://xhslink.com/a/8ql3TpfRwkE，复制本条信息，打开【小红书】App查看精彩内容！'), 'http://xhslink.com/a/8ql3TpfRwkE');
    assert.equal(findLink('【阿滴英文｜英文歌分享#6-哔哩哔哩】 https://b23.tv/AbCdEfG'), 'https://b23.tv/AbCdEfG');
    assert.equal(findLink('看这个 youtu.be/dQw4w9WgXcQ 超好笑'), 'https://youtu.be/dQw4w9WgXcQ');
    assert.equal(findLink('看这个（https://www.douyin.com/video/7660061608801996068）。'), 'https://www.douyin.com/video/7660061608801996068');
    assert.equal(findLink('两个链接 https://a.test/1 https://b.test/2'), 'https://a.test/1');
    assert.equal(findLink('没有协议头：www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=abc 后面'), 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=abc');
    assert.equal(findLink('v.douyin.com/iRNBho6u/ 复制此链接'), 'https://v.douyin.com/iRNBho6u/');
    assert.equal(findLink('就是那条讲获客的视频'), null);
  });

  test('抖音、小红书：按域名认作品编号和短链（行为同重构前）', () => {
    assert.deepEqual(match('https://v.douyin.com/iRNBho6u/'), { platform: 'douyin', url: 'https://v.douyin.com/iRNBho6u/', short: true });
    assert.deepEqual(match('https://www.douyin.com/video/7660061608801996068'), { platform: 'douyin', url: 'https://www.douyin.com/video/7660061608801996068', id: '7660061608801996068' });
    assert.equal(match('https://douyin.com/video/7660061608801996068?previous_page=app_code_link').id, '7660061608801996068');
    assert.equal(match('https://www.douyin.com/jingxuan?modal_id=7660061608801996068').id, '7660061608801996068');
    assert.equal(match('https://www.douyin.com/user/MS4wLjAB?modal_id=7591414418983298410').id, '7591414418983298410');
    assert.equal(match('https://www.iesdouyin.com/share/video/7660061608801996068/?region=CN&mid=1').id, '7660061608801996068');
    assert.deepEqual(match('https://www.douyin.com/note/7591414418983298410').reject?.code, 'not_video');
    assert.deepEqual(match('https://www.douyin.com/user/MS4wLjAB').reject?.code, 'unsupported');
    assert.deepEqual(match('http://xhslink.com/a/8ql3TpfRwkE'), { platform: 'xiaohongshu', url: 'http://xhslink.com/a/8ql3TpfRwkE', short: true });
    assert.equal(match('https://xhslink.cn/o/8ql3TpfRwkE').short, true);
    const long = 'https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf?xsec_token=CB%3D&xsec_source=app_share';
    assert.deepEqual(match(long), { platform: 'xiaohongshu', url: long, id: '6ade322d000000002c03beaf' });
    assert.equal(match('https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=abc').id, '6ade322d000000002c03beaf');
    assert.deepEqual(match('https://www.rednote.com/explore/6ade322d000000002c03beaf?xsec_token=abc'), {
      platform: 'xiaohongshu',
      url: 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=abc',
      id: '6ade322d000000002c03beaf',
    });
  });

  test('B 站：b23.tv 短链、BV／av、?p= 分 P；番剧课程 → 要客户上传；空间页 → 不是单条', () => {
    assert.deepEqual(match('https://b23.tv/AbCdEfG'), { platform: 'bilibili', url: 'https://b23.tv/AbCdEfG', short: true });
    assert.deepEqual(match('https://www.bilibili.com/video/BV13x41117TL'), { platform: 'bilibili', url: 'https://www.bilibili.com/video/BV13x41117TL', id: 'BV13x41117TL' });
    assert.deepEqual([match('https://m.bilibili.com/video/BV1bK411W797?p=2&share=x').id, match('https://m.bilibili.com/video/BV1bK411W797?p=2').part], ['BV1bK411W797', 2]);
    assert.equal(match('http://www.bilibili.com/video/av1074402/').id, 'av1074402');
    assert.equal(match('https://www.bilibili.com/video/BV13x41117TL?p=abc').part, undefined);
    assert.deepEqual(match('https://www.bilibili.com/bangumi/play/ep12345').reject, { code: 'login_required', message: '番剧、课程不支持', hint: 'restricted' });
    assert.equal(match('https://www.bilibili.com/cheese/play/ep1').reject?.code, 'login_required');
    assert.equal(match('https://space.bilibili.com/65880958').reject?.hint, 'not_single');
  });

  test('YouTube：watch?v=、shorts/、youtu.be/ 是单条；播放列表、频道 → 不是单条；直播 → 不支持', () => {
    const one = { platform: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', id: 'dQw4w9WgXcQ' };
    for (const u of ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&index=2', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ']) {
      assert.deepEqual(match(u), one, u);
    }
    assert.equal(match('https://www.youtube.com/playlist?list=PL1').reject?.hint, 'not_single');
    assert.equal(match('https://www.youtube.com/@RickAstleyYT').reject?.hint, 'not_single');
    assert.equal(match('https://www.youtube.com/live/abcdefghijk').reject?.hint, 'live');
    assert.equal(match('https://www.youtube.com/watch?v=short').reject?.code, 'unsupported');
  });

  test('视频号和别的平台；域名要真的是那个平台', () => {
    assert.equal(match('https://weixin.qq.com/sph/AbCdEf').platform, 'shipinhao');
    assert.equal(match('https://channels.weixin.qq.com/web/pages/feed?eid=x').platform, 'shipinhao');
    assert.equal(match('https://mp.weixin.qq.com/s/abc').platform, 'other');
    assert.equal(match('https://www.tiktok.com/@a/video/1').platform, 'other');
    assert.equal(match('https://evil.test/douyin.com/video/7660061608801996068').platform, 'other');
    assert.equal(match('https://notyoutube.com/watch?v=dQw4w9WgXcQ').platform, 'other');
  });

  test('跳转停止条件：登录页、验证、404；小红书的“安全限制”；正常作品页不停', () => {
    const code = (u: string) => (xiaohongshu.redirectStop?.(new URL(u)) ?? redirectStop(u))?.code ?? null;
    assert.equal(code('https://www.xiaohongshu.com/login?redirectPath=x'), 'login_required');
    assert.equal(code('https://www.xiaohongshu.com/website-login/captcha?verifyType=124&redirectPath=x'), 'captcha');
    assert.equal(code('https://www.xiaohongshu.com/404/sec_YUjsmwhf?source=xhs_sec_server&originalUrl=x'), 'captcha');
    const gone = redirectStop('https://www.xiaohongshu.com/404/sec_TsVrJlEg?error_code=300031&error_msg=%E5%BD%93%E5%89%8D%E7%AC%94%E8%AE%B0%E6%9A%82%E6%97%B6%E6%97%A0%E6%B3%95%E6%B5%8F%E8%A7%88');
    assert.deepEqual([gone?.code, /当前笔记暂时无法浏览/.test(gone?.message ?? '')], ['expired_or_private', true]);
    assert.equal(code('https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf?xsec_token=a'), null);
    assert.equal(redirectStop('https://passport.bilibili.com/login')?.code, 'login_required');
  });

  test('次数“1.2万”“10+”“3w”；upload_date 按 UTC（同 yt-dlp）', () => {
    assert.deepEqual(['1.2万', '10+', '3w', '86', 7, '', '两千', null].map(parseCount), [12000, 10, 30000, 86, 7, null, null, null]);
    assert.equal(uploadDate(1488353834), '20170301');
    assert.equal(uploadDate(1256453853), '20091025');
    assert.equal(uploadDate(null), null);
  });

  test('页面内嵌 JSON：括号配对（字符串里的括号不算）、裸 undefined、后面紧跟脚本', () => {
    const html = '<script>window.__INITIAL_STATE__={"a":"}{","b":undefined,"c":{"d":[1,{"e":"x\\"}"}]}};(function(){var x={};})();</script>';
    assert.deepEqual(embeddedJson(html, '__INITIAL_STATE__'), { a: '}{', b: null, c: { d: [1, { e: 'x"}' }] } });
    assert.equal(embeddedJson(html, '__playinfo__'), null);
    assert.equal(embeddedJson('<script>window.__playinfo__={坏的}</script>', '__playinfo__'), null);
  });
});

describe('HTTP：短链一跳、页面请求（假服务器）', () => {
  let server: Server;
  let base: string;
  const hits: { path: string; ua: string }[] = [];
  before(async () => {
    server = createServer((req: IncomingMessage, res) => {
      hits.push({ path: req.url ?? '', ua: String(req.headers['user-agent'] ?? '') });
      const routes: Record<string, [number, Record<string, string>]> = {
        '/xhs/ok': [302, { Location: 'https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf?xsec_token=CB%3D&type=video' }],
        '/xhs/login': [302, { Location: 'https://www.xiaohongshu.com/login?redirectPath=x' }],
        '/xhs/gone': [404, {}],
        '/xhs/nojump': [200, {}],
        '/xhs/self': [302, { Location: '/target' }],
        '/xhs/other': [302, { Location: 'https://www.douyin.com/video/7660061608801996068' }],
        '/xhs/sec': [302, { Location: 'https://www.xiaohongshu.com/404/sec_x?source=xhs_sec_server' }],
        '/dy/ok': [301, { Location: 'https://www.iesdouyin.com/share/video/7660061608801996068/?region=CN&mid=1' }],
        '/b23/ok': [302, { Location: 'https://www.bilibili.com/video/BV1bK411W797?p=2&share_source=copy_web' }],
        '/b23/bangumi': [302, { Location: 'https://www.bilibili.com/bangumi/play/ep1' }],
        '/slash': [301, { Location: '/slash/' }],
        '/slash/': [200, {}],
        '/target': [200, {}],
        '/blocked': [412, {}],
      };
      const [status, headers] = routes[(req.url ?? '').split('?')[0]] ?? [500, {}];
      res.writeHead(status, headers);
      res.end('<html>页面</html>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => (hits.length = 0));
  const http: Http = (url, init) => fetch(url, init);
  const short = (platform: 'xiaohongshu' | 'douyin' | 'bilibili', path: string) => resolveShort({ platform, url: `${base}${path}`, short: true }, http, PROVIDERS);

  test('短链只解析一跳，用固定的 iPhone UA，从跳转地址取作品编号、带 xsec_token 的长链接、分 P', async () => {
    assert.deepEqual(await short('xiaohongshu', '/xhs/ok'), {
      platform: 'xiaohongshu',
      url: 'https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf?xsec_token=CB%3D&type=video',
      id: '6ade322d000000002c03beaf',
    });
    assert.equal((await short('douyin', '/dy/ok')).id, '7660061608801996068');
    const b = await short('bilibili', '/b23/ok');
    assert.deepEqual([b.id, b.part], ['BV1bK411W797', 2]);
    assert.equal((await short('bilibili', '/b23/bangumi')).reject?.code, 'login_required', '跳到番剧页：认出来但不支持');
    assert.deepEqual(hits.map((h) => [h.path, h.ua === IPHONE_UA]), [
      ['/xhs/ok', true],
      ['/dy/ok', true],
      ['/b23/ok', true],
      ['/b23/bangumi', true],
    ]);
  });

  test('不跟随跳转；跳到登录页、404、没跳、跳到别的平台、安全限制都停', async () => {
    await failsWith(short('xiaohongshu', '/xhs/self'), 'parse_changed');
    assert.deepEqual(hits.map((h) => h.path), ['/xhs/self'], '跳转目标没有被请求');
    await failsWith(short('xiaohongshu', '/xhs/login'), 'login_required');
    await failsWith(short('xiaohongshu', '/xhs/gone'), 'expired_or_private');
    await failsWith(short('xiaohongshu', '/xhs/nojump'), 'parse_changed', /没有跳转/);
    await failsWith(short('xiaohongshu', '/xhs/other'), 'parse_changed', /认不出/);
    await failsWith(short('xiaohongshu', '/xhs/sec'), 'captcha', /安全限制/);
  });

  test('页面请求：同域名补斜杠可以放行；风控状态码 → captcha；404 → expired；5xx → network', async () => {
    assert.deepEqual(await getPage(`${base}/slash`, http, { sameHostHops: 1 }), { url: `${base}/slash/`, status: 200, text: '<html>页面</html>', contentType: '' });
    await failsWith(getPage(`${base}/slash`, http), 'parse_changed', /跳到了别处/);
    await failsWith(getPage(`${base}/blocked`, http, { blockedStatus: [412] }), 'captcha', /412/);
    await failsWith(getPage(`${base}/xhs/gone`, http), 'expired_or_private');
    await failsWith(getPage(`${base}/nope`, http), 'network', /HTTP 500/);
    await failsWith(getPage(`${base}/xhs/login`, http), 'login_required');
  });

  test('网络错误最多再试 1 次；FetchFail 的登录、验证这类不重试', async () => {
    let n = 0;
    const flaky = async () => {
      if (n++ === 0) throw new TypeError('fetch failed');
      return 'ok';
    };
    assert.equal(await retryNetwork(flaky), 'ok');
    n = 0;
    await failsWith(retryNetwork(async () => {
      n++;
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }) });
    }), 'network', /ECONNRESET/);
    assert.equal(n, 2);
    n = 0;
    await failsWith(retryNetwork(async () => {
      n++;
      throw new FetchFail('captcha', 'x');
    }), 'captcha');
    assert.equal(n, 1);
  });
});

describe('下载器和后处理', () => {
  let media: ReturnType<typeof makeMedia>;
  let env: ReturnType<typeof makeWorkspace>;
  before(() => (media = makeMedia()));
  beforeEach(() => (env = makeWorkspace()));
  afterEach(() => env.cleanup());

  test('单文件：流式写 .part 再改名；第一个地址 403 两次换第二个；超过上限中途停（too_large）', async () => {
    const { http, calls } = fakeHttp({ 'https://a.test/v': () => new Response('', { status: 403 }), 'https://b.test/v': mp4(media.mp4) });
    const file = join(env.ws, 'video.mp4');
    const got = await download(['https://a.test/v', 'https://b.test/v'], file, { http, headers: { Referer: 'r' } });
    assert.deepEqual([got.url, got.bytes, calls.map((c) => c.url)], ['https://b.test/v', media.mp4.length, ['https://a.test/v', 'https://a.test/v', 'https://b.test/v']]);
    assert.equal(calls[2].headers.referer, 'r');
    assert.ok(readFileSync(file).equals(media.mp4));
    assert.ok(!existsSync(`${file}.part`));
    const big = fakeHttp({ 'https://c.test/v': () => new Response(Buffer.alloc(5000), { headers: { 'Content-Type': 'video/mp4' } }) });
    await failsWith(download(['https://c.test/v'], join(env.ws, 'big.mp4'), { http: big.http, maxBytes: 1000 }), 'too_large');
    assert.ok(!existsSync(join(env.ws, 'big.mp4.part')) && !existsSync(join(env.ws, 'big.mp4')));
    const html = fakeHttp({ 'https://d.test/v': () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
    await failsWith(download(['https://d.test/v'], join(env.ws, 'x.mp4'), { http: html.http }), 'parse_changed', /不是媒体文件/);
  });

  test('音视频分轨：各下各的（带各自的请求头），ffmpeg 合并成一个 mp4，临时分轨删掉', { skip: !FFMPEG ? '本机没有 ffmpeg' : false }, async () => {
    const { http, calls } = fakeHttp({ 'https://v.test/video.m4s': mp4(media.videoTrack), 'https://a.test/audio.m4s': mp4(media.audioTrack) });
    const bytes = await downloadMedia(
      { kind: 'split', video: { urls: ['https://v.test/video.m4s'], headers: { Referer: 'https://www.bilibili.com/' } }, audio: { urls: ['https://a.test/audio.m4s'], headers: { Referer: 'https://www.bilibili.com/' } } },
      env.ws,
      { http, env: process.env },
    );
    assert.equal(bytes, media.videoTrack.length + media.audioTrack.length);
    assert.deepEqual(calls.map((c) => [c.url, c.headers.referer]), [
      ['https://v.test/video.m4s', 'https://www.bilibili.com/'],
      ['https://a.test/audio.m4s', 'https://www.bilibili.com/'],
    ]);
    const probe = JSON.parse(
      (await import('node:child_process')).execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width', '-of', 'json', join(env.ws, 'video.mp4')], { encoding: 'utf8' }),
    );
    assert.deepEqual(probe.streams.map((s: any) => s.codec_type).sort(), ['audio', 'video']);
    assert.deepEqual(['video.track.m4s', 'audio.track.m4s'].map((f) => existsSync(join(env.ws, f))), [false, false]);
  });

  test('字幕转 SRT：B 站 JSON、抖音 utterances（同 yt-dlp）、WebVTT、SRT；空的不算', () => {
    assert.equal(srtTime(3723.5), '01:02:03,500');
    assert.equal(toSrt('bilibili-json', fx('bilibili/subtitle-zh.json')), '1\n00:00:00,500 --> 00:00:02,250\n大家好，我是阿滴\n\n2\n00:00:02,250 --> 00:00:04,000\n今天来唱 Closer\n');
    assert.equal(toSrt('douyin-utterances', fx('douyin/caption-zh.json')), '1\n00:00:00,000 --> 00:00:01,800\n三分钟讲清获客\n\n2\n00:00:01,800 --> 00:00:04,200\n第一步，先想清楚你的客户是谁\n');
    assert.equal(toSrt('vtt', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500 align:start\n<c>你好</c>\n\n01:00.000 --> 01:01.000\n再见\n'), '1\n00:00:01,000 --> 00:00:02,500\n你好\n\n2\n00:01:00,000 --> 00:01:01,000\n再见\n');
    assert.equal(toSrt('srt', '1\r\n00:00:00,000 --> 00:00:01,000\r\n嗨\r\n'), '1\n00:00:00,000 --> 00:00:01,000\n嗨\n');
    assert.equal(toSrt('bilibili-json', '{"body":[]}'), '');
    assert.equal(toSrt('douyin-utterances', '坏的'), '');
  });

  test('字幕：按顺序取第一个拿得到、转得出内容的，存 captions.srt', async () => {
    const { http } = fakeHttp({ 'https://s.test/empty.json': json({ body: [] }), 'https://s.test/zh.json': () => new Response(fx('bilibili/subtitle-zh.json')) });
    const logs: string[] = [];
    const lang = await saveCaptions(
      [
        { lang: 'x', format: 'bilibili-json', url: 'https://s.test/down.json' },
        { lang: 'empty', format: 'bilibili-json', url: 'https://s.test/empty.json' },
        { lang: 'ai-zh', format: 'bilibili-json', url: 'https://s.test/zh.json' },
      ],
      env.ws,
      http,
      (l) => logs.push(l),
    );
    assert.equal(lang, 'ai-zh');
    assert.match(readFileSync(join(env.ws, 'captions.srt'), 'utf8'), /大家好，我是阿滴/);
    assert.match(logs[0], /字幕（x）没取到/);
  });

  test('给客户的话：按错误码、平台和细分原因', () => {
    const dy = { name: '抖音', save: '点“分享”→“保存本地”' };
    assert.equal(customerMessage('captcha', { platform: 'douyin', app: dy, allowDownload: false }), '这条抖音作者没开放下载。麻烦用手机录屏把它完整播一遍，再把录屏发给我。');
    assert.equal(customerMessage('too_large', { platform: 'youtube', duration: 3600 }), '这条视频太长或太大（60 分钟），我这边不直接下载。麻烦把要参考的那一段录屏或剪出来发给我。');
    assert.match(customerMessage('login_required', { platform: 'bilibili', app: { name: 'B 站' }, hint: 'restricted' }), /会员、付费或者是番剧课程/);
    assert.match(customerMessage('unsupported', { platform: 'youtube', app: { name: 'YouTube' }, hint: 'backend_missing' }), /YouTube的视频我这边暂时导入不了/);
    assert.match(customerMessage('unsupported', { platform: 'youtube', hint: 'not_single' }), /不是单条视频/);
    assert.match(customerMessage('captcha', { platform: 'youtube', app: { name: 'YouTube' } }), /^这条YouTube视频我这边下不下来/);
    assert.match(customerMessage('expired_or_private', { platform: 'youtube', hint: 'region' }), /地区/);
  });
});

describe('vc fetch 整条流程（假的 fetch／浏览器／yt-dlp）', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let db: Db;
  let media: ReturnType<typeof makeMedia>;
  before(() => (media = makeMedia()));
  beforeEach(() => {
    env = makeWorkspace();
    db = openDb(env.ws);
  });
  afterEach(() => {
    db.close();
    env.cleanup();
  });

  const detail = () => fxJson('douyin/detail.json');
  const dyBrowser = (d: unknown = detail()) => fakeBrowser({ detail: d });
  const run = (text: string, deps: FetchDeps, extraEnv: NodeJS.ProcessEnv = {}, out = 'data/media/CNT-0001/ref/1') =>
    runFetch(db, env.ws, { text, out, cwd: env.ws, env: { ...process.env, VC_YTDLP: '/nonexistent/yt-dlp', ...extraEnv } }, { ytdlp: null, ...deps });
  const rows = () => db.all<any>('SELECT url, platform, item_id, status, error_code, exit_code, out_dir, counted FROM fetch ORDER BY id').map((r) => ({ ...r }));

  test('抖音成功：页面的 detail → 最高 h264 带 Referer 下载 → 封面、平台字幕 → ffprobe → meta.json（yt-dlp 字段 + 旧字段）', async () => {
    const d = fxJson('douyin/detail-captions.json');
    const { http, calls } = fakeHttp({
      'https://v1.dy-cdn.test/h264-1080-high.mp4': mp4(media.mp4),
      'https://p3.dy-img.test/origin-cover.jpeg': jpeg,
      'https://lf-caption.dy-cdn.test/zh.json': () => new Response(fx('douyin/caption-zh.json')),
    });
    const { browser, calls: opened } = dyBrowser(d);
    const r = await run('复制打开抖音 https://www.douyin.com/video/7660061608801996068 看看', { http, browser });
    assert.equal(r.code, 0, r.log.join('\n'));
    assert.deepEqual(opened, [{ url: 'https://www.douyin.com/video/7660061608801996068', captures: ['detail'] }]);
    assert.equal(calls[0].headers.referer, 'https://www.douyin.com/');
    const dir = join(env.ws, 'data/media/CNT-0001/ref/1');
    assert.ok(readFileSync(join(dir, 'video.mp4')).equals(media.mp4));
    assert.match(readFileSync(join(dir, 'captions.srt'), 'utf8'), /^1\n00:00:00,000 --> 00:00:01,800\n三分钟讲清获客/);
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
    assert.deepEqual(meta, r.meta);
    assert.deepEqual(Object.keys(meta), [
      'status', 'platform', 'source_url', 'webpage_url', 'extractor', 'id', 'title', 'description', 'uploader', 'uploader_id', 'timestamp', 'upload_date', 'duration', 'width', 'height',
      'view_count', 'like_count', 'comment_count', 'repost_count', 'collect_count', 'tags', 'thumbnail', 'files', 'fetched_at', 'method',
      'resolved_url', 'desc', 'author', 'published_at', 'duration_s', 'stats',
    ]);
    assert.deepEqual(
      [meta.status, meta.platform, meta.extractor, meta.id, meta.title, meta.uploader, meta.uploader_id, meta.timestamp, meta.upload_date, meta.like_count, meta.repost_count, meta.method, meta.files],
      ['ok', 'douyin', 'Douyin', '7660061608801996068', '三分钟讲清获客', '小宝的百货', '91338405505', 1783497078, '20260708', 12034, 7, 'douyin-web-detail', ['video.mp4', 'cover.jpg', 'captions.srt']],
    );
    // 旧字段兼容一版
    assert.deepEqual([meta.resolved_url, meta.desc, meta.author, meta.published_at, meta.stats], [
      'https://www.douyin.com/video/7660061608801996068',
      '三分钟讲清获客 #创业 #获客技巧',
      { name: '小宝的百货', id: '91338405505' },
      '2026-07-08T15:51:18+08:00',
      { likes: 12034, comments: 56, shares: 7, collects: 890 },
    ]);
    if (FFMPEG) assert.deepEqual([meta.width, meta.height, meta.duration_s === meta.duration, (meta.duration ?? 0) >= 1.1 && (meta.duration ?? 0) <= 1.3], [108, 192, true, true], 'ffprobe 读到的覆盖页面上的');
    assert.deepEqual(rows(), [
      { url: 'https://www.douyin.com/video/7660061608801996068', platform: 'douyin', item_id: '7660061608801996068', status: 'ok', error_code: null, exit_code: 0, out_dir: 'data/media/CNT-0001/ref/1', counted: 1 },
    ]);
  });

  test('小红书成功：短链一跳 → 长链接（manual、iPhone UA）→ 解析 → 下载最高 h264', async () => {
    const long = 'https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf?xsec_token=CB%3D';
    const { http, calls } = fakeHttp({
      'http://xhslink.com/a/8ql3TpfRwkE': () => new Response(null, { status: 302, headers: { Location: long } }),
      [long]: () => new Response(fx('xiaohongshu/video.html'), { headers: { 'Content-Type': 'text/html' } }),
      'http://sns-video.xhscdn.test/1080.mp4': mp4(media.mp4),
      'https://sns-webpic.xhscdn.test/cover': jpeg,
    });
    const r = await run('【小红书】😆 http://xhslink.com/a/8ql3TpfRwkE，复制本条信息', { http, browser: noBrowser });
    assert.equal(r.code, 0, r.log.join('\n'));
    assert.deepEqual(calls.map((c) => [c.url.split('?')[0], c.redirect ?? null, c.headers['user-agent'] === IPHONE_UA]), [
      ['http://xhslink.com/a/8ql3TpfRwkE', 'manual', true],
      ['https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf', 'manual', true],
      ['http://sns-video.xhscdn.test/1080.mp4', 'follow', true],
      ['https://sns-webpic.xhscdn.test/cover!h5_1080jpg', 'follow', true],
    ]);
    assert.deepEqual([r.meta.platform, r.meta.extractor, r.meta.webpage_url, r.meta.id, r.meta.tags, r.meta.like_count, r.meta.method], [
      'xiaohongshu', 'XiaoHongShu', long, '6ade322d000000002c03beaf', ['程序员节', '黑客松巅峰赛', 'ai'], 12000, 'xhs-mobile-initial-state',
    ]);
  });

  test('B 站成功：页面内嵌数据 → 浏览器读页面自己的 playurl → avc 视频 + aac 音频分轨下载合并 → 字幕', { skip: !FFMPEG ? '本机没有 ffmpeg' : false }, async () => {
    const { http, calls } = fakeHttp({
      'https://www.bilibili.com/video/BV13x41117TL/': () => new Response(fx('bilibili/video-page.html'), { headers: { 'Content-Type': 'text/html' } }),
      'https://upos-sz-mirror.bilivideo.test/v32-7.m4s': mp4(media.videoTrack),
      'https://upos-sz-mirror.bilivideo.test/a30280.m4s': mp4(media.audioTrack),
      'https://i2.hdslb.com/': jpeg,
      'https://aisubtitle.hdslb.test/bfs/ai_subtitle/zh.json': () => new Response(fx('bilibili/subtitle-zh.json')),
    });
    const { browser, calls: opened } = fakeBrowser({ playurl: fxJson('bilibili/playurl.json'), player: fxJson('bilibili/player-v2.json') });
    const r = await run('https://www.bilibili.com/video/BV13x41117TL?share=x', { http, browser });
    assert.equal(r.code, 0, r.log.join('\n'));
    assert.deepEqual(opened, [{ url: 'https://www.bilibili.com/video/BV13x41117TL/', captures: ['playurl', 'player'] }]);
    assert.deepEqual(calls.map((c) => c.url.split('?')[0]), [
      'https://www.bilibili.com/video/BV13x41117TL/',
      'https://upos-sz-mirror.bilivideo.test/v32-7.m4s',
      'https://upos-sz-mirror.bilivideo.test/a30280.m4s',
      'https://i2.hdslb.com/bfs/archive/49267ce20bc246be6304bf369a3ded0256854c23.jpg',
      'https://aisubtitle.hdslb.test/bfs/ai_subtitle/zh.json',
    ]);
    assert.ok(calls.slice(1, 3).every((c) => c.headers.referer === 'https://www.bilibili.com/'));
    assert.deepEqual([r.meta.extractor, r.meta.id, r.meta.uploader, r.meta.uploader_id, r.meta.upload_date, r.meta.method, r.meta.files], [
      'BiliBili', 'BV13x41117TL', '阿滴英文', '65880958', '20170301', 'bilibili-browser-playurl', ['video.mp4', 'cover.jpg', 'captions.srt'],
    ]);
    assert.deepEqual([r.meta.width, r.meta.height], [160, 90], '合并后 ffprobe 读到的');
    assert.ok(r.log.some((l) => /音视频分轨，已合并/.test(l)));
  });

  test('YouTube 成功：假 yt-dlp 先读元数据再下载；参数没有 cookie、有 --ignore-config；字幕、封面改成我们的文件名', async () => {
    const log = join(env.ws, 'ytdlp.jsonl');
    const ytEnv = { VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_LOG: log, FAKE_YTDLP_INFO: join(env.ws, '../ws-info.json'), HTTPS_PROXY: 'http://should-not-be-used:1' };
    writeFileSync(ytEnv.FAKE_YTDLP_INFO, fx('youtube/info.json'));
    const r = await run('https://youtu.be/dQw4w9WgXcQ', { http: fakeHttp({}).http, browser: noBrowser, ytdlp: createYtDlp({ ...process.env, ...ytEnv }) }, ytEnv);
    assert.equal(r.code, 0, r.log.join('\n'));
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.ok(c.argv.includes('--ignore-config') && c.argv.includes('--no-playlist'));
      assert.deepEqual(c.argv.slice(c.argv.indexOf('--js-runtimes'), c.argv.indexOf('--js-runtimes') + 2), ['--js-runtimes', 'node']);
      assert.ok(!c.argv.some((a: string) => /cookie/i.test(a)), '不带任何 cookie 参数');
      assert.deepEqual(c.argv.slice(c.argv.indexOf('--proxy'), c.argv.indexOf('--proxy') + 2), ['--proxy', ''], '没设 VC_FETCH_PROXY 就强制直连');
      assert.deepEqual(c.proxyVars, [], '环境里的代理变量去掉了');
    }
    assert.deepEqual(calls[0].argv.slice(-2), ['--', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
    assert.ok(calls[0].argv.includes('--dump-single-json') && calls[0].argv.includes('--skip-download'));
    const dl = calls[1].argv;
    assert.equal(dl[dl.indexOf('--sub-langs') + 1], 'en', '人工英文字幕优先于自动翻译的中文');
    assert.ok(dl.includes('--write-subs') && !dl.includes('--write-auto-subs'));
    assert.equal(dl[dl.indexOf('--max-filesize') + 1], String(1024 ** 3));
    assert.deepEqual(r.meta.files, ['video.mp4', 'cover.jpg', 'captions.srt']);
    assert.ok(['video.mp4', 'cover.jpg', 'captions.srt'].every((f) => existsSync(join(r.outDir, f))));
    assert.ok(!existsSync(join(r.outDir, '.ytdlp-info.json')));
    assert.deepEqual([r.meta.extractor, r.meta.id, r.meta.uploader_id, r.meta.duration, r.meta.upload_date, r.meta.view_count, r.meta.method], [
      'youtube', 'dQw4w9WgXcQ', '@RickAstleyYT', 213, '20091025', 1831499213, 'ytdlp',
    ]);
    // VC_FETCH_PROXY：显式指定出口（先清掉日志，不然同一个作品会直接复用）
    db.run('DELETE FROM fetch');
    const r2 = await run('https://www.youtube.com/shorts/dQw4w9WgXcQ', { http: fakeHttp({}).http, ytdlp: createYtDlp({ ...process.env, ...ytEnv, VC_FETCH_PROXY: 'http://127.0.0.1:3128' }) }, { ...ytEnv, VC_FETCH_PROXY: 'http://127.0.0.1:3128' }, 'ref/yt2');
    assert.equal(r2.code, 0);
    const last = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
    assert.deepEqual(last.argv.slice(last.argv.indexOf('--proxy'), last.argv.indexOf('--proxy') + 2), ['--proxy', 'http://127.0.0.1:3128']);
  });

  test('YouTube：没装 yt-dlp → 3；yt-dlp 报“确认不是机器人” → 2 captcha；元数据说超过时长 → 2 too_large、不下载', async () => {
    let r = await run('https://youtu.be/dQw4w9WgXcQ', { http: fakeHttp({}).http, ytdlp: null });
    assert.deepEqual([r.code, r.meta.error_code], [3, 'unsupported']);
    assert.match(r.meta.customer_message!, /YouTube的视频我这边暂时导入不了/);
    const log = join(env.ws, 'ytdlp.jsonl');
    const info = join(env.ws, '../ws-info.json');
    writeFileSync(info, fx('youtube/info.json'));
    const ytEnv = { VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_LOG: log, FAKE_YTDLP_INFO: info, FAKE_YTDLP_ERROR: 'Sign in to confirm you’re not a bot. This helps protect our community. Use --cookies-from-browser or --cookies' };
    r = await run('https://youtu.be/dQw4w9WgXcQ', { http: fakeHttp({}).http, ytdlp: createYtDlp({ ...process.env, ...ytEnv }) }, ytEnv);
    assert.deepEqual([r.code, r.meta.error_code, r.meta.status], [2, 'captcha', 'needs_upload']);
    const okEnv = { VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_LOG: log, FAKE_YTDLP_INFO: info, VC_FETCH_MAX_DURATION: '120' };
    r = await run('https://youtu.be/dQw4w9WgXcQ', { http: fakeHttp({}).http, ytdlp: createYtDlp({ ...process.env, ...okEnv }) }, okEnv, 'ref/long');
    assert.deepEqual([r.code, r.meta.error_code, r.meta.id, r.meta.duration], [2, 'too_large', 'dQw4w9WgXcQ', 213]);
    assert.match(r.meta.customer_message!, /4 分钟/);
    assert.ok(!existsSync(join(r.outDir, 'video.mp4')));
    assert.ok(!readFileSync(log, 'utf8').includes('--load-info-json'), '超过时长不下载');
    // 大小超过（按 yt-dlp 给的 filesize 估）
    const sizeEnv = { ...okEnv, VC_FETCH_MAX_DURATION: '1200', VC_FETCH_MAX_BYTES: String(50 * 1024 * 1024) };
    r = await run('https://youtu.be/dQw4w9WgXcQ', { http: fakeHttp({}).http, ytdlp: createYtDlp({ ...process.env, ...sizeEnv }) }, sizeEnv, 'ref/big');
    assert.deepEqual([r.code, r.meta.error_code], [2, 'too_large']);
  });

  test('小红书页面改版（parse_changed）时退到 yt-dlp 跑同一条长链接；登录页这类不退', async () => {
    const long = 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=a';
    const log = join(env.ws, 'ytdlp.jsonl');
    const info = join(env.ws, '../xhs-info.json');
    writeFileSync(info, JSON.stringify({ ...fxJson('youtube/info.json'), id: '6ade322d000000002c03beaf', extractor: 'XiaoHongShu', webpage_url: long, duration: 30 }));
    const ytEnv = { VC_YTDLP: FAKE_YTDLP, FAKE_YTDLP_LOG: log, FAKE_YTDLP_INFO: info };
    let { http } = fakeHttp({ [long]: () => new Response('<html><body>改版了</body></html>') });
    let r = await run(long, { http, ytdlp: createYtDlp({ ...process.env, ...ytEnv }) }, ytEnv);
    assert.equal(r.code, 0, r.log.join('\n'));
    assert.deepEqual([r.meta.method, r.meta.extractor, r.meta.id], ['xhs-ytdlp-fallback', 'XiaoHongShu', '6ade322d000000002c03beaf']);
    assert.ok(r.log.some((l) => /改用 yt-dlp/.test(l)));
    db.run('DELETE FROM fetch'); // 不然同一个作品会直接复用
    ({ http } = fakeHttp({ [long]: () => new Response(null, { status: 302, headers: { Location: 'https://www.xiaohongshu.com/login' } }) }));
    r = await run(long, { http, ytdlp: createYtDlp({ ...process.env, ...ytEnv }) }, ytEnv, 'ref/2');
    assert.deepEqual([r.code, r.meta.error_code], [2, 'login_required']);
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 2, '登录页不退到 yt-dlp');
  });

  test('要客户上传（退出码 2）：登录页、图文、验证、不公开；网络错误（4）；不重试；给客户的话按平台和能不能下载', async () => {
    const long = 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=a';
    let { http, calls } = fakeHttp({ [long]: () => new Response(null, { status: 302, headers: { Location: 'https://www.xiaohongshu.com/login?redirectPath=x' } }) });
    let r = await run(long, { http });
    assert.deepEqual([r.code, r.meta.status, r.meta.error_code, calls.length], [2, 'needs_upload', 'login_required', 1]);
    assert.equal(r.meta.customer_message, '这条小红书我这边下不下来。麻烦在小红书 App 里打开它，点右上角“…”→“保存视频”后发给我；没有这个按钮的话，用手机录屏发给我也行。');
    assert.deepEqual([existsSync(join(r.outDir, 'video.mp4')), existsSync(join(r.outDir, 'meta.json')), r.meta.files], [false, true, []]);

    ({ http, calls } = fakeHttp({ [long]: () => new Response(fx('xiaohongshu/image.html')) }));
    r = await run(long, { http });
    assert.deepEqual([r.code, r.meta.error_code, r.meta.title], [2, 'not_video', null]);
    assert.match(r.meta.customer_message!, /图文/);

    const gone = { ...detail(), aweme_detail: { ...detail().aweme_detail, status: { private_status: 2 } } };
    r = await run('https://www.douyin.com/video/7660061608801996068', { http, browser: dyBrowser(gone).browser });
    assert.deepEqual([r.code, r.meta.error_code], [2, 'expired_or_private']);
    r = await run('https://www.douyin.com/video/7660061608801996068', { http, browser: fakeBrowser({}, { captcha: true }).browser });
    assert.deepEqual([r.code, r.meta.error_code], [2, 'captcha']);
    assert.match(r.meta.customer_message!, /^这条抖音我这边下不下来/);
    const noDl = fakeHttp({}); // 视频地址全连不上 → network
    r = await run('https://www.douyin.com/video/7660061608801996068', { http: noDl.http, browser: dyBrowser().browser });
    assert.deepEqual([r.code, r.meta.error_code], [4, 'network']);
    assert.equal(noDl.calls.length, 4, '两个地址各试两次');
    assert.equal(r.meta.customer_message, '这会儿连不上，我稍后再试一次；着急的话也可以把视频保存到手机后直接发给我。');
    r = await run('https://www.douyin.com/note/7591414418983298410', { http, browser: noBrowser });
    assert.deepEqual([r.code, r.meta.error_code], [2, 'not_video']);
    r = await run('https://www.bilibili.com/bangumi/play/ep12345', { http, browser: noBrowser });
    assert.deepEqual([r.code, r.meta.error_code], [2, 'login_required']);
    assert.match(r.meta.customer_message!, /番剧/);
  });

  test('链接无效或不支持的平台（退出码 3）：视频号、别的平台、没有链接、不是作品页；不联网、不占名额', async () => {
    const { http, calls } = fakeHttp({});
    const cases: [string, string, RegExp][] = [
      ['https://weixin.qq.com/sph/AbCdEf', 'shipinhao', /视频号.*录屏/],
      ['https://www.tiktok.com/@a/video/1', 'other', /只能导入抖音、小红书、B 站和 YouTube/],
      ['就是那条讲获客的视频', '', /没在你发的内容里找到/],
      ['https://www.douyin.com/user/MS4wLjAB', 'douyin', /没在你发的内容里找到/],
      ['https://www.youtube.com/playlist?list=PL1', 'youtube', /不是单条视频/],
    ];
    for (const [text, platform, msg] of cases) {
      const r = await run(text, { http, browser: noBrowser });
      assert.deepEqual([r.code, r.meta.status, r.meta.error_code, r.meta.platform ?? ''], [3, 'needs_upload', 'unsupported', platform], text);
      assert.match(r.meta.customer_message!, msg, text);
    }
    assert.equal(calls.length, 0);
    assert.deepEqual(rows().map((x) => [x.platform, x.exit_code, x.counted]), [
      ['shipinhao', 3, 0],
      ['other', 3, 0],
      [null, 3, 0],
      ['douyin', 3, 0],
      ['youtube', 3, 0],
    ]);
    assert.equal(rows()[2].url, '就是那条讲获客的视频', '没有链接时记原文');
  });

  test('网络错误（退出码 4）：连不上的请求最多重试 1 次；第二次成功就算成功', async () => {
    const long = 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=a';
    const { http, calls } = fakeHttp({ [long]: new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }) }) });
    let r = await run(long, { http });
    assert.deepEqual([r.code, r.meta.error_code, calls.length], [4, 'network', 2]);
    assert.ok(r.log.some((l) => /ECONNRESET/.test(l)));
    let n = 0;
    const flaky: Http = async (url) => {
      if (url === long && n++ === 0) throw new TypeError('fetch failed');
      if (url === long) return new Response(fx('xiaohongshu/video.html'));
      return mp4(media.mp4)();
    };
    r = await run(long, { http: flaky }, {}, 'ref/flaky');
    assert.equal(r.code, 0);
  });

  test('去重：同平台同作品已成功、文件还在就复用（不联网、不占名额、reused: true）；文件没了就重新下', async () => {
    const { http, calls } = fakeHttp({ 'https://v1.dy-cdn.test/h264-1080-high.mp4': mp4(media.mp4), 'https://p3.dy-img.test/origin-cover.jpeg': jpeg });
    const first = await run('https://www.douyin.com/video/7660061608801996068', { http, browser: dyBrowser().browser }, {}, 'ref/a');
    assert.equal(first.code, 0);
    const n = calls.length;
    const again = await run('换个说法 https://www.douyin.com/jingxuan?modal_id=7660061608801996068', { http, browser: noBrowser }, {}, 'ref/b');
    assert.deepEqual([again.code, again.meta.reused, again.meta.id, again.meta.source_url, calls.length], [0, true, '7660061608801996068', 'https://www.douyin.com/jingxuan?modal_id=7660061608801996068', n]);
    assert.ok(readFileSync(join(again.outDir, 'video.mp4')).equals(media.mp4));
    assert.equal(statSync(join(again.outDir, 'video.mp4')).ino, statSync(join(first.outDir, 'video.mp4')).ino, '硬链接，不多占空间');
    assert.deepEqual(JSON.parse(readFileSync(join(again.outDir, 'meta.json'), 'utf8')).reused, true);
    // 原目录里的视频删了：不复用，重新下
    (await import('node:fs')).rmSync(join(env.ws, 'ref/a'), { recursive: true });
    (await import('node:fs')).rmSync(join(env.ws, 'ref/b'), { recursive: true });
    const fresh = await run('https://www.douyin.com/video/7660061608801996068', { http, browser: dyBrowser().browser }, {}, 'ref/c');
    assert.deepEqual([fresh.code, fresh.meta.reused], [0, undefined]);
    assert.deepEqual(rows().map((x) => [x.out_dir, x.counted]), [
      ['ref/a', 1],
      ['ref/b', 0],
      ['ref/c', 1],
    ]);
  });

  test('去重：短链要解析一跳才知道作品，解析后发现下过就复用、名额退回', async () => {
    const long = 'https://www.xiaohongshu.com/discovery/item/6ade322d000000002c03beaf?xsec_token=CB%3D';
    const { http, calls } = fakeHttp({
      'http://xhslink.com/a/8ql3TpfRwkE': () => new Response(null, { status: 302, headers: { Location: long } }),
      [long]: () => new Response(fx('xiaohongshu/video.html')),
      'http://sns-video.xhscdn.test/1080.mp4': mp4(media.mp4),
    });
    assert.equal((await run(long, { http }, {}, 'ref/1')).code, 0);
    const before = calls.length;
    const r = await run('http://xhslink.com/a/8ql3TpfRwkE', { http }, {}, 'ref/2');
    assert.deepEqual([r.code, r.meta.reused, calls.length - before], [0, true, 1], '只解析了一跳');
    assert.deepEqual(rows().map((x) => x.counted), [1, 0]);
    assert.ok(r.log.some((l) => /名额退回/.test(l)));
  });

  test('限额：每天 VC_FETCH_DAILY_LIMIT 次（只算走到网络的），超了返回 2 rate_limited 且不联网；第二天重新算', async () => {
    const long = 'https://www.xiaohongshu.com/explore/6ade322d000000002c03beaf?xsec_token=a';
    const { http, calls } = fakeHttp({ [long]: () => new Response(null, { status: 302, headers: { Location: 'https://www.xiaohongshu.com/login' } }) });
    const day1 = Date.parse('2026-10-28T10:00:00+08:00');
    const limit = { VC_FETCH_DAILY_LIMIT: '2' };
    for (let i = 0; i < 2; i++) assert.equal((await run(long, { http, now: () => day1 + i }, limit)).code, 2);
    assert.equal((await run('https://weixin.qq.com/sph/x', { http, now: () => day1 }, limit)).code, 3, '不支持的不占名额');
    const over = await run(long, { http, now: () => day1 + 9 }, limit);
    assert.deepEqual([over.code, over.meta.error_code, over.meta.platform], [2, 'rate_limited', 'xiaohongshu']);
    assert.equal(over.meta.customer_message, '今天导入链接的次数用完了。麻烦把这条视频保存到手机（或者录屏）后直接发给我。');
    assert.equal(calls.length, 2, '超了不联网');
    assert.equal((await run(long, { http, now: () => Date.parse('2026-10-28T23:59:00+08:00') }, limit)).meta.error_code, 'rate_limited');
    assert.equal((await run(long, { http, now: () => Date.parse('2026-10-29T00:01:00+08:00') }, limit)).meta.error_code, 'login_required');
    assert.deepEqual(rows().map((x) => [x.error_code, x.counted]), [
      ['login_required', 1],
      ['login_required', 1],
      ['unsupported', 0],
      ['rate_limited', 0],
      ['rate_limited', 0],
      ['login_required', 1],
    ]);
    db.run('DELETE FROM fetch');
    for (let i = 0; i < 20; i++) db.run("INSERT INTO fetch (started_at, url, status, out_dir, counted) VALUES ('2026-10-30T09:00:00+08:00', 'x', 'ok', 'o', 1)");
    assert.equal((await run(long, { http, now: () => Date.parse('2026-10-30T12:00:00+08:00') })).meta.error_code, 'rate_limited', '缺省 20 次');
  });

  test('大小上限：页面给的大小超过 VC_FETCH_MAX_BYTES 不下载；下载中途超过也停', async () => {
    const d = detail();
    const { http, calls } = fakeHttp({ 'https://v1.dy-cdn.test/h264-1080-high.mp4': mp4(media.mp4) });
    let r = await run('https://www.douyin.com/video/7660061608801996068', { http, browser: dyBrowser(d).browser }, { VC_FETCH_MAX_BYTES: String(20 * 1024 * 1024) });
    assert.deepEqual([r.code, r.meta.error_code, calls.length], [2, 'too_large', 0], '页面说 27 MB，上限 20 MB');
    d.aweme_detail.video.bit_rate.forEach((b: any) => delete b.play_addr.data_size);
    r = await run('https://www.douyin.com/video/7660061608801996068', { http, browser: dyBrowser(d).browser }, { VC_FETCH_MAX_BYTES: '100' }, 'ref/2');
    assert.deepEqual([r.code, r.meta.error_code, existsSync(join(r.outDir, 'video.mp4.part'))], [2, 'too_large', false]);
  });
});

describe('vc fetch 命令行', () => {
  let env: ReturnType<typeof makeWorkspace>;
  beforeEach(() => (env = makeWorkspace()));
  afterEach(() => env.cleanup());

  test('stdout 最后一行是 meta.json；stderr 写错误码和给客户的话；退出码照约定', async () => {
    let r = await vcAsync(env.ws, ['fetch', 'https://weixin.qq.com/sph/AbCdEf', '--out', 'ref/sph']);
    assert.equal(r.code, 3);
    assert.deepEqual(r.json, JSON.parse(readFileSync(join(env.ws, 'ref/sph/meta.json'), 'utf8')));
    assert.deepEqual([r.json.status, r.json.error_code, r.json.platform], ['needs_upload', 'unsupported', 'shipinhao']);
    assert.equal(r.stderr, `unsupported：${r.json.customer_message}\n`);
    r = await vcAsync(env.ws, ['fetch', '看看', 'https://www.tiktok.com/@a/video/1', '这个', '--out', 'ref/tt']);
    assert.deepEqual([r.code, r.json.source_url], [3, 'https://www.tiktok.com/@a/video/1']);
    r = await vcAsync(env.ws, ['fetch', 'https://www.douyin.com/video/7660061608801996068', '--out', 'ref/dy'], { env: { VC_FETCH_DAILY_LIMIT: '0' } });
    assert.deepEqual([r.code, r.json.error_code], [2, 'rate_limited']);
    r = await vcAsync(env.ws, ['fetch', 'https://www.douyin.com/video/1']);
    assert.deepEqual([r.code, r.stderr], [2, '缺少 --out <目录>\n']);
    r = await vcAsync(env.ws, ['fetch', '--out', 'x']);
    assert.deepEqual([r.code, r.stderr], [2, '缺少链接\n']);
    const db = openDb(env.ws);
    try {
      assert.deepEqual(db.all<any>('SELECT platform, error_code, exit_code, out_dir FROM fetch ORDER BY id').map((x) => [x.platform, x.error_code, x.exit_code, x.out_dir]), [
        ['shipinhao', 'unsupported', 3, 'ref/sph'],
        ['other', 'unsupported', 3, 'ref/tt'],
        ['douyin', 'rate_limited', 2, 'ref/dy'],
      ]);
    } finally {
      db.close();
    }
  });

  test('经 bin/vc 子进程：退出码原样传出来', async () => {
    mkdirSync(join(env.ws, 'sub'));
    const r = await vcBin(['fetch', '【视频号】https://channels.weixin.qq.com/web/pages/feed?eid=x', '--out', 'out'], { cwd: join(env.ws, 'sub') });
    assert.equal(r.code, 3);
    assert.equal(r.json.platform, 'shipinhao');
    assert.ok(existsSync(join(env.ws, 'sub/out/meta.json')));
  });
});
