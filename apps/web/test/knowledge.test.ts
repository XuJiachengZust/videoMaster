import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/client.ts';
import { normalizeMaterial } from '../src/api/normalize.ts';
import type { Material } from '../src/api/types.ts';
import {
  canReplace,
  cueTime,
  detailFacts,
  detailTexts,
  detectLink,
  draftAfterImport,
  filterKnowledge,
  importResultText,
  isReference,
  lengthLabel,
  linkHint,
  parseCues,
  parseTimedLines,
  sourceCounts,
  sourceOf,
  stateLabel,
  statItems,
  textFormat,
  usedByLabels,
} from '../src/lib/knowledge.ts';
import { hrefFor, parseRoute } from '../src/lib/route.ts';

const loc = (href: string) => {
  const u = new URL(href, 'http://x');
  return { pathname: u.pathname, search: u.search, hash: u.hash };
};

const m = (over: Partial<Material>): Material => ({ id: 'm', name: 'x', scope: '_inbox', kind: 'other', path: '', size: 0, status: 'done', steps: [], ...over });

const items: Material[] = [
  m({ id: 'u1', name: '公司介绍.pdf', kind: 'doc', origin: 'upload', createdAt: '2026-10-20T01:00:00Z' }),
  m({ id: 'dy', name: 'x', title: '售后做好了，客户自己会回来', origin: 'link', platform: 'douyin', uploader: '王老板讲生意', createdAt: '2026-10-23T01:00:00Z', usedBy: ['STY-0001'] }),
  m({ id: 'xhs', title: '设备保养别再踩坑', origin: 'link', platform: 'xiaohongshu', scope: 'CNT-0006', createdAt: '2026-10-27T01:00:00Z' }),
  m({
    id: 'bili',
    origin: 'link',
    platform: 'bilibili',
    status: 'processing',
    steps: [
      { name: '读取作品信息', status: 'done' },
      { name: '转写', status: 'running' },
      { name: '抽帧和联系表', status: 'pending' },
    ],
    createdAt: '2026-10-29T01:00:00Z',
  }),
  m({ id: 'yt', origin: 'link', sourceUrl: 'https://youtu.be/abc', status: 'needs_upload', message: '要求登录', createdAt: '2026-10-28T01:00:00Z' }),
  m({ id: 'wx', title: '售后服务是第二增长曲线', origin: 'article', platform: 'weixin', sourceUrl: 'https://mp.weixin.qq.com/s/abc', uploader: '制造业观察', createdAt: '2026-10-24T01:00:00Z' }),
];

describe('知识库条目规整', () => {
  it('runner 的原始字段（下划线写法、yt-dlp 字段、路径数组）规整成前端形状', () => {
    const r = normalizeMaterial({
      id: 'KB-0003',
      name: 'video.mp4',
      scope: 'CNT-0002',
      origin: 'link',
      platform: 'douyin',
      source_url: 'https://www.douyin.com/video/1',
      title: '老板必看',
      author: '王老板',
      upload_date: '20261020',
      duration: 58.4,
      stats: { view_count: 12000, like_count: 300, collect_count: 9 },
      texts: ['data/media/_knowledge/KB-0003/captions.srt', 'data/media/_knowledge/KB-0003/evidence.md'],
      sheets: [{ path: 'data/media/_knowledge/KB-0003/sheets/sheet-01.jpg' }],
      video_deleted: true,
      used_by: ['CNT-0001', { id: 'STY-0001' }],
      status: 'needs-upload',
      customer_message: '请上传',
      error_code: 'login_required',
    })!;
    expect(r).toMatchObject({
      sourceUrl: 'https://www.douyin.com/video/1',
      uploader: '王老板',
      publishedAt: '2026-10-20',
      stats: { views: 12000, likes: 300, collects: 9 },
      sheets: ['data/media/_knowledge/KB-0003/sheets/sheet-01.jpg'],
      videoDeleted: true,
      usedBy: ['CNT-0001', 'STY-0001'],
      status: 'needs_upload',
      message: '请上传',
      errorCode: 'login_required',
    });
    expect(r.texts!.map((t) => t.kind)).toEqual(['captions', 'evidence']);
  });

  it('真实环境现在的上传记录（origin 是上传渠道、产物在 outputs 里）也能用', () => {
    const r = normalizeMaterial({
      id: '20261028-114230-001',
      name: 'a.mp4',
      kind: 'video',
      scope: '_inbox',
      path: 'data/media/_inbox/uploads/a.mp4',
      size: 10,
      created: '2026-10-28T11:42:30+08:00',
      status: 'done',
      steps: [{ name: '读取参数', status: 'done', detail: '1280×720' }],
      meta: { duration: 106.88, width: 1280, height: 720 },
      outputs: { thumb: 'x/thumb.jpg', evidence: 'x/evidence/evidence.md', sheet: 'x/evidence/sheets/sheet-01.jpg' },
      origin: 'scan',
    })!;
    expect(r.origin).toBe('upload');
    expect(r.createdAt).toBe('2026-10-28T11:42:30+08:00');
    expect(r.thumbnail).toBe('x/thumb.jpg');
    expect(r.sheets).toEqual(['x/evidence/sheets/sheet-01.jpg']);
    expect(r.duration).toBe(106.88);
    expect(r.texts).toEqual([{ path: 'x/evidence/evidence.md', kind: 'evidence' }]);
    expect(sourceOf(r)).toBe('上传');
  });

  it('详情的全文：texts 带 text 的直接用；有文本文件路径时按文件显示，没有路径才用顶层 text', () => {
    const a = normalizeMaterial({ id: 'a', origin: 'article', texts: [{ path: 'k/article.md', text: '# 标题' }] })!;
    expect(a.texts).toEqual([{ path: 'k/article.md', kind: 'article', text: '# 标题' }]);
    const b = normalizeMaterial({ id: 'b', origin: 'link', texts: ['k/evidence.md', 'k/transcript.srt'], text: '转写\n[00:01] 你好' })!;
    expect(b.texts).toEqual([
      { path: 'k/evidence.md', kind: 'evidence' },
      { path: 'k/transcript.srt', kind: 'transcript' },
    ]);
    const c = normalizeMaterial({ id: 'c', origin: 'link', texts: [], text: '平台字幕\n[00:01] 你好', video: 'data/media/_knowledge/c/video.mp4' })!;
    expect(c.texts).toEqual([{ path: '', kind: 'transcript', text: '平台字幕\n[00:01] 你好' }]);
    expect(c.videoPath).toBe('data/media/_knowledge/c/video.mp4');
  });

  it('补传：只有导不进来的视频链接能挂回原条目；补传的视频在 customerUpload 里', () => {
    expect(canReplace({ origin: 'link', status: 'needs_upload' })).toBe(true);
    expect(canReplace({ origin: 'article', status: 'needs_upload' })).toBe(false);
    expect(canReplace({ origin: 'link', status: 'done' })).toBe(false);
    const r = normalizeMaterial({ id: 'x', origin: 'link', status: 'processing', customerUpload: { name: '下载的.mp4', file: 'data/media/_inbox/uploads/a.mp4', size: 1024, uploadedAt: '2026-10-29T16:00:00+08:00' } })!;
    expect(r.customerUpload).toEqual({ name: '下载的.mp4', file: 'data/media/_inbox/uploads/a.mp4', size: 1024, uploadedAt: '2026-10-29T16:00:00+08:00' });
    expect(normalizeMaterial({ id: 'y', chars: null })!.chars).toBeNull();
  });

  it('runner 的记录：customerMessage、wechat 文章、视频号算“其他”', () => {
    const r = normalizeMaterial({ id: '20261029-152354-003', origin: 'link', platform: 'shipinhao', sourceUrl: 'https://channels.weixin.qq.com/x', status: 'needs_upload', errorCode: 'unsupported', customerMessage: '视频号的视频请保存后上传' })!;
    expect(sourceOf(r)).toBe('其他');
    expect(r.message).toBe('视频号的视频请保存后上传');
    expect(sourceOf(normalizeMaterial({ id: 'w', origin: 'article', platform: 'wechat', sourceUrl: 'https://mp.weixin.qq.com/s/x' })!)).toBe('网页');
  });
});

describe('知识库列表：来源、筛选、搜索、排序', () => {
  it('来源分组和数量', () => {
    expect(items.map(sourceOf)).toEqual(['上传', '抖音', '小红书', 'B 站', 'YouTube', '网页']);
    expect(sourceCounts(items)).toMatchObject({ 全部: 6, 上传: 1, 抖音: 1, 网页: 1 });
  });

  it('要你处理的排前面（需要上传、导入中），其余新的在前', () => {
    expect(filterKnowledge(items, { source: '全部' }).map((x) => x.id)).toEqual(['yt', 'bili', 'xhs', 'wx', 'dy', 'u1']);
  });

  it('按来源筛、按关键词搜（标题、作者、出处都算；几个词都要有）', () => {
    expect(filterKnowledge(items, { source: '网页' }).map((x) => x.id)).toEqual(['wx']);
    expect(filterKnowledge(items, { source: '全部', q: '售后' }).map((x) => x.id)).toEqual(['wx', 'dy']);
    expect(filterKnowledge(items, { source: '全部', q: '王老板 售后' }).map((x) => x.id)).toEqual(['dy']);
    expect(filterKnowledge(items, { source: '全部', q: '公众号' }).map((x) => x.id)).toEqual(['wx']);
    expect(filterKnowledge(items, { source: '抖音', q: '保养' })).toEqual([]);
  });

  it('关键词已经由接口搜过（能搜到全文）时，前端不再按标题二次过滤', () => {
    const fromServer = [items[1]];
    expect(filterKnowledge(fromServer, { source: '全部', q: '停机', serverSearched: true }).map((x) => x.id)).toEqual(['dy']);
  });

  it('状态字：导入中显示正在跑的步骤，需要上传的单独说', () => {
    expect(stateLabel(items[3])).toBe('转写（2/3）');
    expect(stateLabel(items[4])).toBe('需要你上传');
    expect(stateLabel(m({ status: 'queued', steps: [{ name: '读取网页', status: 'pending' }] }))).toBe('排队中');
    expect(stateLabel(items[1])).toBe('');
  });

  it('用在了哪些视频和模板，带上名字；参考资料不含归到视频的口播素材', () => {
    const contents = new Map([['CNT-0006', { id: 'CNT-0006', title: '设备保养的三个误区', stage: '选题', status: '进行中' }]]);
    expect(usedByLabels({ usedBy: ['CNT-0006', 'STY-0001'] }, contents, [{ id: 'STY-0001', name: '老板讲故事', kind: 'custom' }])).toEqual([
      { id: 'CNT-0006', kind: 'video', label: '设备保养的三个误区' },
      { id: 'STY-0001', kind: 'style', label: '老板讲故事' },
    ]);
    expect(isReference(items[2], 'CNT-0006')).toBe(true);
    expect(isReference(m({ origin: 'upload', scope: 'CNT-0006' }), 'CNT-0006')).toBe(false);
    expect(isReference(m({ origin: 'upload', usedBy: ['CNT-0006'] }), 'CNT-0006')).toBe(true);
  });
});

describe('条目详情', () => {
  it('全文的顺序：视频先字幕，文章先正文；同类多份标序号', () => {
    const video = detailTexts({
      origin: 'link',
      texts: [
        { path: 'k/evidence.md', kind: 'evidence' },
        { path: 'k/captions.srt', kind: 'captions' },
      ],
    });
    expect(video.map((t) => t.label)).toEqual(['字幕', '分析笔记']);
    const article = detailTexts({
      origin: 'article',
      texts: [
        { path: 'k/captions.srt', kind: 'captions' },
        { path: 'k/article.md', kind: 'article' },
        { path: 'k/article-2.md', kind: 'article' },
      ],
    });
    expect(article.map((t) => t.label)).toEqual(['正文 1', '正文 2', '字幕']);
  });

  it('runner 全文“[01:02] 一句”一行一句：前面的说明行另放', () => {
    expect(textFormat({ path: '', text: '平台字幕\n[00:01] 你好\n[01:02] 再见' })).toBe('cues');
    expect(parseTimedLines('平台字幕\n简介：讲售后\n[00:01] 你知道客户\n[01:02] 不是因为便宜\n[1:02:05] 结尾')).toEqual({
      intro: ['平台字幕', '简介：讲售后'],
      cues: [
        { start: 1, end: null, text: '你知道客户' },
        { start: 62, end: null, text: '不是因为便宜' },
        { start: 3725, end: null, text: '结尾' },
      ],
    });
  });

  it('字幕按时间显示：SRT 多行合一行，VTT 去掉样式标签', () => {
    expect(textFormat({ path: 'k/captions.srt' })).toBe('cues');
    expect(textFormat({ path: 'k/article.md' })).toBe('markdown');
    expect(textFormat({ path: '', text: 'WEBVTT\n\n00:01.000 --> 00:02.000\n你好' })).toBe('cues');
    expect(parseCues('1\n00:00:01,000 --> 00:00:04,200\n你知道客户\n为什么愿意多花钱\n\n2\n00:01:05,500 --> 00:01:08,000\n不是因为便宜\n')).toEqual([
      { start: 1, end: 4.2, text: '你知道客户为什么愿意多花钱' },
      { start: 65.5, end: 68, text: '不是因为便宜' },
    ]);
    expect(parseCues('WEBVTT\n\n00:02.000 --> 00:03.000\n<c.yellow>Hello</c>\nworld\n')).toEqual([{ start: 2, end: 3, text: 'Hello world' }]);
    expect(cueTime(65.5)).toBe('01:05');
    expect(cueTime(3725)).toBe('1:02:05');
  });

  it('互动数用“万”，事实表按条目类型取时长或字数', () => {
    expect(statItems({ views: 1283000, likes: 45210, comments: 1236 })).toEqual([
      { label: '播放', value: '128 万' },
      { label: '点赞', value: '4.5 万' },
      { label: '评论', value: '1236' },
    ]);
    const article = m({ origin: 'article', platform: 'weixin', sourceUrl: 'https://mp.weixin.qq.com/s/x', uploader: '制造业观察', publishedAt: '2025-10-18', chars: 12400, kind: 'doc' });
    expect(detailFacts(article)).toEqual([
      ['来源', '公众号'],
      ['作者', '制造业观察'],
      ['发布', '2025 年 10 月 18 日'],
      ['字数', '1.2 万字'],
    ]);
    expect(lengthLabel(m({ origin: 'link', duration: 92 }))).toBe('1 分 32 秒');
    // 文章、文档显示 runner 给的字数
    expect(lengthLabel(m({ origin: 'upload', kind: 'doc', chars: 4860 }))).toBe('4860 字');
    expect(lengthLabel(m({ origin: 'article', chars: 32000, duration: 10 }))).toBe('3.2 万字');
    expect(normalizeMaterial({ id: 'd', name: 'a.pdf', kind: 'doc', chars: 4860 })!.chars).toBe(4860);
  });
});

describe('对话框里粘贴链接', () => {
  it('平台视频：加入知识库或拆成模板；网页文章：只加入知识库；视频号：只能上传', () => {
    const v = detectLink('7.89 复制打开抖音，看看【某老板的作品】 https://v.douyin.com/iRNBho6u/ 12/31')!;
    expect(v).toEqual({ kind: 'video', platform: '抖音', url: 'https://v.douyin.com/iRNBho6u/' });
    expect(linkHint(v).actions).toEqual(['add', 'teardown']);
    const a = detectLink('这篇不错 https://mp.weixin.qq.com/s/Qx3Lk9m2Rt8v，你看看')!;
    expect(a).toEqual({ kind: 'article', site: '公众号', url: 'https://mp.weixin.qq.com/s/Qx3Lk9m2Rt8v' });
    expect(linkHint(a)).toEqual({ text: '这是一篇公众号文章。', actions: ['add'] });
    expect(linkHint(detectLink('https://www.36kr.com/p/123.')!).text).toBe('这是一个网页（36kr.com）。');
    expect(linkHint(detectLink('https://channels.weixin.qq.com/x')!).actions).toEqual(['upload']);
  });

  it('本机地址、本站地址不提示', () => {
    expect(detectLink('http://127.0.0.1:8080/c/abc')).toBeNull();
    expect(detectLink('http://localhost:5173/chat/x')).toBeNull();
    expect(detectLink('https://vc.example.com/chat/x', 'vc.example.com')).toBeNull();
    expect(detectLink('没有链接')).toBeNull();
  });

  it('加进知识库后：只贴了链接就清空输入框，另外写了话就留着', () => {
    const share = '复制打开抖音 https://v.douyin.com/x/';
    expect(draftAfterImport(share, share)).toBe('');
    expect(draftAfterImport(`${share}\n`, share)).toBe('');
    expect(draftAfterImport(`参考这条写稿：${share}`, share)).toBe(`参考这条写稿：${share}`);
    expect(importResultText({ status: 'queued', existing: false })).toBe('已加入知识库，后台正在导入');
    expect(importResultText({ status: 'done', existing: false })).toBe('知识库里已经有这条');
  });
});

describe('知识库接口', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('贴链接：POST /api/knowledge 带 {url, scope}；返回整条记录，新建 201、已有 200', async () => {
    const rec = { id: '20261029-152354-003', name: 'https://v.douyin.com/x/', origin: 'link', platform: 'douyin', status: 'queued', steps: [] };
    const fetch = vi.fn(async () => new Response(JSON.stringify(rec), { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    expect(await api.addKnowledge('https://v.douyin.com/x/', 'CNT-0002')).toMatchObject({ id: '20261029-152354-003', status: 'queued', existing: false, item: { origin: 'link' } });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/knowledge');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ url: 'https://v.douyin.com/x/', scope: 'CNT-0002' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...rec, status: 'done' }), { status: 200 })));
    expect(await api.addKnowledge('https://v.douyin.com/x/')).toMatchObject({ existing: true, status: 'done' });
  });

  it('导入失败说给客户的话（customerMessage），不说内部错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no link', errorCode: 'unsupported', customerMessage: '没找到链接，请贴分享链接' }), { status: 400 })));
    await expect(api.addKnowledge('随便一句话')).rejects.toThrow('没找到链接，请贴分享链接');
  });

  it('列表带筛选参数；接口还没有（404）时退回 /api/materials', async () => {
    const fetch = vi.fn(async (u: string) =>
      u.startsWith('/api/knowledge') ? new Response(JSON.stringify({ error: '没有这个接口' }), { status: 404 }) : new Response(JSON.stringify([{ id: 'm1', name: 'a.pdf' }]), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetch);
    const r = await api.knowledge({ origin: 'link', q: '售后 停机' });
    expect(fetch.mock.calls[0][0]).toBe('/api/knowledge?origin=link&q=%E5%94%AE%E5%90%8E+%E5%81%9C%E6%9C%BA');
    expect(r.fallback).toBe(true);
    expect(r.items.map((x) => x.id)).toEqual(['m1']);
  });
});

describe('路由：知识库条目详情', () => {
  it('?panel=kb&id= 打开详情，往返一致；没带编号回到知识库列表', () => {
    expect(parseRoute(loc('/chat/s1?panel=kb&id=KB-0003')).panel).toEqual({ id: 'kb', item: 'KB-0003' });
    expect(hrefFor({ kind: 'chat', sessionId: 's1' }, { id: 'kb', item: 'KB-0003' })).toBe('/chat/s1?panel=kb&id=KB-0003');
    expect(parseRoute(loc('/?panel=kb')).panel).toEqual({ id: 'knowledge' });
  });
});
