// vc cut 各步共用的：运行环境（cwd、PATH、跑外部程序、现在的时间）、sys.exit 式的退出、读 JSON、读保留片段。
import { spawn } from 'node:child_process';
import { decodeUtf8, dget, fsPath, item, iter, jsonLoads, lt, PyOSError, pathJoin, PyValueError, readText, toFloat, truthy, universalNewlines, which, type PyDict, type PyVal } from './py.ts';

/** sys.exit(msg)：stderr 打一行，退出码 1。 */
export class Exit extends Error {}

export type ExecResult = { code: number; stdout: string; stderr: string };

export type Deps = {
  /** 相对路径从这里算（Python 版是进程的当前目录）。 */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** shutil.which。 */
  which: (name: string) => string | null;
  /** subprocess.run(cmd, capture_output=True, text=True)；cmd[0] 是程序名（ffmpeg、ffprobe），和 Python 版一样。 */
  exec: (cmd: string[]) => Promise<ExecResult>;
  now: () => Date;
};

/** 真实环境：按 env 的 PATH 找程序，在 cwd 下跑。 */
export function realDeps(cwd: string, env: NodeJS.ProcessEnv): Deps {
  const find = (name: string) => which(name, env, cwd);
  return {
    cwd,
    env,
    which: find,
    exec: (cmd) => run(cmd, cwd, env, find),
    now: () => new Date(),
  };
}

function run(cmd: string[], cwd: string, env: NodeJS.ProcessEnv, find: (name: string) => string | null): Promise<ExecResult> {
  const found = find(cmd[0]);
  if (!found) return Promise.reject(new PyOSError('FileNotFoundError', `[Errno 2] No such file or directory: '${cmd[0]}'`));
  return new Promise((resolve, reject) => {
    const child = spawn(fsPath(cwd, found), cmd.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], argv0: cmd[0] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => err.push(b));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      try {
        // text=True：按 UTF-8 严格解码，换行统一成 \n
        resolve({
          code: code ?? (signal ? -1 : 0),
          stdout: universalNewlines(decodeUtf8(Buffer.concat(out))),
          stderr: universalNewlines(decodeUtf8(Buffer.concat(err))),
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** load(path)：读不了（文件错误、不是 UTF-8、不是 JSON）就退出，提示里的路径照调用方给的写。 */
export function load(deps: Deps, path: string, shown: string = path): PyVal {
  try {
    return jsonLoads(readText(deps.cwd, path));
  } catch (err) {
    if (err instanceof PyOSError || err instanceof PyValueError) throw new Exit(`读不了 ${shown}：${err.message}`);
    throw err;
  }
}

export type Segment = PyDict;

/** segments_of(job)：edit-list.json 的保留片段，按 timelineStart 排好；没有或有变速就退出。 */
export function segmentsOf(deps: Deps, job: string): { edit: PyVal; segs: Segment[] } {
  const edit = load(deps, pathJoin(job, 'edit-list.json'));
  const list = iter(dget(edit, 'segments', []));
  const keys = list.map((s) => item(s, 'timelineStart'));
  const order = list.map((_, i) => i);
  order.sort((a, b) => (lt(keys[a], keys[b]) ? -1 : lt(keys[b], keys[a]) ? 1 : 0));
  const segs = order.map((i) => list[i]) as Segment[];
  if (!segs.length) throw new Exit('edit-list.json 里没有保留片段');
  for (const s of segs) {
    const rate = dget(s, 'playbackRate');
    if (toFloat(truthy(rate) ? rate : 1n) !== 1) throw new Exit('有变速片段，本脚本只处理原速粗剪');
  }
  return { edit, segs };
}

