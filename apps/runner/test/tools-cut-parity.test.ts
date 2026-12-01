// vc cut 和 talking_cut.py 实跑对比：同一份测试视频（ffmpeg 现生成）、同样的目录布置，两边各跑一遍
// plan → render → captions，比打印的文字、退出码、写出的文件（只把时间戳换掉）、粗剪片（字节相同，或帧数、时长、PSNR）。
// 本机没有 python3 或 ffmpeg 就跳过；不依赖 Python 的逐字对比在 tools-cut-golden.test.ts。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { run } from '../src/tools/cut/cli.ts';
import { CUTS, HAS_FFMPEG, HAS_PYTHON, makeVideo, probeMedia, psnr, pyJson, TALKING_CUT, tmp, word, WORDS } from './parity/cut/fixtures.ts';

const skip = !HAS_PYTHON ? '本机没有 python3' : !HAS_FFMPEG ? '本机没有 ffmpeg／ffprobe' : false;

type Result = { code: number; stdout: string; stderr: string };

function py(cwd: string, args: string[]): Result {
  const r = spawnSync('python3', [TALKING_CUT, ...args], { cwd, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  // argparse 的程序名是脚本文件名；Node 版叫 vc cut
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr.replaceAll('talking_cut.py', 'vc cut') };
}

async function node(cwd: string, args: string[]): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, { cwd, env: process.env, out: (t) => void out.push(t), err: (t) => void err.push(t) });
  let stdout = out.join('');
  if (code === 0 && !args.includes('-h') && !args.includes('--help')) {
    // 最后一行 JSON 是 Node 版多出来的，先核对再去掉
    const lines = stdout.trimEnd().split('\n');
    JSON.parse(lines.pop()!);
    stdout = lines.join('\n') + '\n';
  }
  return { code, stdout, stderr: err.join('') };
}

const STAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00/g;

function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (!name.endsWith('.mp4')) out[relative(dir, p)] = readFileSync(p, 'utf8').replace(STAMP, '<时间>');
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

/** 两个粗剪片一致：字节相同；不同时（ffmpeg 线程之类）退一步比帧数、时长和几处画面。 */
function sameVideo(a: string, b: string) {
  if (sha(a) === sha(b)) return;
  const ma = probeMedia(a);
  const mb = probeMedia(b);
  assert.equal(ma.frames, mb.frames);
  assert.ok(Math.abs(ma.video - mb.video) < 0.001 && Math.abs(ma.audio - mb.audio) < 0.001, JSON.stringify([ma, mb]));
  for (const t of [0.2, ma.video / 2, ma.video - 0.2]) assert.ok(psnr(a, t, b, t) >= 40, `第 ${t} 秒画面不一样`);
}

/** ffmpeg 的报错里带内存地址（[mov,mp4 @ 0x…]），每次都不一样。 */
const tidy = (r: Result): Result => ({ ...r, stderr: r.stderr.replace(/ @ 0x[0-9a-f]+\]/g, ' @ 0x…]') });

function same(a: Result, b: Result, what: string) {
  assert.deepEqual(tidy(b), tidy(a), `${what}：Node 和 Python 不一样`);
}

describe('vc cut 和 talking_cut.py 实跑对比', { skip }, () => {
  let base = '';
  let source = '';
  let short = '';
  before(() => {
    base = tmp('vc-cut-parity-');
    source = join(base, 'source-10s.mp4');
    makeVideo(source, 10, '180x320');
    short = join(base, 'source-6s.mp4');
    makeVideo(short, 6);
  });
  after(() => rmSync(base, { recursive: true, force: true }));

  /** 两边各一份一模一样的目录。 */
  function sides(name: string, setup: (root: string) => void): [string, string] {
    const roots = [join(base, name, 'py'), join(base, name, 'node')] as [string, string];
    for (const root of roots) {
      mkdirSync(root, { recursive: true });
      setup(root);
    }
    return roots;
  }

  test('boss 模式：plan → render → captions 产物逐字相同，粗剪片一致', async () => {
    const [p, n] = sides('boss', (root) => {
      mkdirSync(join(root, 'uploads'));
      copyFileSync(source, join(root, 'uploads/20261027-口播.mp4'));
      writeFileSync(join(root, 'words.json'), pyJson(WORDS));
      writeFileSync(join(root, 'cuts.json'), pyJson(CUTS));
    });
    const planArgs = ['plan', 'edit/cut', '--video', 'uploads/20261027-口播.mp4', '--words', 'words.json', '--cuts', 'cuts.json'];
    same(py(p, planArgs), await node(n, planArgs), 'plan');
    assert.deepEqual(files(join(n, 'edit/cut')), files(join(p, 'edit/cut')));

    const renderArgs = ['render', 'edit/cut', '--out', 'edit/cut/a-roll.mp4'];
    const pr = py(p, renderArgs);
    assert.equal(pr.code, 0, pr.stderr);
    same(pr, await node(n, renderArgs), 'render');
    sameVideo(join(p, 'edit/cut/a-roll.mp4'), join(n, 'edit/cut/a-roll.mp4'));

    same(py(p, ['captions', 'edit/cut']), await node(n, ['captions', 'edit/cut']), 'captions');
    assert.deepEqual(files(join(n, 'edit/cut')), files(join(p, 'edit/cut')));

    // 改了删词决定重跑：createdAt 留着，上一次的产物标过期
    for (const root of [p, n]) writeFileSync(join(root, 'cuts.json'), pyJson({ ...CUTS, maxPauseMs: 450, tighten: true, corrections: [{ wordId: 'w-000010', text: '剪辑', punctuation: '：' }] }));
    same(py(p, planArgs), await node(n, planArgs), 'plan 重跑');
    assert.deepEqual(files(join(n, 'edit/cut')), files(join(p, 'edit/cut')));
  });

  test('成峰剪辑式的任务目录（整数时间、乱序片段、--fps）render 和 captions 一致', async () => {
    const [p, n] = sides('chengfeng', (root) => {
      const job = join(root, 'CNT-0001-take');
      mkdirSync(join(job, 'input'), { recursive: true });
      copyFileSync(short, join(job, 'input/source.mp4'));
      writeFileSync(join(job, 'project.json'), JSON.stringify({ schemaVersion: 1, inputVideo: 'input/source.mp4', title: '口播' }));
      writeFileSync(
        join(job, 'edit-list.json'),
        '{"duration": 3.2, "segments": [{"id": "s3", "sourceStart": 4.1, "sourceEnd": 5.9, "timelineStart": 1.4, "playbackRate": 1},' +
          ' {"id": "s1", "sourceStart": 0, "sourceEnd": 1, "timelineStart": 0}, {"id": "s2", "sourceStart": 2, "sourceEnd": 2.4, "timelineStart": 1, "playbackRate": 1.0}]}',
      );
      writeFileSync(join(job, 'cut-selection.json'), JSON.stringify({ cutWordIds: ['w-3'] }));
      writeFileSync(
        join(job, 'transcript.json'),
        pyJson({ schemaVersion: 1, cues: [{ id: 'cue-0001', words: [word('w-1', '你', 0.2, 0.5), word('w-2', '好', 0.5, 0.9, { punctuation: '，' }), word('w-3', '删', 1.0, 1.3), word('w-4', '跨', 1.8, 2.3), word('w-5', '尾', 5.5, 6.2, { punctuation: '。' })] }] }),
      );
    });
    for (const args of [
      ['render', 'CNT-0001-take', '--out', 'out/粗剪.mp4', '--fps', '25'],
      ['render', 'CNT-0001-take', '--out', 'out/默认帧率.mp4'],
    ]) {
      const pr = py(p, args);
      assert.equal(pr.code, 0, pr.stderr);
      same(pr, await node(n, args), args.join(' '));
      sameVideo(join(p, args[3]), join(n, args[3]));
    }
    same(py(p, ['captions', 'CNT-0001-take', '--out', 'out/caps.json']), await node(n, ['captions', 'CNT-0001-take', '--out', 'out/caps.json']), 'captions');
    assert.deepEqual(files(join(n, 'out')), files(join(p, 'out')));
  });

  test('出错时的文字和退出码一致', async () => {
    const [p, n] = sides('errors', (root) => {
      copyFileSync(short, join(root, 'v.mp4'));
      writeFileSync(join(root, 'words.json'), pyJson(WORDS));
      writeFileSync(join(root, 'bad.json'), '{"cutWordIds": ["w-000011",]}');
      writeFileSync(join(root, 'unknown.json'), '{"cutWordIds": ["w-1", "w-2"]}');
      writeFileSync(join(root, 'silent.mp4'), '');
      mkdirSync(join(root, 'empty-job'));
    });
    const cases = [
      [],
      ['bogus'],
      ['plan'],
      ['plan', 'job', '--video', 'v.mp4'],
      ['plan', 'job', '--video', 'v.mp4', '--words', 'words.json', '--bogus'],
      ['render', 'job', '--out', 'o.mp4', '--fps', 'abc'],
      ['plan', 'job', '--video', 'nope.mp4', '--words', 'words.json'],
      ['plan', 'job', '--video', 'v.mp4', '--words', 'words.json'],
      ['plan', 'job', '--video', 'v.mp4', '--words', 'words.json', '--cuts', 'bad.json'],
      ['plan', 'job', '--video', 'v.mp4', '--words', 'words.json', '--cuts', 'unknown.json'],
      ['plan', 'job', '--video', 'v.mp4', '--words', './nope//words.json', '--cuts', 'unknown.json'],
      ['plan', 'job', '--video', 'silent.mp4', '--words', 'words.json', '--cuts', 'unknown.json'],
      ['render', 'empty-job', '--out', 'o.mp4'],
      ['captions', 'empty-job'],
    ];
    for (const args of cases) same(py(p, args), await node(n, args), JSON.stringify(args));
  });
});
