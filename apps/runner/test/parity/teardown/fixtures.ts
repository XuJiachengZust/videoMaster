// vc teardown 测试共用：ffmpeg 现做的素材（testsrc 画面加正弦音，拼接造切镜，volume=0 造静音）、
// 假的 whisper-cli（sh 脚本：记下参数，把 $FAKE_WHISPER_JSON 当转写结果写出去，不需要 Python）、在进程里跑 vc teardown。
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../../src/tools/teardown/cli.ts';
import { which } from '../../../src/tools/teardown/py.ts';

export const FFMPEG = which('ffmpeg', process.env, process.cwd());
export const FFPROBE = which('ffprobe', process.env, process.cwd());
export const PYTHON = which('python3', process.env, process.cwd());
export const TEARDOWN_PY = new URL('../reference/teardown.py', import.meta.url).pathname;

export function tmpDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

const FAKE_WHISPER = `#!/bin/sh
# 测试用的假 whisper-cli：记下参数，把 $FAKE_WHISPER_JSON 当转写结果写出去。
base=""
prev=""
for a in "$@"; do
  [ "$prev" = "-of" ] && base="$a"
  prev="$a"
done
printf '%s' "$*" > "$base.args"
case " $* " in
  *" -dtw "*) if [ -n "$FAKE_WHISPER_DTW_FAIL" ]; then echo "error: unknown argument: -dtw" >&2; exit 1; fi ;;
esac
if [ -n "$FAKE_WHISPER_FAIL" ]; then echo "whisper_init_from_file_with_params_no_state: failed to load model" >&2; exit 2; fi
cp "$FAKE_WHISPER_JSON" "$base.json"
printf '1\\n00:00:00,000 --> 00:00:02,400\\n有技术\\n' > "$base.srt"
`;

/** bin 目录：ffmpeg、ffprobe 的链接，withWhisper 时再放假的 whisper-cli。PATH 用它加 /usr/bin:/bin，不带 Homebrew 里真的 whisper-cli。 */
export function makeBin(dir: string, withWhisper: boolean): string {
  mkdirSync(dir, { recursive: true });
  symlinkSync(FFMPEG!, join(dir, 'ffmpeg'));
  symlinkSync(FFPROBE!, join(dir, 'ffprobe'));
  if (withWhisper) {
    writeFileSync(join(dir, 'whisper-cli'), FAKE_WHISPER);
    chmodSync(join(dir, 'whisper-cli'), 0o755);
  }
  return `${dir}:/usr/bin:/bin`;
}

function ffmpeg(args: string[]) {
  const r = spawnSync(FFMPEG!, ['-y', '-v', 'error', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg 造素材失败：${r.stderr}`);
}

export type Media = { land: string; port: string; voice: string; mute: string };

/**
 * land：横屏 320×180、25 fps，三段画面拼成（2 + 1.5 + 2 秒，两处切镜），1.5–2.2 秒和 4 秒以后静音；
 * port：竖屏 180×320、29.97 fps，两段画面，0.8–1.6 秒静音；voice：3 秒音频，1.5–2.2 秒静音；mute：没有音轨的视频。
 */
export function makeMedia(dir: string): Media {
  mkdirSync(dir, { recursive: true });
  const m: Media = { land: join(dir, 'land.mp4'), port: join(dir, 'port.mp4'), voice: join(dir, 'voice.m4a'), mute: join(dir, 'mute.mp4') };
  const v = ['-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p'];
  ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=2', '-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=25:duration=1.5',
    '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5.5',
    '-filter_complex', "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]volume=enable='between(t,1.5,2.2)+gte(t,4)':volume=0[a]",
    '-map', '[v]', '-map', '[a]', ...v, '-c:a', 'aac', m.land,
  ]);
  ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=30000/1001:duration=2.5', '-f', 'lavfi', '-i', 'rgbtestsrc=size=180x320:rate=30000/1001:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=5', '-filter_complex', "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]volume=enable='between(t,0.8,1.6)':volume=0[a]",
    '-map', '[v]', '-map', '[a]', ...v, '-c:a', 'aac', m.port,
  ]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-af', "volume=enable='between(t,1.5,2.2)':volume=0", '-c:a', 'aac', m.voice]);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=3', '-an', ...v, m.mute]);
  return m;
}

export type RunResult = { code: number; stdout: string; stderr: string };

/** 在进程里跑 vc teardown。 */
export async function runNode(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const code = await run(args, { cwd, env, out: (t) => (stdout += t), err: (t) => (stderr += t) });
  return { code, stdout, stderr };
}

/** 跑 Python 版 teardown.py（script 是拷进临时工作区的那份，这样它找模型的目录和 Node 版一样）。 */
export function runPython(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((done) => {
    const child = spawn(PYTHON!, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    child.on('close', (code) => done({ code: code ?? 1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  });
}
