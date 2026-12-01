// 截图自检：用本机 Chrome（或 CHROME 指定的 Chrome Headless Shell）经 DevTools 协议截一张图。
// 页面一直连着 SSE，`chrome --headless --screenshot` 会一直等网络空闲，所以改用协议控制：打开、等几秒、截图。
//
//   node scripts/screenshot.ts <网址> <输出.png> [--width 1440] [--height 900] [--wait 2500] [--eval "<js>"]...
//
// --eval 可以写多次，按顺序在页面里执行（每次之后等 600ms），比如展开操作组再截；加 --print 打印每段的返回值。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const [url, out] = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'));
if (!url || !out) {
  console.error('用法：node scripts/screenshot.ts <网址> <输出.png> [--width 1440] [--height 900] [--wait 2500] [--eval "<js>"]');
  process.exit(2);
}
const opt = (name: string, dflt: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : dflt;
};
const evals = args.flatMap((a, i) => (a === '--eval' ? [args[i + 1]] : []));
const width = opt('width', 1440);
const height = opt('height', 900);
const wait = opt('wait', 2500);

const candidates = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean) as string[];
const chrome = candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error('没找到 Chrome，用 CHROME=<路径> 指定（可以是 Chrome Headless Shell）');
  process.exit(3);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-shot-'));
const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], {
  stdio: ['ignore', 'ignore', 'pipe'],
});

const cleanup = async () => {
  const exited = new Promise((r) => proc.once('exit', r));
  proc.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    /* 临时目录删不掉不影响截图 */
  }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const port = await new Promise<number>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 没起来')), 15000);
    proc.stderr!.on('data', (d) => {
      buf += String(d);
      const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
  });
  const pages = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const page = pages.find((p) => p.type === 'page');
  if (!page) throw new Error('没找到页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map<number, (v: Record<string, unknown>) => void>();
  const waiters: { method: string; resolve: () => void }[] = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg.result || msg.error || {});
      pending.delete(msg.id);
    } else if (msg.method) {
      for (const w of waiters.filter((w) => w.method === msg.method)) {
        w.resolve();
        waiters.splice(waiters.indexOf(w), 1);
      }
    }
  };
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const once = (method: string) => new Promise<void>((resolve) => waiters.push({ method, resolve }));

  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await call('Page.enable');
  const loaded = once('Page.loadEventFired');
  await call('Page.navigate', { url });
  await Promise.race([loaded, sleep(10000)]);
  await sleep(wait);
  for (const js of evals) {
    const r = await call('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
    if ((r as { exceptionDetails?: unknown }).exceptionDetails) console.warn('执行出错：', js);
    else if (args.includes('--print')) console.log(JSON.stringify((r as { result?: { value?: unknown } }).result?.value));
    await sleep(600);
  }
  const shot = (await call('Page.captureScreenshot', { format: 'png' })) as { data: string };
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`已保存 ${out}`);
  ws.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(cleanup);
