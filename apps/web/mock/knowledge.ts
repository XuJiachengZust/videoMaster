// mock 的知识库（docs/mvp.md“知识库”）：条目就是 materials 里的记录。贴链接导入走一条假的后台流水线（按 MOCK_SPEED 推进），
// 处理完只留文字和图：meta.json、封面、联系表、字幕或转写、正文。
//
// 小机关：链接里带 fail 或 login 的导不进来（需要客户上传）；带 limit 的返回 429（当天名额用完）。
import fs from 'node:fs';
import path from 'node:path';
import type { Material, MaterialStep } from '../src/api/types.ts';
import type { Workspace } from './workspace.ts';

type Platform = 'douyin' | 'xiaohongshu' | 'bilibili' | 'youtube';
const PLATFORM_NAME: Record<Platform, string> = { douyin: '抖音', xiaohongshu: '小红书', bilibili: 'B 站', youtube: 'YouTube' };

export interface KbDeps {
  ws: Workspace;
  materials: Material[];
  nextId(): string;
  speed: number;
  /** 内置风格预览图（竖屏 1080×1920）的绝对路径，拿来当封面和联系表的画面 */
  previews: string[];
  hasContent(id: string): boolean;
}

/** 链接认平台（和 vc fetch 的域名表一致）；不是平台视频就当网页文章。 */
function classify(url: string): { kind: 'link'; platform: Platform } | { kind: 'article'; platform: string } | { kind: 'unsupported'; platform: string } | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  const is = (...hs: string[]) => hs.some((h) => host === h || host.endsWith(`.${h}`));
  if (is('douyin.com', 'iesdouyin.com')) return { kind: 'link', platform: 'douyin' };
  if (is('xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com')) return { kind: 'link', platform: 'xiaohongshu' };
  if (is('bilibili.com', 'b23.tv')) return { kind: 'link', platform: 'bilibili' };
  if (is('youtube.com', 'youtu.be')) return { kind: 'link', platform: 'youtube' };
  if (is('channels.weixin.qq.com')) return { kind: 'unsupported', platform: 'shipinhao' };
  return { kind: 'article', platform: host === 'mp.weixin.qq.com' ? 'wechat' : 'web' };
}

/** 去重用的规范化地址：去掉查询串（YouTube 的 v、B 站的 p 留着）和结尾斜杠。 */
function canonical(url: string): string {
  try {
    const u = new URL(url);
    const keep = new URLSearchParams();
    for (const k of ['v', 'p', 'modal_id']) if (u.searchParams.get(k)) keep.set(k, u.searchParams.get(k)!);
    const qs = keep.toString();
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${qs ? `?${qs}` : ''}`.toLowerCase();
  } catch {
    return url;
  }
}

const CAPTIONS = [
  '你知道客户为什么愿意多花两成的钱买我们的设备吗',
  '不是因为便宜',
  '是因为坏了以后',
  '我们的人四个小时一定到现场',
  '很多老板只算采购价',
  '不算停机一天损失多少',
  '一条产线停一天',
  '少说也是几万块',
  '所以我跟销售讲',
  '别跟客户比价格',
  '跟他算停机的账',
  '这笔账算明白了',
  '客户自己会回来找你',
];

function srt(lines: string[], step = 4.2): string {
  const tc = (s: number) => {
    const ms = Math.round(s * 1000);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const sec = Math.floor((ms % 60000) / 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
  };
  return lines.map((l, i) => `${i + 1}\n${tc(i * step + 0.4)} --> ${tc(i * step + step)}\n${l}\n`).join('\n');
}

const ARTICLE = `# 售后服务正在成为制造业的第二增长曲线

过去十年，设备厂商拼的是价格和交期。现在越来越多的客户在招标时加了一项：**售后响应时间**。

## 客户在算一笔新账

一条产线停一天，损失少则几万、多则几十万。采购经理以前只看设备单价，现在要给老板交一份“全生命周期成本”：

- 设备单价
- 每年的维保费用
- 平均故障响应时间
- 备件的供货周期

## 售后从成本中心变成利润中心

我们走访的 12 家设备企业里，有 7 家的售后收入占比超过了 20%。其中一家做包装设备的企业，售后毛利率比整机高出 15 个百分点。

> “客户不怕设备坏，怕的是坏了没人管。”——一位做了二十年设备销售的老总

## 中小厂商怎么做

1. 先把响应时间写进合同，哪怕只承诺 24 小时到场；
2. 建一个常用备件的库存清单，按客户所在城市分仓；
3. 把每次上门维修拍下来，做成客户能看懂的维修报告。
`;

const EVIDENCE = `# 对标拆解笔记

- 开头 3 秒：一句反问“客户为什么愿意多花两成的钱”，直接抛结论前的悬念。
- 结构：反问 → 否定常见答案 → 给出真实原因（四小时到场）→ 算账 → 金句收尾。
- 包装：大字幕居中，关键词“四个小时”放大变色；无背景音乐，环境音保留。
- 时长 58 秒，13 句口播，平均 4.5 秒一句。
`;

export class KnowledgeMock {
  d: KbDeps;
  /** 当天导入次数（只算联网的） */
  used = 0;

  constructor(d: KbDeps) {
    this.d = d;
  }

  private dir(id: string) {
    return `data/media/_knowledge/${id}`;
  }

  private ff(args: string[]) {
    return this.d.ws.ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  }

  /** 竖屏封面：直接用一张预览图缩小。 */
  private coverTall(id: string, i: number): string | null {
    const src = this.d.previews[i % this.d.previews.length];
    const rel = `${this.dir(id)}/cover.jpg`;
    fs.mkdirSync(path.dirname(this.d.ws.abs(rel)), { recursive: true });
    return src && this.ff(['-i', src, '-vf', 'scale=360:-2', '-q:v', '4', this.d.ws.abs(rel)]) ? rel : null;
  }

  /** 横屏封面（B 站、YouTube、文章首图）：从预览图中间裁一块。 */
  private coverWide(id: string, i: number): string | null {
    const src = this.d.previews[i % this.d.previews.length];
    const rel = `${this.dir(id)}/cover.jpg`;
    fs.mkdirSync(path.dirname(this.d.ws.abs(rel)), { recursive: true });
    return src && this.ff(['-i', src, '-vf', 'crop=1080:608:0:640,scale=640:-2', '-q:v', '4', this.d.ws.abs(rel)]) ? rel : null;
  }

  /** 联系表：四张预览图横排拼起来。 */
  private sheet(id: string, shift = 0): string | null {
    const ps = this.d.previews;
    if (ps.length < 4) return null;
    const rel = `${this.dir(id)}/sheets/sheet-01.jpg`;
    fs.mkdirSync(path.dirname(this.d.ws.abs(rel)), { recursive: true });
    const inputs = [0, 1, 2, 3].flatMap((k) => ['-i', ps[(k + shift) % ps.length]]);
    const scale = [0, 1, 2, 3].map((k) => `[${k}]scale=240:-2[s${k}]`).join(';');
    return this.ff([...inputs, '-filter_complex', `${scale};[s0][s1][s2][s3]hstack=inputs=4`, '-q:v', '4', this.d.ws.abs(rel)]) ? rel : null;
  }

  private write(rel: string, text: string): string {
    this.d.ws.write(rel, text);
    return rel;
  }

  private record(fields: Partial<Material> & Pick<Material, 'name' | 'status' | 'steps'>): Material {
    const id = this.d.nextId();
    const m: Material = { id, scope: '_inbox', kind: 'video', path: `${this.dir(id)}/`, size: 0, ...fields };
    this.d.materials.push(m);
    return m;
  }

  /** 预置几条：处理完的抖音和小红书、在转写的 B 站、要客户上传的 YouTube、一篇公众号、排队中的网页。 */
  seed(now: number) {
    const iso = (ms: number) => new Date(ms).toISOString();
    const H = 3600e3;
    const D = 24 * H;
    const done = (names: string[]): MaterialStep[] => names.map((name) => ({ name, status: 'done' }));

    const dy = this.record({ name: '售后做好了，客户自己会回来', status: 'done', steps: [] });
    Object.assign(dy, this.videoDone(dy.id, 0), {
      origin: 'link',
      platform: 'douyin',
      sourceUrl: 'https://www.douyin.com/video/7429384756123456789',
      title: '老板必看：售后做好了，客户自己会回来',
      uploader: '王老板讲生意',
      publishedAt: '2026-10-20',
      duration: 58,
      stats: { views: 1283000, likes: 45210, comments: 1236, collects: 8932, shares: 3104 },
      usedBy: ['STY-0001'],
      createdAt: iso(now - 6 * D),
      steps: [...done(['读取作品信息', '下载视频', '平台字幕']), { name: '抽帧和联系表', status: 'done', detail: '13 张' }, { name: '删除原视频', status: 'done' }],
    });

    const xhs = this.record({ name: '设备保养别再踩坑', status: 'done', steps: [] });
    Object.assign(xhs, this.videoDone(xhs.id, 2, 'transcript'), {
      origin: 'link',
      platform: 'xiaohongshu',
      sourceUrl: 'https://www.xiaohongshu.com/explore/6712ab34000000001e03c5d7',
      title: '设备保养别再踩坑：三个误区，第二个最费钱',
      uploader: '设备老周',
      publishedAt: '2026-10-11',
      duration: 92,
      stats: { likes: 3201, comments: 288, collects: 5120 },
      scope: 'CNT-0006',
      usedBy: ['CNT-0006'],
      createdAt: iso(now - 2 * D),
      steps: [...done(['读取笔记', '下载视频']), { name: '转写', status: 'done', detail: '平台没有字幕，转写 486 字' }, ...done(['抽帧和联系表', '删除原视频'])],
    });

    const wx = this.record({ name: '售后服务正在成为制造业的第二增长曲线', status: 'done', steps: done(['读取网页', '提取正文']), kind: 'doc' });
    Object.assign(wx, {
      origin: 'article',
      platform: 'wechat',
      sourceUrl: 'https://mp.weixin.qq.com/s/Qx3Lk9m2Rt8vYz1aB4cD5e',
      title: '售后服务正在成为制造业的第二增长曲线',
      uploader: '制造业观察',
      publishedAt: '2026-10-18',
      chars: ARTICLE.replace(/[\s#>*\-0-9.]/g, '').length,
      cover: this.coverWide(wx.id, 1),
      texts: [this.write(`${this.dir(wx.id)}/article.md`, ARTICLE)],
      scope: 'CNT-0001',
      usedBy: ['CNT-0001'],
      createdAt: iso(now - 5 * D),
    });

    const bili = this.record({
      name: 'https://www.bilibili.com/video/BV1Kx4y1z7Qa',
      status: 'processing',
      steps: [
        { name: '读取作品信息', status: 'done' },
        { name: '下载视频', status: 'done', detail: '音视频合并' },
        { name: '转写', status: 'running', detail: '19 分钟的视频，要几分钟' },
        { name: '抽帧和联系表', status: 'pending' },
        { name: '删除原视频', status: 'pending' },
      ],
    });
    Object.assign(bili, {
      origin: 'link',
      platform: 'bilibili',
      sourceUrl: 'https://www.bilibili.com/video/BV1Kx4y1z7Qa',
      title: '工业品牌怎么做短视频｜一场讲座的完整录像',
      uploader: '制造业观察',
      duration: 1140,
      cover: this.coverWide(bili.id, 3),
      createdAt: iso(now - 4 * 60e3),
    });
    setTimeout(() => this.finishVideo(bili, 3, 'transcript'), 90000 * this.d.speed);

    const yt = this.record({
      name: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      status: 'needs_upload',
      steps: [{ name: '读取作品信息', status: 'error', detail: '要求登录' }],
    });
    Object.assign(yt, {
      origin: 'link',
      platform: 'youtube',
      sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      errorCode: 'login_required',
      customerMessage: 'YouTube 要求登录确认不是机器人，这条导不进来。请把视频下载到电脑后上传，或者录屏上传。',
      createdAt: iso(now - 1 * H),
    });

    const web = this.record({
      name: 'https://www.36kr.com/p/2876543210',
      status: 'queued',
      kind: 'doc',
      steps: [
        { name: '读取网页', status: 'pending' },
        { name: '提取正文', status: 'pending' },
      ],
    });
    Object.assign(web, { origin: 'article', platform: 'web', sourceUrl: 'https://www.36kr.com/p/2876543210', createdAt: iso(now - 30e3) });
    setTimeout(() => void this.runArticle(web, 4), 20000 * this.d.speed);
  }

  /** 视频处理完的样子：封面、联系表、字幕或转写、拆解笔记，原视频已删。 */
  // texts、sheets 按 runner 的原始形状给路径数组（前端 normalizeMaterial 规整），所以不用 Material 的类型
  private videoDone(id: string, i: number, textKind: 'captions' | 'transcript' = 'captions'): Record<string, unknown> {
    const base = this.dir(id);
    const cover = i % 2 ? this.coverWide(id, i) : this.coverTall(id, i);
    const sheet = this.sheet(id, i);
    const textPath = this.write(`${base}/${textKind === 'captions' ? 'captions.srt' : 'transcript.srt'}`, srt(textKind === 'captions' ? CAPTIONS : [...CAPTIONS].reverse().slice(0, 9)));
    const evidence = this.write(`${base}/evidence.md`, EVIDENCE);
    this.write(`${base}/meta.json`, JSON.stringify({ id, status: 'done', files: ['cover.jpg', 'captions.srt'] }, null, 2));
    return { cover, thumbnail: cover || undefined, sheets: sheet ? [sheet] : [], texts: [textPath, evidence], videoDeleted: true, status: 'done', chars: CAPTIONS.join('').length };
  }

  private finishVideo(m: Material, i: number, textKind: 'captions' | 'transcript' = 'captions') {
    const steps = m.steps.map((s) => ({ ...s, status: 'done', detail: s.status === 'running' ? (textKind === 'captions' ? '平台字幕' : '转写完成') : s.detail }));
    Object.assign(m, this.videoDone(m.id, i, textKind), { steps });
  }

  /** 补传（PUT /api/uploads?replaces=）：文件挂到这条上，回到处理中；客户自己传的文件不删。 */
  attachUpload(m: Material, rel: string, name: string, size: number) {
    const tick = (ms: number) => new Promise((r) => setTimeout(r, ms * this.d.speed));
    Object.assign(m, {
      customerUpload: { name, file: rel, size, uploadedAt: new Date().toISOString() },
      status: 'processing',
      errorCode: null,
      customerMessage: null,
      videoDeleted: false,
      steps: [
        { name: '读取信息', status: 'running' },
        { name: '转写', status: 'pending' },
        { name: '抽帧和联系表', status: 'pending' },
      ],
    });
    void (async () => {
      await tick(1500);
      m.steps[0].status = 'done';
      m.steps[1].status = 'running';
      await tick(2500);
      m.steps[1] = { name: '转写', status: 'done', detail: '转写完成' };
      m.steps[2].status = 'running';
      await tick(1500);
      const done = this.videoDone(m.id, 1, 'transcript');
      Object.assign(m, done, { videoDeleted: false, steps: m.steps.map((s) => ({ ...s, status: 'done' })), title: m.title || name.replace(/\.[^.]+$/, '') });
    })();
  }

  private async runArticle(m: Material, i: number) {
    const tick = (ms: number) => new Promise((r) => setTimeout(r, ms * this.d.speed));
    m.status = 'processing';
    m.steps[0].status = 'running';
    await tick(1500);
    m.steps[0].status = 'done';
    m.steps[1].status = 'running';
    await tick(1500);
    const host = (() => {
      try {
        return new URL(m.sourceUrl || '').hostname.replace(/^www\./, '');
      } catch {
        return '网页';
      }
    })();
    const body = `# 制造业老板做短视频的三个误区\n\n来源：${host}\n\n很多老板一上来就想拍“企业宣传片”。可短视频平台上，没人愿意看广告。\n\n## 误区一：只讲产品参数\n\n参数是给采购看的，短视频要讲的是**客户的麻烦**。\n\n## 误区二：请专业团队拍得很精致\n\n精致的片子反而像广告。老板自己对着手机讲，可信度更高。\n\n## 误区三：发了三条没流量就停\n\n第一个月的目标不是流量，是找到自己讲得顺的那种话题。\n`;
    const textPath = this.write(`${this.dir(m.id)}/article.md`, body);
    Object.assign(m, {
      status: 'done',
      steps: m.steps.map((s) => ({ ...s, status: 'done' })),
      title: '制造业老板做短视频的三个误区',
      uploader: host === '36kr.com' ? '36氪' : null,
      publishedAt: new Date().toISOString().slice(0, 10),
      chars: body.replace(/[\s#*]/g, '').length,
      texts: [textPath],
      cover: this.coverWide(m.id, i),
    });
  }

  private async runVideo(m: Material, platform: Platform, fail: boolean) {
    const tick = (ms: number) => new Promise((r) => setTimeout(r, ms * this.d.speed));
    const step = async (i: number, ms: number, detail?: string) => {
      m.status = 'processing';
      m.steps[i].status = 'running';
      await tick(ms);
      m.steps[i].status = 'done';
      if (detail) m.steps[i].detail = detail;
    };
    await tick(800);
    if (fail) {
      m.steps[0].status = 'error';
      m.steps[0].detail = '要求登录';
      Object.assign(m, {
        status: 'needs_upload',
        errorCode: 'login_required',
        customerMessage: `${PLATFORM_NAME[platform]}要求登录才能看这条，导不进来。请在手机上保存视频（或录屏）后上传。`,
      });
      return;
    }
    const n = this.d.materials.filter((x) => x.origin === 'link').length;
    await step(0, 1500);
    Object.assign(m, {
      title: `${PLATFORM_NAME[platform]}上的一条对标视频（mock）`,
      uploader: '同行老板',
      duration: 45 + (n % 5) * 17,
      publishedAt: new Date(Date.now() - 3 * 24 * 3600e3).toISOString().slice(0, 10),
      stats: { views: 23000 * (n + 1), likes: 1800 * (n + 1), comments: 96 * (n + 1) },
      cover: platform === 'bilibili' || platform === 'youtube' ? this.coverWide(m.id, n) : this.coverTall(m.id, n),
    });
    m.thumbnail = m.cover || undefined;
    await step(1, 1500);
    await step(2, 2500, platform === 'xiaohongshu' ? '平台没有字幕，转写完成' : '平台字幕');
    await step(3, 1500);
    await step(4, 500);
    Object.assign(m, this.videoDone(m.id, n, platform === 'xiaohongshu' ? 'transcript' : 'captions'), { steps: m.steps });
  }

  /** POST /api/knowledge {url, scope?} */
  add(body: Record<string, unknown>): { status: number; body: unknown } {
    const text = typeof body.url === 'string' ? body.url.trim() : '';
    const found = /https?:\/\/[^\s，。、；！？“”"'<>）)]+/i.exec(text);
    if (!found) return { status: 400, body: { error: '没有链接', errorCode: 'unsupported', customerMessage: '没认出链接，贴平台视频的分享链接或网页地址' } };
    const url = found[0];
    const cls = classify(url);
    if (!cls) return { status: 400, body: { error: '没有链接', errorCode: 'unsupported', customerMessage: '没认出链接，贴平台视频的分享链接或网页地址' } };
    const scope = typeof body.scope === 'string' && body.scope ? body.scope : '_inbox';
    if (scope !== '_inbox' && !this.d.hasContent(scope)) return { status: 400, body: { error: `没有 ${scope} 这条视频` } };
    const key = canonical(url);
    const dup = this.d.materials.find((m) => m.sourceUrl && canonical(m.sourceUrl) === key && m.status !== 'needs_upload');
    // 和 runner 一样返回整条记录：去重 200，新建 201
    if (dup) return { status: 200, body: dup };
    if (/limit/i.test(url)) return { status: 429, body: { error: 'rate_limited', customerMessage: '今天的导入次数用完了（每天 20 次），明天再试，或者直接上传文件' } };
    this.used += 1;
    const createdAt = new Date().toISOString();
    if (cls.kind === 'unsupported') {
      const m = this.record({ name: url, status: 'needs_upload', steps: [], kind: 'video' });
      Object.assign(m, { origin: 'link', platform: cls.platform, sourceUrl: url, scope, createdAt, errorCode: 'unsupported', customerMessage: '视频号的视频不能直接导入，请在手机上保存后上传。' });
      return { status: 201, body: m };
    }
    if (cls.kind === 'article') {
      const m = this.record({
        name: url,
        status: 'queued',
        kind: 'doc',
        steps: [
          { name: '读取网页', status: 'pending' },
          { name: '提取正文', status: 'pending' },
        ],
      });
      Object.assign(m, { origin: 'article', platform: cls.platform, sourceUrl: url, scope, createdAt });
      void this.runArticle(m, this.d.materials.length);
      return { status: 201, body: m };
    }
    const m = this.record({
      name: url,
      status: 'queued',
      steps: ['读取作品信息', '下载视频', cls.platform === 'xiaohongshu' ? '转写' : '平台字幕', '抽帧和联系表', '删除原视频'].map((name) => ({ name, status: 'pending' })),
    });
    Object.assign(m, { origin: 'link', platform: cls.platform, sourceUrl: url, scope, createdAt });
    void this.runVideo(m, cls.platform, /fail|login/i.test(url));
    return { status: 201, body: m };
  }

  private textOf(rel: string): string {
    try {
      return fs.readFileSync(this.d.ws.abs(rel), 'utf8');
    } catch {
      return '';
    }
  }

  /** GET /api/knowledge?origin=&scope=&q=（q 也搜字幕、转写和正文） */
  list(q: URLSearchParams): Material[] {
    const origin = q.get('origin');
    const scope = q.get('scope');
    const words = (q.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean);
    return this.d.materials.filter((m) => {
      if (origin && (m.origin || 'upload') !== origin) return false;
      if (scope && m.scope !== scope) return false;
      if (!words.length) return true;
      const hay = [m.title, m.name, m.uploader, m.sourceUrl, ...((m.texts || []) as unknown[]).map((t) => (typeof t === 'string' ? this.textOf(t) : ''))].join('\n').toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  /** GET /api/knowledge/<编号>：带全文 */
  detail(id: string): unknown {
    const m = this.d.materials.find((x) => x.id === id);
    if (!m) return null;
    // 和 runner 一样：记录 + video（原视频路径，删了是 null）+ text（全文）
    const paths = ((m.texts || []) as unknown[]).filter((t): t is string => typeof t === 'string');
    const text = paths.map((p) => this.textOf(p)).join('\n\n');
    return { ...m, video: null, text };
  }
}
