// 网页文章：公众号和通用正文提取（真实页面截下来的夹具）、登录墙／验证页／付费墙／已删除、GBK 页面、
// 去重用的地址规范化、runRead 整条流程（假 HTTP，不连外网）和单独的每天名额。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDb, type Db } from '../src/db/db.ts';
import { normalizeUrl, parseDate, splitTitle } from '../src/fetch/article.ts';
import type { Page } from '../src/fetch/http.ts';
import { reserve } from '../src/fetch/ledger.ts';
import { web, wechat } from '../src/fetch/providers/index.ts';
import { extractGeneric } from '../src/fetch/providers/web.ts';
import { extractWechat, scriptVar } from '../src/fetch/providers/wechat.ts';
import { matchArticle, runRead } from '../src/fetch/read.ts';
import { FIXTURES, makeWorkspace } from './helpers.ts';
import { failsWith, fakeHttp, jpeg } from './fetch-helpers.ts';

const raw = (name: string) => readFileSync(join(FIXTURES, 'articles', name));
const page = (name: string, url: string): Page => ({ url, status: 200, text: raw(name).toString('utf8'), contentType: 'text/html; charset=utf-8' });
const html = (name: string, contentType = 'text/html; charset=utf-8') => () => new Response(raw(name), { headers: { 'Content-Type': contentType } });

const WX = 'https://mp.weixin.qq.com/s/gwjwcDAZ6ETECfm8_BVA1A';
const NEWS = 'https://www.chinanews.com.cn/gn/2026/10-29/10722568.shtml';
const WX_COVER = 'https://mmbiz.qpic.cn/mmbiz_jpg/QaRWjMxooXt9K98FAesSANRLiaNwDND6RKywrduSDVGHVLKe1rhhPcnzjj5cOZMlV0Mm7g3siafbmObcBcQr1QUjBbMeHe108NxbQ4sTsSkoA/0?wx_fmt=jpeg';

describe('文章提取', () => {
  test('公众号：#js_content 正文、标题、公众号名、发布时间、首图；脚本里的“违规”“付费”不算边界', () => {
    const a = extractWechat(page('wechat.html', WX));
    assert.equal(a.title, '“期待很快在北京见面！”普京访华前发表视频讲话（完整版）');
    assert.equal(a.site_name, '人民日报');
    assert.equal(a.author, null, 'meta author 是空的');
    assert.equal(a.timestamp, 1779153529);
    assert.equal(a.thumbnail, WX_COVER);
    assert.equal(a.canonical_url, WX);
    assert.match(a.markdown, /^应国家主席习近平邀请，俄罗斯总统普京于5月19日至20日对中国进行国事访问。/);
    assert.match(a.markdown, /\n\n来源：新华社\n\n/);
    assert.match(a.markdown, /\*\*觉得好看，请点这里↓↓↓\*\*/, '套娃加粗拆掉了，没有一串 ****');
    assert.doesNotMatch(a.markdown, /\*{4}/);
    // 懒加载的 data-src 换成图片地址，只记链接
    assert.deepEqual(a.images, ['https://mmbiz.qpic.cn/mmbiz/xrFYciaHL08BMq1Er5otH3veEWm0Gm4EcXDCzQM0GqPIQicibBUEVGskz2ElAmhtSqbPxvdIEWBslRSvlficibUDVeg/640?wx_fmt=gif']);
    assert.ok(a.markdown.includes(`![](${a.images[0]})`));
    assert.equal(scriptVar('var ct=et(r,G); var ct = "1779153529";', 'ct'), '1779153529', '压缩脚本里同名变量不是字符串的跳过');
    assert.equal(scriptVar('var nickname = htmlDecode("A&amp;B \\x26 C");', 'nickname'), 'A&B & C');
  });

  test('普通新闻页：通用正文提取；标题去掉站名尾巴；百度新闻源标记里的时间（+08:00）；协议相对的图片地址补成 https；段首全角空格去掉', () => {
    const a = extractGeneric(page('chinanews.html', NEWS));
    assert.equal(a.title, '探寻“中国之治”的成功密码——新时代全面从严治党为世界政党建设带来深刻启迪');
    assert.equal(a.site_name, '中新网');
    assert.equal(a.author, '胡寒笑', 'meta author 是站点英文名 chinanews，不算；用 #author_baidu');
    assert.equal(a.timestamp, Date.parse('2026-10-29T10:29:45+08:00') / 1000);
    assert.equal(a.images[0], 'https://i2.chinanews.com.cn/simg/cmshd/2026/10/29/2f71ed33730848159774551b4cf41110.jpg');
    assert.equal(a.thumbnail, a.images[0]);
    assert.match(a.markdown, /\n\n金秋的北京，汇聚世界目光。\n\n/);
    assert.doesNotMatch(a.markdown, /\u3000/);
    assert.doesNotMatch(a.markdown, /即时 时政 财经/, '导航不进正文');
  });

  test('GBK 编码的博客：按页面声明的编码解码；文字里的发布时间；图片和链接改成绝对地址', async () => {
    const env = makeWorkspace();
    const db = openDb(env.ws);
    try {
      const url = 'http://blog.example.cn/2026/10/note.html?utm_source=wx';
      const { http } = fakeHttp({ [url.split('?')[0]]: html('gbk-blog.html', 'text/html'), 'http://blog.example.cn/img/a.jpg': jpeg });
      const out = join(env.ws, 'a');
      const r = await runRead(db, env.ws, { url, out, env: {} }, { http });
      assert.equal(r.code, 0, JSON.stringify(r.meta));
      assert.deepEqual([r.meta.title, r.meta.site_name, r.meta.author], ['小店获客笔记', '张三的博客', '张三']);
      assert.equal(r.meta.published_at, '2026-10-20T21:05:00+08:00');
      assert.equal(r.meta.webpage_url, 'http://blog.example.cn/2026/10/note.html');
      const md = readFileSync(join(out, 'article.md'), 'utf8');
      assert.match(md, /这是第1段正文，讲的是本地餐饮小店怎么用短视频获客/);
      assert.match(md, /!\[门店\]\(http:\/\/blog\.example\.cn\/img\/a\.jpg\)/);
      assert.match(md, /\[上一篇\]\(http:\/\/blog\.example\.cn\/2026\/09\/old\.html\)/);
      assert.deepEqual(r.meta.files, ['article.md', 'cover.jpg'], '没有 og:image 时正文第一张图当首图');
    } finally {
      db.close();
      env.cleanup();
    }
  });

  test('边界：登录墙、人机验证、付费墙（JSON-LD isAccessibleForFree）、公众号已删除', async () => {
    await failsWith(() => extractGeneric(page('login-wall.html', 'https://biz.example.com/p/1')), 'login_required', /登录/);
    await failsWith(() => extractGeneric(page('captcha.html', 'https://www.example.com/a')), 'captcha');
    const paid = await failsWith(() => extractGeneric(page('paywall.html', 'https://news.example.com/a')), 'login_required');
    assert.equal(paid.hint, 'restricted');
    await failsWith(() => extractWechat(page('wechat-deleted.html', 'https://mp.weixin.qq.com/s/abcdefg')), 'expired_or_private', /已被发布者删除/);
  });

  test('标题尾巴和日期的几种写法', () => {
    assert.deepEqual(splitTitle('门店获客 | 36氪', '36氪'), { title: '门店获客', site: '36氪' });
    assert.deepEqual(splitTitle('GPT-6 来了 - 某某日报', null), { title: 'GPT-6 来了', site: '某某日报' });
    assert.deepEqual(splitTitle('上海-杭州 双城记', null), { title: '上海-杭州 双城记', site: null });
    assert.equal(parseDate('2026-10-29T02:29:45Z'), Date.parse('2026-10-29T02:29:45Z') / 1000);
    assert.equal(parseDate('2026年10月29日 10:29'), Date.parse('2026-10-29T10:29:00+08:00') / 1000);
    assert.equal(parseDate('2026/10/29'), Date.parse('2026-10-29T00:00:00+08:00') / 1000);
    assert.equal(parseDate('2026-10-29T10:29:45.123+0800'), Date.parse('2026-10-29T10:29:45+08:00') / 1000);
    assert.equal(parseDate('1779153529'), 1779153529);
    assert.equal(parseDate('昨天'), null);
  });
});

describe('文章链接认领和规范化（去重用）', () => {
  test('公众号 /s/<编号> 和带分享参数的同一篇是一个键；长链接按 __biz、mid、idx；其他网页走通用 provider', () => {
    const a = matchArticle(`${WX}?scene=1&from=timeline#rd`)!;
    assert.equal(a.provider, wechat);
    assert.deepEqual(a.ref, { site: 'wechat', url: WX, key: 'gwjwcDAZ6ETECfm8_BVA1A', id: 'gwjwcDAZ6ETECfm8_BVA1A' });
    const long = matchArticle('https://mp.weixin.qq.com/s?__biz=MzA1&mid=2650&idx=2&sn=abc&chksm=zz&scene=27#wechat_redirect')!;
    assert.deepEqual([long.ref.key, long.ref.url], ['MzA1_2650_2', 'https://mp.weixin.qq.com/s?__biz=MzA1&mid=2650&idx=2&sn=abc']);
    const n = matchArticle(`${NEWS}?utm_source=wx&spm=1.2`)!;
    assert.equal(n.provider, web);
    assert.equal(n.ref.url, NEWS);
    const key = (u: string) => normalizeUrl(new URL(u));
    assert.equal(key('http://www.Example.com/a/b/?b=2&a=1&utm_medium=x#top'), key('https://example.com/a/b?a=1&b=2'));
    assert.notEqual(key('https://example.com/a?id=1'), key('https://example.com/a?id=2'));
    assert.equal(matchArticle('ftp://example.com/a'), null);
  });
});

describe('runRead：读一篇文章', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let db: Db;
  beforeEach(() => {
    env = makeWorkspace();
    db = openDb(env.ws);
  });
  afterEach(() => {
    db.close();
    env.cleanup();
  });
  const rows = () => db.all<any>('SELECT kind, platform, item_id, status, error_code, counted FROM fetch ORDER BY id').map((x) => ({ ...x }));

  test('公众号文章：article.md（标题、来源、原文链接、正文）、cover.jpg、meta.json；记一行 article 类日志', async () => {
    const { http, calls } = fakeHttp({ [WX]: html('wechat.html'), [WX_COVER]: jpeg });
    const out = join(env.ws, 'data/media/_knowledge/x');
    const r = await runRead(db, env.ws, { url: `${WX}?scene=1`, out, env: {} }, { http, now: () => Date.parse('2026-10-29T15:00:00+08:00') });
    assert.equal(r.code, 0);
    assert.equal(calls[0].url, WX, '分享参数去掉再请求');
    assert.match(calls[0].headers['user-agent'], /Chrome/);
    assert.ok(!('cookie' in calls[0].headers), '不带 cookie');
    const md = readFileSync(join(out, 'article.md'), 'utf8');
    assert.equal(md.split('\n')[0], '# “期待很快在北京见面！”普京访华前发表视频讲话（完整版）');
    assert.equal(md.split('\n')[2], `> 人民日报 · 2026-05-19 09:18 · 原文：${WX}?scene=1`);
    assert.ok(existsSync(join(out, 'cover.jpg')));
    const meta = JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8'));
    assert.deepEqual(
      [meta.status, meta.kind, meta.site, meta.id, meta.site_name, meta.published_at, meta.files, meta.fetched_at],
      ['ok', 'article', 'wechat', 'gwjwcDAZ6ETECfm8_BVA1A', '人民日报', '2026-05-19T09:18:49+08:00', ['article.md', 'cover.jpg'], '2026-10-29T15:00:00+08:00'],
    );
    assert.ok(meta.word_count > 100);
    assert.deepEqual(rows(), [{ kind: 'article', platform: 'wechat', item_id: 'gwjwcDAZ6ETECfm8_BVA1A', status: 'ok', error_code: null, counted: 1 }]);
  });

  test('停下来的：要登录（401 或跳到登录页）、风控（403）、链接是文件、删了（404）；给客户的话说怎么把文章发来', async () => {
    const { http } = fakeHttp({
      'https://a.example.com/401': () => new Response('no', { status: 401 }),
      'https://a.example.com/403': () => new Response('no', { status: 403 }),
      'https://a.example.com/gone': () => new Response('no', { status: 404 }),
      'https://a.example.com/pdf': () => new Response('%PDF', { headers: { 'Content-Type': 'application/pdf' } }),
      'https://a.example.com/moved': () => new Response(null, { status: 302, headers: { Location: 'https://passport.example.com/login?next=x' } }),
      'https://a.example.com/wall': html('login-wall.html'),
    });
    const read = (path: string) => runRead(db, env.ws, { url: `https://a.example.com/${path}`, out: join(env.ws, path), env: {} }, { http });
    const cases: [string, string, RegExp][] = [
      ['401', 'login_required', /要登录才能看全文.*复制成文档/],
      ['moved', 'login_required', /要登录/],
      ['wall', 'login_required', /要登录/],
      ['403', 'captcha', /人机验证/],
      ['pdf', 'unsupported', /是一个文件，不是网页/],
      ['gone', 'expired_or_private', /打不开/],
    ];
    for (const [path, code, message] of cases) {
      const r = await read(path);
      assert.equal(r.meta.status, 'needs_upload', path);
      assert.equal(r.meta.error_code, code, path);
      assert.match(r.meta.customer_message ?? '', message, path);
      assert.equal(r.code, code === 'unsupported' ? 3 : 2);
      assert.ok(!existsSync(join(env.ws, path, 'article.md')));
      assert.equal(JSON.parse(readFileSync(join(env.ws, path, 'meta.json'), 'utf8')).error_code, code);
    }
  });

  test('名额：网页文章每天 VC_READ_DAILY_LIMIT 次（缺省 50），和平台视频的分开算', async () => {
    const { http } = fakeHttp({ [WX]: html('wechat.html'), [NEWS]: html('chinanews.html') });
    const envVars = { VC_READ_DAILY_LIMIT: '1', VC_FETCH_DAILY_LIMIT: '1' };
    assert.equal((await runRead(db, env.ws, { url: WX, out: join(env.ws, 'a'), env: envVars }, { http })).code, 0);
    const r = await runRead(db, env.ws, { url: NEWS, out: join(env.ws, 'b'), env: envVars }, { http });
    assert.equal(r.meta.error_code, 'rate_limited');
    assert.match(r.meta.customer_message ?? '', /今天导入网页文章的次数用完了/);
    // 平台视频的名额没被占
    const v = reserve(db, env.ws, { now: Date.now(), url: 'x', platform: 'douyin', itemId: '1', outDir: env.ws, count: true, env: envVars });
    assert.equal(v.limited, false);
    assert.deepEqual(rows().map((x) => [x.kind, x.counted, x.error_code]), [
      ['article', 1, null],
      ['article', 0, 'rate_limited'],
      ['video', 1, null],
    ]);
  });
});
