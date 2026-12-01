// 真跑一次 vc fetch：临时工作区、真的 bin/vc 子进程、连真的抖音／小红书（不登录、不用 cookie）。
// npm run smoke:fetch -- <链接或分享文案> [更多链接…]
// 打印耗时、退出码、meta 摘要、ffprobe 读到的分辨率，跑完把临时目录（含下载的视频）整个删掉。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const VC = new URL('../bin/vc', import.meta.url).pathname;
const links = process.argv.slice(2);
if (!links.length) {
  console.error('用法：npm run smoke:fetch -- <链接或分享文案> [更多链接…]');
  process.exit(2);
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'vc-fetch-smoke-')));
mkdirSync(join(root, '.video-core'));
const proxies = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].filter((k) => process.env[k]);
console.log(`[smoke:fetch] 临时工作区 ${root}；环境里的代理变量：${proxies.join('、') || '无'}（vc fetch 应该直连，不用它们）`);

function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(VC, args, { cwd: root, env: { ...process.env, VC_WORKSPACE: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr, ms: Date.now() - started }));
  });
}

try {
  for (const [i, link] of links.entries()) {
    const out = join(root, `out-${i + 1}`);
    console.log(`\n[smoke:fetch] vc fetch ${link}`);
    const r = await run(['fetch', link, '--out', out]);
    const meta = JSON.parse(r.stdout.trim().split('\n').at(-1) || '{}');
    console.log(`  退出码 ${r.code}，用时 ${(r.ms / 1000).toFixed(1)} 秒`);
    if (r.stderr.trim()) console.log(`  stderr：${r.stderr.trim().split('\n').join(' ｜ ')}`);
    const files = existsSync(out) ? readdirSync(out).map((f) => `${f}（${(statSync(join(out, f)).size / 1048576).toFixed(2)} MB）`) : [];
    console.log(`  文件：${files.join('、') || '无'}`);
    const { desc, ...rest } = meta;
    console.log(`  meta：${JSON.stringify({ ...rest, desc: typeof desc === 'string' ? desc.slice(0, 60) : desc })}`);
    const video = join(out, 'video.mp4');
    if (existsSync(video)) {
      const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'compact', video], { encoding: 'utf8' });
      console.log(`  ffprobe：${p.stdout.trim().split('\n').join(' ｜ ')}`);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
  console.log(`\n[smoke:fetch] 已删除临时目录（含下载的视频）：${root}`);
}
