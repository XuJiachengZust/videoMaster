// 知识库的后台导入流水线：平台视频（假 provider + 假 teardown.py，不连外网、不转写）、网页文章（夹具页面）、
// 去重、名额、--refetch 的保留和删除、失败信息（status／errorCode／customerMessage）、vc knowledge 命令、runner 接口和搜索。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { before, describe, test } from 'node:test';
import { customerMessage } from '../src/fetch/messages.ts';
import type { Provider } from '../src/fetch/provider.ts';
import { emptyInfo, FetchFail } from '../src/fetch/types.ts';
import { keepHours, type KnowledgeDeps } from '../src/knowledge/common.ts';
import { NO_TEXT } from '../src/knowledge/extract.ts';
import { WAIT_SECONDS } from '../src/vc/main.ts';
import { readJsonl } from '../src/util.ts';
import { defaultToolCommands } from '../src/toolcmd.ts';
import { FAKE_TEARDOWN, FakeSdk, FIXTURES, makeWorkspace, post, startRunner, testConfig, vc, vcAsync, vcOk, waitFor, type Started } from './helpers.ts';
import { fakeHttp, FFMPEG, jpeg, makeMedia } from './fetch-helpers.ts';

const doc = (name: string) => readFileSync(join(FIXTURES, 'docs', name));
const SRT = '1\n00:00:00,000 --> 00:00:01,500\n第一句字幕\n\n2\n00:01:02,000 --> 00:01:04,000\n第二句字幕\n';
const WX = 'https://mp.weixin.qq.com/s/gwjwcDAZ6ETECfm8_BVA1A';
const WX_COVER = 'https://mmbiz.qpic.cn/mmbiz_jpg/QaRWjMxooXt9K98FAesSANRLiaNwDND6RKywrduSDVGHVLKe1rhhPcnzjj5cOZMlV0Mm7g3siafbmObcBcQr1QUjBbMeHe108NxbQ4sTsSkoA/0?wx_fmt=jpeg';
const article = (name: string) => () => new Response(readFileSync(join(FIXTURES, 'articles', name)), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

/** 假的平台视频 provider：认 video.test/v/<编号>，带字幕的编号以 cap 开头；fail 里登记的编号抛出对应的 FetchFail。 */
function fakeVideo(mp4: Buffer) {
  const calls: string[] = [];
  const fail = new Map<string, FetchFail>();
  const provider: Provider = {
    platform: 'bilibili',
    extractor: 'fake',
    method: 'fake',
    app: { name: 'B 站' },
    match(u) {
      if (u.hostname !== 'video.test' && !u.hostname.endsWith('.video.test')) return null;
      const id = u.pathname.split('/').filter(Boolean)[1];
      return id ? { platform: 'bilibili', url: `https://video.test/v/${id}`, id } : null;
    },
    async extract(ref) {
      calls.push(ref.id!);
      const f = fail.get(ref.id!);
      if (f) throw f;
      const captions = ref.id!.startsWith('cap');
      return {
        info: {
          ...emptyInfo(ref.id!, ref.url),
          title: `对标视频 ${ref.id}`,
          description: '三个获客办法 #门店',
          uploader: '某 UP 主',
          timestamp: 1779153529,
          view_count: 100,
          like_count: 10,
          comment_count: 2,
          repost_count: 1,
          collect_count: 3,
          tags: ['获客'],
        },
        media: {
          kind: 'external',
          bytes: mp4.length,
          download: async (dir: string) => {
            writeFileSync(join(dir, 'video.mp4'), mp4);
            writeFileSync(join(dir, 'cover.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
            if (captions) writeFileSync(join(dir, 'captions.srt'), SRT);
            return { video: 'video.mp4', cover: 'cover.jpg', ...(captions ? { captions: 'captions.srt' } : {}) };
          },
        },
        subtitles: [],
        allowDownload: true,
      };
    },
    tests: [],
  };
  return { provider, calls, fail };
}

/** 目录里的全部文件（相对路径，排好序）。 */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split('\\').join('/'));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

describe('知识库', { skip: !FFMPEG ? '本机没有 ffmpeg（假视频要用它现生成）' : false }, () => {
  let mp4: Buffer;
  before(() => {
    mp4 = makeMedia().mp4;
  });

  let env: ReturnType<typeof makeWorkspace>;
  let r: Started;
  let video: ReturnType<typeof fakeVideo>;
  let deps: KnowledgeDeps;
  let pageCalls: { url: string }[];
  let log: string;

  async function boot(extraEnv: Record<string, string> = {}) {
    env = makeWorkspace();
    log = join(env.ws, 'teardown-calls.jsonl');
    video = fakeVideo(mp4);
    const fake = fakeHttp({ [WX]: article('wechat.html'), [WX_COVER]: jpeg, 'https://news.example.com/wall': article('login-wall.html') });
    pageCalls = fake.calls;
    deps = { providers: [video.provider], http: fake.http };
    const config = testConfig(env.ws, env.claudeDir, {
      env: { ...process.env, VC_FAKE_TEARDOWN_LOG: log, VC_FAKE_TEARDOWN_SLEEP: '0', ...extraEnv },
      tools: { ...defaultToolCommands(), teardown: FAKE_TEARDOWN },
    });
    r = await startRunner(config, { query: new FakeSdk().query, scanMs: 30, knowledge: deps });
    vcOk(env.ws, 'content', 'add', '--title', '三分钟讲清获客');
  }
  async function shutdown() {
    await r.runner.materials.idle();
    await r.close();
    env.cleanup();
  }
  const add = (...args: string[]) => vcAsync(env.ws, ['knowledge', 'add', ...args], { knowledge: deps });
  const calls = () => readJsonl<any>(log);
  const dirOf = (item: any) => join(env.ws, item.path);
  const fetchRows = () => r.runner.db.all<any>('SELECT kind, platform, item_id, status, error_code, counted FROM fetch ORDER BY id').map((x) => ({ ...x }));

  test('平台视频：有平台字幕就不转写；处理完删原视频和单张抽帧，留 meta.json、封面、字幕、联系表、evidence.md', async () => {
    await boot();
    try {
      const out = await add('看看这个 https://video.test/v/cap1?share=wx 不错', '--scope', 'CNT-0001', '--wait');
      assert.equal(out.code, 0, out.stderr);
      const item = out.json;
      assert.equal(item.status, 'done');
      assert.equal(item.path, `data/media/_knowledge/${item.id}`);
      assert.deepEqual(files(dirOf(item)), ['captions.srt', 'cover.jpg', 'evidence/evidence.json', 'evidence/evidence.md', 'evidence/sheets/sheet-01.jpg', 'meta.json']);
      const [call] = calls();
      assert.deepEqual(call.argv, [join(dirOf(item), 'video.mp4'), '--out', join(dirOf(item), 'evidence'), '--force', '--no-transcribe']);
      const rel = (f: string) => `${item.path}/${f}`;
      assert.deepEqual(
        {
          origin: item.origin,
          via: item.via,
          kind: item.kind,
          scope: item.scope,
          platform: item.platform,
          sourceUrl: item.sourceUrl,
          title: item.title,
          uploader: item.uploader,
          publishedAt: item.publishedAt,
          stats: item.stats,
          cover: item.cover,
          thumbnail: item.thumbnail,
          texts: item.texts,
          sheets: item.sheets,
          videoDeleted: item.videoDeleted,
          video: item.video,
          usedBy: item.usedBy,
          errorCode: item.errorCode,
          customerMessage: item.customerMessage,
          keepUntil: item.keepUntil,
        },
        {
          origin: 'link',
          via: 'link',
          kind: 'video',
          scope: 'CNT-0001',
          platform: 'bilibili',
          sourceUrl: 'https://video.test/v/cap1?share=wx',
          title: '对标视频 cap1',
          uploader: '某 UP 主',
          publishedAt: '2026-05-19T09:18:49+08:00',
          stats: { views: 100, likes: 10, comments: 2, shares: 1, collects: 3 },
          cover: rel('cover.jpg'),
          thumbnail: rel('cover.jpg'),
          texts: [rel('captions.srt')],
          sheets: [rel('evidence/sheets/sheet-01.jpg')],
          videoDeleted: true,
          video: null,
          usedBy: [],
          errorCode: null,
          customerMessage: null,
          keepUntil: null,
        },
      );
      assert.ok(item.duration > 1 && item.duration < 1.5, '时长取 ffprobe 读到的');
      assert.equal(item.chars, 10, '字数：两句平台字幕各 5 个字');
      assert.deepEqual(item.steps.map((s: any) => [s.name, s.status]), [
        ['导入', 'done'],
        ['字幕', 'done'],
        ['切镜与转写', 'done'],
        ['清理', 'done'],
      ]);
      assert.equal(item.outputs.meta, rel('meta.json'));
      assert.equal(item.outputs.evidence, rel('evidence/evidence.md'));
      assert.ok(!('transcript' in item.outputs));
      // 全文：简介 + 平台字幕按时间
      const text = vc(env.ws, ['knowledge', 'text', item.id]);
      assert.equal(text.code, 0);
      assert.match(text.stdout, /## 简介\n\n三个获客办法 #门店\n\n## 平台字幕（[^)]+captions\.srt）\n\n\[00:00\] 第一句字幕\n\[01:02\] 第二句字幕/);
      assert.deepEqual(fetchRows(), [{ kind: 'video', platform: 'bilibili', item_id: 'cap1', status: 'ok', error_code: null, counted: 1 }]);
    } finally {
      await shutdown();
    }
  });

  test('平台视频：没有平台字幕就让 teardown.py 转写；texts 是转写；同样删原视频和单张抽帧', async () => {
    await boot();
    try {
      const res = await r.api('/api/knowledge', post({ url: 'https://video.test/v/nocap1' }));
      assert.equal(res.status, 201);
      const queued = (await res.json()) as any;
      assert.deepEqual([queued.status, queued.origin, queued.scope], ['queued', 'link', '_inbox']);
      const item = await waitFor(async () => {
        const x = await r.json(`/api/knowledge/${queued.id}`);
        return x.status === 'done' ? x : null;
      });
      assert.deepEqual(calls()[0].argv, [join(dirOf(item), 'video.mp4'), '--out', join(dirOf(item), 'evidence'), '--force'], '没有字幕：要转写（不带 --no-transcribe）');
      assert.deepEqual(files(dirOf(item)), ['cover.jpg', 'evidence/evidence.json', 'evidence/evidence.md', 'evidence/sheets/sheet-01.jpg', 'evidence/transcript.srt', 'evidence/words.json', 'meta.json']);
      assert.deepEqual(item.texts, [`${item.path}/evidence/transcript.srt`]);
      assert.match(item.text, /\[00:00\] 你好/);
      assert.equal(item.steps.find((s: any) => s.name === '字幕').status, 'skipped');
      assert.equal(item.steps.find((s: any) => s.name === '切镜与转写').detail, '转写未校对');
    } finally {
      await shutdown();
    }
  });

  test('--refetch：已处理过的只重新下载视频，返回时视频还在（show 给路径），release 删掉；新导入带 --refetch 的保留到期限，定时任务删', async () => {
    await boot();
    try {
      const first = (await add('https://video.test/v/cap2', '--wait')).json;
      assert.equal(calls().length, 1);
      const again = await add('https://video.test/v/cap2', '--refetch', '--wait');
      assert.equal(again.code, 0, again.stderr);
      const item = again.json;
      assert.equal(item.id, first.id);
      assert.equal(item.video, `${item.path}/video.mp4`);
      assert.ok(existsSync(join(env.ws, item.video)));
      assert.equal(item.videoDeleted, false);
      const keep = Date.parse(item.keepUntil) - Date.now();
      assert.ok(keep > 5.9 * 3600_000 && keep <= 6 * 3600_000, `保留 6 小时：${item.keepUntil}`);
      assert.equal(calls().length, 1, '不再跑 teardown（联系表、字幕都还在）');
      assert.deepEqual(video.calls, ['cap2', 'cap2']);
      assert.deepEqual(item.steps.map((s: any) => s.name), ['导入', '字幕', '切镜与转写', '清理', '重新导入']);
      const show = vc(env.ws, ['knowledge', 'show', item.id]);
      assert.match(show.stdout, new RegExp(`原视频 ${item.path}/video.mp4（保留到 .+，用完 vc knowledge release ${item.id}）`));
      assert.equal(show.json.video, item.video);
      // 视频还在时再 --refetch：不重新下载，期限往后延
      const third = await add('https://video.test/v/cap2', '--refetch', '--wait');
      assert.equal(third.json.note, '视频还在，保留时间往后延');
      assert.equal(video.calls.length, 2);
      // 用完 release
      const released = vc(env.ws, ['knowledge', 'release', item.id]);
      assert.equal(released.code, 0, released.stderr);
      assert.deepEqual([released.json.video, released.json.videoDeleted, released.json.keepUntil], [null, true, null]);
      assert.deepEqual(files(dirOf(item)).filter((f) => f.includes('video') || f.includes('frames')), []);
      assert.ok(existsSync(join(dirOf(item), 'evidence/evidence.md')), 'evidence.md、联系表、字幕留着');

      // 新导入带 --refetch：完整处理，原视频和单张抽帧都留着
      const kept = (await add('https://video.test/v/cap3', '--refetch', '--wait')).json;
      assert.ok(existsSync(join(dirOf(kept), 'video.mp4')));
      assert.ok(existsSync(join(dirOf(kept), 'evidence/frames')));
      assert.equal(kept.steps.find((s: any) => s.name === '清理').status, 'skipped');
      assert.ok(kept.keepUntil);
      // 不到期不删；过了期限，定时任务删
      r.runner.materials.tick(Date.now() + 3600_000);
      assert.ok(existsSync(join(dirOf(kept), 'video.mp4')));
      r.runner.materials.tick(Date.parse(kept.keepUntil) + 1000);
      const after = await r.json(`/api/knowledge/${kept.id}`);
      assert.deepEqual([after.videoDeleted, after.keepUntil, after.video], [true, null, null]);
      assert.ok(!existsSync(join(dirOf(kept), 'video.mp4')));
      assert.ok(!existsSync(join(dirOf(kept), 'evidence/frames')));
      assert.match(after.steps.find((s: any) => s.name === '清理').detail, /保留期到了/);
      // 上传的文件不能 release
      const up = (await (await r.api('/api/uploads?name=a.md', { method: 'PUT', body: '笔记' })).json()) as any;
      assert.match(vc(env.ws, ['knowledge', 'release', up.id]).stderr, /客户自己上传的文件不删/);
    } finally {
      await shutdown();
    }
    assert.equal(keepHours({ VC_KNOWLEDGE_KEEP_HOURS: '1' }), 1);
    assert.equal(keepHours({ VC_KNOWLEDGE_KEEP_HOURS: '48' }), 6, '最多 6 小时');
    assert.equal(keepHours({}), 6);
  });

  test('导入不了：状态是需要客户上传，带 errorCode 和 customerMessage（add --wait、show、GET /api/knowledge/<编号> 都有）；再贴一次重新排队', async () => {
    await boot();
    try {
      video.fail.set('cap9', new FetchFail('login_required', '要登录', { allowDownload: false }));
      const want = customerMessage('login_required', { platform: 'bilibili', app: video.provider.app, allowDownload: false });
      const out = await add('https://video.test/v/cap9', '--wait');
      assert.equal(out.code, 2);
      assert.deepEqual([out.json.status, out.json.errorCode, out.json.customerMessage], ['needs_upload', 'login_required', want]);
      assert.ok(out.stderr.includes(`login_required：${want}`));
      assert.ok(out.stdout.includes(`customer_message：${want}`));
      assert.ok(!existsSync(join(dirOf(out.json), 'video.mp4')));
      const show = vc(env.ws, ['knowledge', 'show', out.json.id]);
      assert.match(show.stdout, /状态 需要客户上传（login_required）/);
      assert.ok(show.stdout.includes(`customer_message：${want}`));
      assert.equal(show.json.customerMessage, want);
      const api = await r.json(`/api/knowledge/${out.json.id}`);
      assert.deepEqual([api.status, api.errorCode, api.customerMessage], ['needs_upload', 'login_required', want]);
      // 视频号：不联网、不占名额，退出码 3
      const sph = await add('https://channels.weixin.qq.com/web/pages/feed?eid=abc', '--wait');
      assert.equal(sph.code, 3);
      assert.deepEqual([sph.json.status, sph.json.errorCode, sph.json.platform], ['needs_upload', 'unsupported', 'shipinhao']);
      assert.match(sph.json.customerMessage, /视频号/);
      // 网页文章停在登录墙
      const wall = await add('https://news.example.com/wall', '--wait');
      assert.equal(wall.code, 2);
      assert.deepEqual([wall.json.origin, wall.json.errorCode], ['article', 'login_required']);
      assert.match(wall.json.customerMessage, /要登录才能看全文/);
      assert.deepEqual(fetchRows().map((x) => [x.kind, x.platform, x.error_code, x.counted]), [
        ['video', 'bilibili', 'login_required', 1],
        ['video', 'shipinhao', 'unsupported', 0],
        ['article', 'web', 'login_required', 1],
      ]);
      // 客户那边好了（或换个时候）再贴一次：同一条重新排队
      video.fail.delete('cap9');
      const retry = await add('https://video.test/v/cap9', '--wait');
      assert.equal(retry.code, 0);
      assert.equal(retry.json.id, out.json.id);
      assert.equal(retry.json.note, '之前没导入成，重新排进队列');
      assert.deepEqual([retry.json.status, retry.json.errorCode, retry.json.customerMessage], ['done', null, null]);
      // 文案里没有链接：不建条目，退出码 3，也给出客户的话
      const none = await add('帮我看看这个');
      assert.equal(none.code, 3);
      assert.deepEqual([none.json.errorCode, typeof none.json.customerMessage], ['unsupported', 'string']);
      // 不支持的视频站（快手这类）不当网页文章读，按其他平台请客户上传
      const ks = await add('https://v.kuaishou.com/abc123', '--wait');
      assert.deepEqual([ks.code, ks.json.origin, ks.json.platform, ks.json.errorCode], [3, 'link', 'other', 'unsupported']);
      assert.match(ks.json.customerMessage, /只能导入抖音、小红书、B 站和 YouTube/);
      const bad = await r.api('/api/knowledge', post({ url: '没有链接' }));
      assert.equal(bad.status, 400);
      assert.equal(((await bad.json()) as any).errorCode, 'unsupported');
    } finally {
      await shutdown();
    }
  });

  test('名额：平台视频用完 VC_FETCH_DAILY_LIMIT 就停（需要客户上传，rate_limited）', async () => {
    await boot({ VC_FETCH_DAILY_LIMIT: '1' });
    try {
      assert.equal((await add('https://video.test/v/cap4', '--wait')).code, 0);
      const out = await add('https://video.test/v/cap5', '--wait');
      assert.equal(out.code, 2);
      assert.equal(out.json.errorCode, 'rate_limited');
      assert.match(out.json.customerMessage, /今天导入链接的次数用完了/);
      assert.deepEqual(video.calls, ['cap4']);
    } finally {
      await shutdown();
    }
  });

  test('去重：同一个视频的不同链接、同一篇文章带不带分享参数，都返回已有的那条，不再导入、不占名额', async () => {
    await boot();
    try {
      const a = (await add('https://video.test/v/cap6', '--wait')).json;
      const b = await add('复制这条 https://www.video.test/v/cap6/?share_source=copy', '--wait');
      assert.equal(b.code, 0);
      assert.deepEqual([b.json.id, b.json.added, b.json.note], [a.id, false, '已经在知识库里']);
      assert.deepEqual(video.calls, ['cap6']);
      // 已有的条目还没归属视频，带 --scope 再贴就归过去
      assert.equal((await add('https://video.test/v/cap6', '--scope', 'CNT-0001')).json.scope, 'CNT-0001');
      // 文章
      const first = await r.api('/api/knowledge', post({ url: `${WX}?scene=1&from=timeline` }));
      assert.equal(first.status, 201);
      const id = ((await first.json()) as any).id;
      await r.runner.materials.idle();
      const second = await r.api('/api/knowledge', post({ url: `看看这篇 ${WX}#rd` }));
      assert.equal(second.status, 200);
      assert.equal(((await second.json()) as any).id, id);
      assert.equal(pageCalls.filter((c) => c.url === WX).length, 1, '页面只请求了一次');
      assert.deepEqual(fetchRows().map((x) => [x.kind, x.counted]), [
        ['video', 1],
        ['article', 1],
      ]);
      assert.equal((await r.json('/api/knowledge')).length, 2);
    } finally {
      await shutdown();
    }
  });

  test('vc knowledge list／show／text／link 和接口：按来源、归属、关键词（标题、作者、正文）查；详情带全文；/api/materials 是同样的记录', async () => {
    await boot();
    try {
      // 上传的文本文件：原文件就是它的文字
      const up = (await (await r.api('/api/uploads?name=门店笔记.md&scope=CNT-0001', { method: 'PUT', body: '# 门店笔记\n\n团购券要配短视频。' })).json()) as any;
      assert.deepEqual([up.origin, up.via, up.status, up.texts, up.chars], ['upload', 'web', 'stored', [up.path], 8]);
      const art = await add(WX, '--wait');
      assert.equal(art.code, 0, art.stderr);
      const a = art.json;
      assert.deepEqual([a.origin, a.kind, a.platform, a.title, a.uploader, a.publishedAt], ['article', 'doc', 'wechat', '“期待很快在北京见面！”普京访华前发表视频讲话（完整版）', '人民日报', '2026-05-19T09:18:49+08:00']);
      assert.deepEqual(files(dirOf(a)), ['article.md', 'cover.jpg', 'meta.json']);
      assert.deepEqual([a.texts, a.cover], [[`${a.path}/article.md`], `${a.path}/cover.jpg`]);
      assert.equal(a.chars, a.sourceMeta.word_count, '文章的字数是正文的字数（不算标题和来源行）');
      assert.ok(a.chars > 100);
      const v = (await add('https://video.test/v/cap7', '--scope', 'CNT-0001', '--wait')).json;

      const ids = (args: string[]) => vcOk(env.ws, 'knowledge', 'list', ...args).map((x: any) => x.id);
      assert.deepEqual(ids([]), [up.id, a.id, v.id]);
      assert.deepEqual(ids(['--origin', 'article']), [a.id]);
      assert.deepEqual(ids(['--scope', 'CNT-0001']), [up.id, v.id]);
      assert.deepEqual(ids(['--q', '人文交流']), [a.id], '正文里的词');
      assert.deepEqual(ids(['--q', '团购券']), [up.id], '上传的文本文件的内容');
      assert.deepEqual(ids(['--q', '第二句字幕']), [v.id], '平台字幕');
      assert.deepEqual(ids(['--q', 'UP 主']), [v.id], '作者；几个词都要有');
      assert.deepEqual(ids(['--q', '人民日报 团购券']), []);
      assert.match(vc(env.ws, ['knowledge', 'list']).stdout, new RegExp(`${a.id}  已处理  公众号  _inbox  “期待很快在北京见面！”`));
      assert.equal(vc(env.ws, ['knowledge', 'list', '--origin', 'video']).code, 2);

      const text = vc(env.ws, ['knowledge', 'text', a.id]);
      assert.match(text.stdout, /^# “期待很快在北京见面！”普京访华前发表视频讲话（完整版）\n\n> 人民日报 · 2026-05-19 09:18 · 原文：/);
      assert.match(vc(env.ws, ['knowledge', 'text', up.id]).stdout, /团购券要配短视频/);
      assert.equal(vc(env.ws, ['knowledge', 'show', '20990101-000000-001']).code, 1);

      // link：记到 CNT／STY，不重复
      assert.deepEqual(vcOk(env.ws, 'knowledge', 'link', a.id, '--to', 'CNT-0001').usedBy, ['CNT-0001']);
      assert.deepEqual(vcOk(env.ws, 'knowledge', 'link', a.id, '--to', 'CNT-0001').usedBy, ['CNT-0001']);
      assert.match(vc(env.ws, ['knowledge', 'link', a.id, '--to', 'STY-0404']).stderr, /没有 STY-0404/);
      assert.equal(vc(env.ws, ['knowledge', 'link', a.id, '--to', 'IP-0001']).code, 2);

      // 接口
      assert.deepEqual((await r.json('/api/knowledge?q=人文交流')).map((x: any) => x.id), [a.id]);
      assert.deepEqual((await r.json('/api/knowledge?origin=upload')).map((x: any) => x.id), [up.id]);
      assert.deepEqual((await r.json('/api/knowledge?scope=CNT-0001&origin=link')).map((x: any) => x.id), [v.id]);
      assert.equal((await r.api('/api/knowledge?origin=x')).status, 400);
      const detail = await r.json(`/api/knowledge/${a.id}`);
      assert.match(detail.text, /俄中友谊不针对第三方/);
      assert.deepEqual([detail.usedBy, detail.sourceMeta.site_name, detail.sourceMeta.kind], [['CNT-0001'], '人民日报', 'article']);
      assert.ok(!('searchText' in detail) && !('search_text' in detail));
      assert.equal((await r.api('/api/knowledge/nope')).status, 404);
      const materials = await r.json('/api/materials');
      assert.deepEqual(materials.map((m: any) => [m.id, m.origin]), [
        [up.id, 'upload'],
        [a.id, 'article'],
        [v.id, 'link'],
      ]);
      assert.deepEqual(Object.keys(materials[2]).filter((k) => ['platform', 'sourceUrl', 'title', 'uploader', 'publishedAt', 'duration', 'stats', 'cover', 'texts', 'sheets', 'videoDeleted', 'usedBy', 'errorCode', 'customerMessage'].includes(k)).length, 14);
      // vc check：处理完的条目目录和记下的文件都在
      const problems = vcOk(env.ws, 'check').problems.filter((p: any) => /资料|素材/.test(p.text));
      assert.deepEqual(problems, []);
      // 不等也能加：立刻返回排队中的条目
      const quick = await add('https://video.test/v/cap8');
      assert.deepEqual([quick.code, quick.json.status, quick.json.added], [0, 'queued', true]);
    } finally {
      await shutdown();
    }
  });

  test('上传的 PDF、docx、pptx：后台抽文字存成 text.md，进 texts，能搜、能打出来；扫描件照实标“没有可提取的文字”；坏文件记处理出错', async () => {
    await boot();
    try {
      const put = async (name: string, body: Buffer) => (await (await r.api(`/api/uploads?name=${encodeURIComponent(name)}`, { method: 'PUT', body })).json()) as any;
      const pdf = await put('方案.pdf', doc('brief.pdf'));
      const docx = await put('笔记.docx', doc('notes.docx'));
      const pptx = await put('讲稿.pptx', doc('deck.pptx'));
      const scan = await put('扫描件.pdf', doc('scan.pdf'));
      const bad = await put('坏的.docx', Buffer.from('不是 zip'));
      assert.deepEqual([pdf.status, docx.status, pptx.status], ['queued', 'queued', 'queued'], 'PDF、docx、pptx 排队抽文字');
      await r.runner.materials.idle();
      const get = (id: string) => r.json(`/api/knowledge/${id}`);
      const step = (item: any) => item.steps.find((x: any) => x.name === '抽文字');

      const p = await get(pdf.id);
      assert.deepEqual([p.status, p.texts, p.outputs.text], ['done', [`${pdf.path}.work/text.md`], `${pdf.path}.work/text.md`]);
      assert.equal(step(p).status, 'done');
      assert.match(step(p).detail, /^2 页，\d+ 字$/);
      assert.ok(p.chars > 10);
      assert.match(p.text, /^## 抽出来的文字（未校对）（[^）]+text\.md）\n\n# 方案\.pdf\n/);
      assert.match(p.text, /## 第 2 页\n\nPage two: weekend offers\nAsk regulars for reviews\./);
      const d = await get(docx.id);
      assert.deepEqual([d.status, step(d).status], ['done', 'done']);
      assert.match(d.text, /团购券要配短视频，开头三秒说价格。\n老客评价 & 到店理由/);
      const k = await get(pptx.id);
      assert.match(step(k).detail, /^2 页，/);
      assert.match(k.text, /## 第 2 页\n第二招：老客转介绍\n备注：讲的时候举个真实客户的例子/);
      // 扫描件：没有字就照实写，不算出错
      const sc = await get(scan.id);
      assert.deepEqual([sc.status, sc.texts, step(sc).status, step(sc).detail, sc.chars], ['done', [], 'skipped', NO_TEXT, null]);
      assert.ok(!existsSync(join(env.ws, `${scan.path}.work/text.md`)));
      const noText = vc(env.ws, ['knowledge', 'text', scan.id]);
      assert.equal(noText.code, 1);
      assert.match(noText.stderr, /没有可提取的文字/);
      // 坏文件
      const b = await get(bad.id);
      assert.deepEqual([b.status, step(b).status], ['error', 'error']);
      assert.match(step(b).detail, /打不开/);
      // 搜得到、打得出来
      const ids = (q: string) => vcOk(env.ws, 'knowledge', 'list', '--q', q).map((x: any) => x.id);
      assert.deepEqual(ids('weekend'), [pdf.id]);
      assert.equal(vcOk(env.ws, 'knowledge', 'list').find((x: any) => x.id === docx.id).chars, (await get(docx.id)).chars, '列表和详情都有字数');
      assert.deepEqual(ids('团购券'), [docx.id]);
      assert.deepEqual(ids('老客转介绍'), [pptx.id]);
      assert.match(vc(env.ws, ['knowledge', 'text', docx.id]).stdout, /门店获客笔记/);
    } finally {
      await shutdown();
    }
  });

  test('vc knowledge set --scope：改归属视频（只改记录，文件不搬）；_inbox 移出；不存在的视频、正在处理的不改；--wait 缺省等 1800 秒', async () => {
    await boot();
    try {
      vcOk(env.ws, 'content', 'add', '--title', '第二条');
      const up = (await (await r.api('/api/uploads?name=a.md&scope=CNT-0001', { method: 'PUT', body: '笔记' })).json()) as any;
      const art = (await add(WX, '--wait')).json;
      const set = vc(env.ws, ['knowledge', 'set', art.id, '--scope', 'CNT-0002']);
      assert.equal(set.code, 0, set.stderr);
      assert.match(set.stdout, new RegExp(`${art.id} 从 _inbox 归到 CNT-0002（文件没搬）`));
      assert.deepEqual([set.json.scope, set.json.path], ['CNT-0002', art.path]);
      assert.ok(existsSync(join(env.ws, art.path, 'article.md')), '文件还在原处');
      assert.deepEqual(vcOk(env.ws, 'knowledge', 'list', '--scope', 'CNT-0002').map((x: any) => x.id), [art.id]);
      assert.deepEqual((await r.json('/api/contents/CNT-0002')).uploads.map((x: any) => x.id), [art.id]);
      // 上传的文件改归属也不搬文件
      assert.equal(vcOk(env.ws, 'knowledge', 'set', up.id, '--scope', '_inbox').scope, '_inbox');
      assert.ok(existsSync(join(env.ws, up.path)));
      assert.match(vc(env.ws, ['knowledge', 'set', up.id, '--scope', '_inbox']).stdout, /本来就归在 _inbox/);
      assert.match(vc(env.ws, ['knowledge', 'set', art.id, '--scope', 'CNT-0404']).stderr, /没有 CNT-0404/);
      assert.match(vc(env.ws, ['knowledge', 'set', art.id, '--scope', '随便']).stderr, /只能是 _inbox 或 CNT-XXXX/);
      assert.equal(vc(env.ws, ['knowledge', 'set', art.id]).code, 2);
      r.runner.db.run("UPDATE material SET status = 'processing' WHERE id = ?", art.id);
      assert.match(vc(env.ws, ['knowledge', 'set', art.id, '--scope', 'CNT-0001']).stderr, /正在处理/);
      r.runner.db.run("UPDATE material SET status = 'done' WHERE id = ?", art.id);
    } finally {
      await shutdown();
    }
    assert.equal(WAIT_SECONDS, 1800);
  });

  test('客户上传补上导入不了的链接条目：PUT /api/uploads?replaces=<编号>，同一条重新排队，照视频流水线处理，处理完同样删原视频；看得出是客户上传补上的', async () => {
    await boot();
    try {
      video.fail.set('cap20', new FetchFail('login_required', '要登录', { allowDownload: false }));
      const failed = (await add('https://video.test/v/cap20', '--scope', 'CNT-0001', '--wait')).json;
      assert.equal(failed.status, 'needs_upload');
      const before = (await r.json('/api/knowledge')).length;
      const put = (id: string, name: string, body: Buffer | string) => r.api(`/api/uploads?name=${encodeURIComponent(name)}&replaces=${id}`, { method: 'PUT', body });
      const res = await put(failed.id, '我录的屏.mp4', mp4);
      assert.equal(res.status, 200);
      const queued = (await res.json()) as any;
      assert.deepEqual(
        [queued.id, queued.status, queued.origin, queued.via, queued.platform, queued.sourceUrl, queued.scope, queued.errorCode, queued.customerMessage],
        [failed.id, 'queued', 'link', 'link', 'bilibili', 'https://video.test/v/cap20', 'CNT-0001', null, null],
      );
      assert.deepEqual([queued.customerUpload.name, queued.customerUpload.file, queued.customerUpload.size], ['我录的屏.mp4', `${failed.path}/upload.mp4`, mp4.length]);
      await r.runner.materials.idle();
      const item = await r.json(`/api/knowledge/${failed.id}`);
      assert.equal(item.status, 'done');
      assert.deepEqual(item.steps.map((x: any) => [x.name, x.status]), [
        ['客户上传', 'done'],
        ['切镜与转写', 'done'],
        ['清理', 'done'],
      ]);
      assert.deepEqual(calls().at(-1).argv, [join(env.ws, failed.path, 'upload.mp4'), '--out', join(env.ws, failed.path, 'evidence'), '--force'], '客户上传的没有平台字幕：要转写');
      assert.deepEqual(video.calls, ['cap20'], '不再联网导入');
      assert.ok(!files(dirOf(item)).some((f) => f.startsWith('upload') || f.includes('frames') || f === 'video.mp4'), '原视频和单张抽帧都删了');
      assert.deepEqual([item.texts, item.videoDeleted, item.chars, item.customerUpload.name], [[`${item.path}/evidence/transcript.srt`], true, 2, '我录的屏.mp4']);
      assert.ok(item.duration > 1);
      assert.equal((await r.json('/api/knowledge')).length, before, '不另建条目');
      const show = vc(env.ws, ['knowledge', 'show', item.id]);
      assert.match(show.stdout, /客户上传补上的：链接导入不了，客户 .+ 上传了 我录的屏\.mp4/);
      assert.match(vc(env.ws, ['knowledge', 'list']).stdout, new RegExp(`${item.id}  已处理  B 站（客户上传补上的）`));
      // 只认“需要客户上传”的平台视频条目，只收视频文件
      const art = (await add(WX, '--wait')).json;
      video.fail.set('cap21', new FetchFail('captcha', '验证'));
      const other = (await add('https://video.test/v/cap21', '--wait')).json;
      const cases: [string, string, number, RegExp][] = [
        ['20990101-000000-001', 'a.mp4', 404, /没有/],
        [item.id, 'a.mp4', 400, /不是“需要客户上传”/],
        [art.id, 'a.mp4', 400, /不是平台视频链接的条目/],
        [other.id, '截图.png', 400, /要上传视频文件/],
      ];
      for (const [id, name, status, why] of cases) {
        const bad = await put(id, name, 'x');
        assert.equal(bad.status, status, `${id} ${name}`);
        assert.match(((await bad.json()) as any).error, why);
      }
      assert.equal((await r.json(`/api/knowledge/${other.id}`)).status, 'needs_upload');
    } finally {
      await shutdown();
    }
  });
});
