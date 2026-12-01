// 入口：node src/main.ts [工作区目录]（或 VC_WORKSPACE）。配置见 README。
// 启动时先准备工作区：目录不存在或是空的就从模板新建，已经是工作区就按模板升级（你改过的文件跳过）；
// 再起服务，打印带令牌的本机链接，并用系统浏览器打开（VC_NO_OPEN=1 不打开）。
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { toolEnv } from './childenv.ts';
import { configFromEnv, type Config } from './config.ts';
import { ensureBuiltinPreviews } from './db/styles.ts';
import { createRunner, type Runner } from './server.ts';
import { initWorkspace, MARKER, upgradeWorkspace } from './tools/workspace.ts';
import { errorText } from './util.ts';

function fatal(text: string): never {
  console.error(`[runner] ${text}`);
  process.exit(1);
}

/** 准备工作区：新建或升级。返回工作区目录。 */
function prepareWorkspace(dir: string): string {
  const ws = resolve(dir);
  const opts = { env: process.env, cwd: process.cwd() };
  const empty = !existsSync(ws) || readdirSync(ws).every((n) => n === '.DS_Store');
  if (empty) {
    const r = initWorkspace(ws, opts);
    console.log(`[runner] 新建工作区 ${r.workspace}（模板 ${r.pluginVersion}）`);
    return r.workspace;
  }
  if (!existsSync(join(ws, MARKER))) fatal(`${ws} 不是空目录，也不是 video-core 工作区（没有 ${MARKER}）。换一个空目录，或指向已有的工作区。`);
  const r = upgradeWorkspace(ws, opts);
  const changed = r.report['新增'].length + r.report['更新'].length + r.report['删除'].length;
  if (changed || r.previousVersion !== r.pluginVersion) console.log(`[runner] 工作区模板 ${r.previousVersion ?? '未知'} → ${r.pluginVersion}，改了 ${changed} 个文件`);
  const skipped = r.report['跳过（你改过）'];
  if (skipped.length) console.log(`[runner] 你改过、没覆盖的文件：${skipped.join('、')}（要用模板版本覆盖：vc workspace upgrade --force）`);
  return ws;
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // 打不开就算了，链接已经打印出来
  }
}

const dir = process.argv[2] || process.env.VC_WORKSPACE?.trim();
if (!dir) fatal('没指定工作区。用法：node src/main.ts <工作区目录>（没有会新建），或设 VC_WORKSPACE');

let config: Config;
try {
  config = configFromEnv(process.env, prepareWorkspace(dir));
} catch (err) {
  fatal(`配置不对：${errorText(err)}`);
}

let runner: Runner;
try {
  runner = createRunner(config);
} catch (err) {
  // 比如客户库 .video-core/vc.db 的版本比这个 runner 新
  fatal(`启动失败：${errorText(err)}`);
}
try {
  const copied = ensureBuiltinPreviews(config.workspace, toolEnv(config));
  if (copied.length) console.log(`[runner] 放好内置风格预览图：${copied.join('、')}`);
} catch (err) {
  console.error(`[runner] 复制内置风格预览图失败：${errorText(err)}`);
}
let port: number;
try {
  port = await runner.listen();
} catch (err) {
  fatal(`监听 ${config.host}:${config.port} 失败：${errorText(err)}`);
}
const model = config.model ? `模型 ${config.model.model || '缺省'}@${config.model.baseUrl || '官方'}` : '用本机 Claude Code 的登录';
console.log(
  `[runner] ${config.version} 监听 ${config.host}:${port}，工作区 ${config.workspace}，权限模式 ${config.permissionMode}，${model}` +
    (config.webDist ? `，托管前端 ${config.webDist}` : '，没有前端构建（先在 apps/web 下 npm run build）'),
);
const url = `http://127.0.0.1:${port}/?token=${encodeURIComponent(config.token)}`;
console.log(`[runner] 在浏览器里打开：${url}`);
if (config.webDist && process.env.VC_NO_OPEN !== '1') openBrowser(url);

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (closing) process.exit(1);
    closing = true;
    console.log(`[runner] 收到 ${signal}，停止`);
    setTimeout(() => process.exit(0), 5000).unref();
    void runner.close().then(
      () => process.exit(0),
      () => process.exit(0),
    );
  });
}
