// 素材处理：ffprobe → 缩略图 → teardown.py。转写用假的 teardown.py，只验证 runner 怎么调它。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { findExecutable } from '../src/proc.ts';
import { readJsonl } from '../src/util.ts';
import { defaultToolCommands } from '../src/toolcmd.ts';
import { FAKE_TEARDOWN, FakeSdk, makeWorkspace, startRunner, testConfig, tmpDir, waitFor, type Started } from './helpers.ts';

const FFMPEG = findExecutable('ffmpeg', process.env);
const FFPROBE = findExecutable('ffprobe', process.env);
/** 只是传给假 teardown 的一串路径，文件不用真的在。 */
const MODEL = '/models/whisper/ggml-large-v3-turbo-q5_0.bin';

const media: Record<string, Buffer> = {};
const temps: string[] = [];

function scratch(prefix: string): string {
  const dir = tmpDir(prefix);
  temps.push(dir);
  return dir;
}

function make(name: string, args: string[]): void {
  const out = join(scratch('vc-media-'), name);
  execFileSync(FFMPEG!, ['-y', '-v', 'error', ...args, out]);
  media[name] = readFileSync(out);
}

describe('素材处理', { skip: !FFMPEG || !FFPROBE ? '本机没有 ffmpeg／ffprobe' : false }, () => {
  before(() => {
    make('talk.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
    make('silent.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
    make('voice.m4a', ['-f', 'lavfi', '-i', 'sine=frequency=300', '-t', '1', '-c:a', 'aac']);
    make('logo.png', ['-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '1']);
  });
  after(() => {
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  });

  let env: ReturnType<typeof makeWorkspace>;
  let r: Started;
  let log: string;

  async function boot(extraEnv: Record<string, string> = {}, teardown = true, deps: { scanMs?: number } = {}) {
    env = makeWorkspace();
    log = join(env.ws, 'teardown-calls.jsonl');
    const config = testConfig(env.ws, env.claudeDir, {
      env: { ...process.env, TEARDOWN_WHISPER_MODEL: MODEL, VC_FAKE_TEARDOWN_LOG: log, ...extraEnv },
      // teardown=false：换成一个跑不起来的命令，看“切镜与转写”记出错
      tools: { ...defaultToolCommands(), teardown: teardown ? FAKE_TEARDOWN : [join(env.ws, '没有这个程序')] },
    });
    r = await startRunner(config, { query: new FakeSdk().query, ...deps });
  }

  async function shutdown() {
    await r.runner.materials.idle();
    await r.close();
    env.cleanup();
  }

  async function upload(name: string, scope = '_inbox'): Promise<any> {
    const res = await r.api(`/api/uploads?name=${encodeURIComponent(name)}&scope=${scope}`, { method: 'PUT', body: media[name] ?? Buffer.from('文档') });
    assert.equal(res.status, 201);
    return res.json();
  }

  async function settled(id: string): Promise<any> {
    return waitFor(async () => {
      const item = (await r.json('/api/materials')).find((m: any) => m.id === id);
      return item && !['queued', 'processing'].includes(item.status) ? item : null;
    }, 30_000);
  }

  const calls = () => readJsonl<any>(log);
  const steps = (item: any) => item.steps.map((s: any) => [s.name, s.status, s.detail]);

  test('视频：读参数 → 缩略图 → teardown.py 完整流程（模型走环境变量）', async () => {
    await boot();
    try {
      const up = await upload('talk.mp4', 'CNT-0001');
      assert.equal(up.status, 'queued');
      const item = await settled(up.id);
      assert.equal(item.status, 'done');
      assert.deepEqual(steps(item), [
        ['读取参数', 'done', '320×240，2 秒，25 fps，有声'],
        ['缩略图', 'done', ''],
        ['切镜与转写', 'done', '转写未校对'],
      ]);
      assert.deepEqual(item.meta, { duration: 2, width: 320, height: 240, fps: 25, has_audio: true });
      const src = join(env.ws, item.path);
      const work = `${item.path}.work`;
      const [call] = calls();
      assert.deepEqual(call.argv, [src, '--out', join(env.ws, work, 'evidence'), '--force']);
      assert.equal(call.cwd, env.ws);
      assert.equal(call.model, MODEL);
      assert.equal(item.thumbnail, `${work}/thumb.jpg`);
      assert.deepEqual(item.outputs, {
        thumb: `${work}/thumb.jpg`,
        transcript: `${work}/evidence/transcript.srt`,
        words: `${work}/evidence/words.json`,
        evidence: `${work}/evidence/evidence.md`,
        sheet: `${work}/evidence/sheets/sheet-01.jpg`,
      });
      const thumb = await r.api(`/api/files/${encodeURI(item.thumbnail)}`);
      assert.equal(thumb.status, 200);
      assert.equal(thumb.headers.get('content-type'), 'image/jpeg');
      const bytes = Buffer.from(await thumb.arrayBuffer());
      assert.equal(bytes[0], 0xff);
      // 登记在客户库的 material 表
      const stored = r.runner.db.all<any>('SELECT * FROM material');
      assert.deepEqual([stored.length, stored[0].id, stored[0].status, stored[0].origin], [1, item.id, 'done', 'upload']);
      assert.deepEqual(JSON.parse(stored[0].outputs), item.outputs);
      assert.ok(!existsSync(join(env.ws, '.video-core/materials.json')));
    } finally {
      await shutdown();
    }
  });

  test('音频走 --transcribe-only；无声视频加 --no-transcribe；图片只读尺寸和出缩略图；文档只保存', async () => {
    await boot();
    try {
      const voice = await settled((await upload('voice.m4a')).id);
      assert.deepEqual(steps(voice), [
        ['读取参数', 'done', '1 秒，有声'],
        ['转写', 'done', '转写未校对'],
      ]);
      const silent = await settled((await upload('silent.mp4')).id);
      assert.deepEqual(steps(silent).at(-1), ['切镜与转写', 'done', '无声']);
      const logo = await settled((await upload('logo.png')).id);
      assert.deepEqual(steps(logo), [
        ['读取参数', 'done', '64×48'],
        ['缩略图', 'done', ''],
      ]);
      assert.ok(logo.thumbnail);
      const doc = await upload('方案.doc');
      assert.deepEqual([doc.status, doc.steps], ['stored', []], '旧格式 .doc 只保存（PDF、docx、pptx 抽文字见 knowledge.test.ts）');

      const [a, v] = calls();
      assert.deepEqual(a.argv, [join(env.ws, voice.path), '--out', join(env.ws, `${voice.path}.work`), '--transcribe-only']);
      assert.equal(a.model, MODEL);
      assert.deepEqual(v.argv.slice(1), ['--out', join(env.ws, `${silent.path}.work`, 'evidence'), '--force', '--no-transcribe']);
      assert.equal(calls().length, 2, '图片和文档不调 teardown.py');
    } finally {
      await shutdown();
    }
  });

  test('一次只处理一个', async () => {
    await boot({ VC_FAKE_TEARDOWN_SLEEP: '0.3' });
    try {
      const ids = [(await upload('talk.mp4')).id, (await upload('voice.m4a')).id, (await upload('talk.mp4')).id];
      for (const id of ids) await settled(id);
      const spans = calls().map((c) => [c.start, c.end]);
      assert.equal(spans.length, 3);
      for (let i = 1; i < spans.length; i++) assert.ok(spans[i][0] >= spans[i - 1][1], '前一个结束后才开始下一个');
    } finally {
      await shutdown();
    }
  });

  test('缺工具就跳过那一步并写明原因', async () => {
    // 转写环境不全：vc teardown 退出码 3
    await boot({ VC_FAKE_TEARDOWN_SKIP: '1' });
    try {
      const voice = await settled((await upload('voice.m4a')).id);
      assert.equal(voice.status, 'done');
      assert.deepEqual(steps(voice).at(-1), ['转写', 'skipped', '没有 whisper-cli 或转写模型（vc doctor teardown）']);
    } finally {
      await shutdown();
    }

    // 拆解程序跑不起来：这一步记出错，不卡住别的
    await boot({}, false);
    try {
      const video = await settled((await upload('talk.mp4')).id);
      assert.equal(steps(video).at(-1)?.[0], '切镜与转写');
      assert.equal(steps(video).at(-1)?.[1], 'error');
    } finally {
      await shutdown();
    }

    // 只有 ffprobe 没有 ffmpeg：缩略图跳过
    const bin = scratch('vc-bin-');
    symlinkSync(FFPROBE!, join(bin, 'ffprobe'));
    await boot({ PATH: bin }, false);
    try {
      const logo = await settled((await upload('logo.png')).id);
      assert.deepEqual(steps(logo), [
        ['读取参数', 'done', '64×48'],
        ['缩略图', 'skipped', '没有 ffmpeg'],
      ]);
    } finally {
      await shutdown();
    }

    // 连 ffprobe 都没有
    await boot({ PATH: scratch('vc-empty-') });
    try {
      const video = await settled((await upload('talk.mp4')).id);
      assert.deepEqual(steps(video), [['读取参数', 'skipped', '没有 ffprobe（装 ffmpeg）']]);
    } finally {
      await shutdown();
    }
  });

  test('重启后接着处理排队和处理到一半的素材（旧 materials.json 迁进库）', async () => {
    await boot();
    try {
      const dir = join(env.ws, 'data/media/_inbox/uploads');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'old.png'), media['logo.png']);
      writeFileSync(
        join(env.ws, '.video-core/materials.json'),
        JSON.stringify([
          { id: 'old-001', name: 'old.png', kind: 'image', scope: '_inbox', path: 'data/media/_inbox/uploads/old.png', size: 1, created: 'x', status: 'processing', steps: [], meta: {}, outputs: {} },
        ]),
      );
      await r.close();
      r = await startRunner(testConfig(env.ws, env.claudeDir, { env: { ...process.env, VC_FAKE_TEARDOWN_LOG: log } }), { query: new FakeSdk().query });
      const item = await settled('old-001');
      assert.equal(item.status, 'done');
      assert.equal(item.thumbnail, 'data/media/_inbox/uploads/old.png.work/thumb.jpg');
      assert.deepEqual([item.origin, item.via], ['upload', 'legacy']);
      assert.ok(!existsSync(join(env.ws, '.video-core/materials.json')));
      assert.ok(existsSync(join(env.ws, '.video-core/materials.json.migrated')), '旧文件改名留作备份');
    } finally {
      await shutdown();
    }
  });

  test('素材登记：定时扫 uploads/，没登记的文件登记进库并照常处理', async () => {
    await boot({}, true, { scanMs: 40 });
    try {
      const inbox = join(env.ws, 'data/media/_inbox/uploads');
      const cnt = join(env.ws, 'data/media/CNT-0001/uploads');
      mkdirSync(inbox, { recursive: true });
      mkdirSync(join(cnt, '20261027-100000-产品图.png.work'), { recursive: true });
      writeFileSync(join(inbox, '飞书-口播.mp4'), media['talk.mp4']);
      writeFileSync(join(cnt, '20261027-100000-产品图.png'), media['logo.png']);
      writeFileSync(join(inbox, '还在下.mp4.part'), media['talk.mp4']);
      writeFileSync(join(inbox, '.DS_Store'), 'x');
      writeFileSync(join(inbox, '空文件.txt'), '');
      const found = await waitFor(async () => {
        const list = (await r.json('/api/materials')).filter((m: any) => m.via === 'scan');
        return list.length === 2 ? list : null;
      });
      assert.deepEqual(
        found.map((m: any) => [m.name, m.scope, m.kind, m.path]).sort(),
        [
          ['产品图.png', 'CNT-0001', 'image', 'data/media/CNT-0001/uploads/20261027-100000-产品图.png'],
          ['飞书-口播.mp4', '_inbox', 'video', 'data/media/_inbox/uploads/飞书-口播.mp4'],
        ],
      );
      const video = await settled(found.find((m: any) => m.kind === 'video').id);
      assert.equal(video.status, 'done');
      assert.deepEqual(steps(video).map((x: any) => x[0]), ['读取参数', '缩略图', '切镜与转写']);
      const image = await settled(found.find((m: any) => m.kind === 'image').id);
      assert.ok(image.thumbnail);
      // 网页上传的不会再被扫描登记一遍；.part、隐藏文件、空文件、目录都不登记
      await upload('logo.png');
      await new Promise((res) => setTimeout(res, 200));
      const all = await r.json('/api/materials');
      assert.equal(all.length, 3);
      assert.equal(r.runner.db.get<any>('SELECT COUNT(*) AS n FROM material').n, 3);
    } finally {
      await shutdown();
    }
  });

  test('素材登记：文件还在写（大小或时间在变）就先不登记', async () => {
    await boot({}, false, { scanMs: 0 });
    try {
      const inbox = join(env.ws, 'data/media/_inbox/uploads');
      mkdirSync(inbox, { recursive: true });
      const file = join(inbox, '录音.m4a');
      writeFileSync(file, media['voice.m4a'].subarray(0, 100));
      assert.deepEqual(r.runner.materials.scan(), [], '第一次看到只记下大小');
      appendFileSync(file, media['voice.m4a'].subarray(100));
      assert.deepEqual(r.runner.materials.scan(), [], '大小变了，再等一轮');
      const [item] = r.runner.materials.scan();
      assert.deepEqual([item.name, item.size, item.status, item.origin, item.via], ['录音.m4a', media['voice.m4a'].length, 'queued', 'upload', 'scan']);
      assert.deepEqual(r.runner.materials.scan(), [], '登记过的不再登记');
      await settled(item.id);
    } finally {
      await shutdown();
    }
  });
});
