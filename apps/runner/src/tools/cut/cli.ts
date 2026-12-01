// vc cut plan|render|captions：口播粗剪（取代 talking_cut.py）。参数、产物、给人看的输出和原来一样，
// 成功时 stdout 最后多一行 JSON。退出码：成功 0；sys.exit 式的失败 1；参数不对 2；原版会抛异常的情况也是 1。
import type { Io } from '../../vc/main.ts';
import { ArgExit, parseCutArgs } from './args.ts';
import { captions } from './captions.ts';
import { Exit, realDeps, type Deps } from './common.ts';
import { plan } from './plan.ts';
import { pathJoin, PyCrash } from './py.ts';
import { render } from './render.ts';

const num = (v: unknown) => (typeof v === 'bigint' ? Number(v) : v);

/** 给测试注入假的 ffmpeg／时间；不给就用真实环境。 */
export async function run(args: string[], io: Io, deps: Deps = realDeps(io.cwd, io.env)): Promise<number> {
  try {
    const a = parseCutArgs(args);
    if (a.cmd === 'plan') {
      const r = await plan(deps, a.job, a.video, a.words, a.cuts);
      io.out(r.message + '\n');
      const stats = Object.fromEntries(Object.entries(r.stats).map(([k, v]) => [k, num(v)]));
      io.out(JSON.stringify({ job: r.job, editList: pathJoin(r.job, 'edit-list.json'), ...stats, stale: r.stale }) + '\n');
    } else if (a.cmd === 'render') {
      const r = await render(deps, a.job, a.out, a.fps);
      io.out(r.message + '\n');
      io.out(JSON.stringify({ out: r.out, segments: r.segments, duration: r.duration, frames: r.frames, fps: r.fps }) + '\n');
    } else {
      const r = captions(deps, a.job, a.out);
      io.out(r.message + '\n');
      io.out(JSON.stringify({ out: r.out, words: r.words, duration: num(r.duration) }) + '\n');
    }
    return 0;
  } catch (err) {
    if (err instanceof ArgExit) {
      if (err.out) io.out(err.out);
      if (err.err) io.err(err.err);
      return err.code;
    }
    if (err instanceof Exit) {
      io.err(err.message + '\n');
      return 1;
    }
    if (err instanceof PyCrash) {
      io.err(err.line + '\n');
      return 1;
    }
    io.err(`出错了：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
