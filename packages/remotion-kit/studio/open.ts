// vc-studio open：用底座里的 Remotion Studio（@remotion/cli 的 studio 命令，同一个进程里跑）起这条视频的专家工程。
// - 只监听 127.0.0.1（Studio 缺省监听所有网卡，这里改掉），端口用 --port 或从 3100 起找空的；
// - 素材由本进程起的只读素材服务给（根是 data/media/<CNT>/），地址经 REMOTION_VC_ASSETS 交给页面；
// - 桥接要的 REMOTION_VC_BRIDGE_URL、REMOTION_VC_BRIDGE_TOKEN、REMOTION_VC_PROJECT 由 runner 设好再起本命令，原样交给页面；
// - Studio 的输出都转到 stderr；页面打包好、能打开时 stdout 写第一行 {url, port}，然后常驻，收到 SIGTERM／SIGINT 就停；
//   stdin 是管道（runner 起它时留的）时，管道断了（EOF 或关掉，比如 runner 崩了）也停。Studio 跑在本进程里，进程退出就全停了。
// - Studio 不联网：检查 Remotion 新版本的请求换成直接返回当前版本。
// - 界面按本项目改过（studio/ui/）：清掉菜单、设置、出片、Jobs、Actions 和文档／编程助手／云服务的入口，配色字体换成 DESIGN.md 的；
//   只在这里接上，still、render 的打包不带。
import {fstatSync} from 'node:fs';
import {createRequire} from 'node:module';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writableCacheDir} from '../cli/cache.ts';
import {startAssetServer} from '../cli/server.ts';
import {KIT_ROOT, StudioError, ensureDir, type Paths} from './project.ts';
import {studioEnv} from './render.ts';
import {applyStudioUiConfig, studioUiWebpack} from './ui/index.ts';
import {kitWebpackOverride} from './webpack.ts';

const kitRequire = createRequire(path.join(KIT_ROOT, 'package.json'));
const EMPTY_CONFIG = fileURLToPath(new URL('./remotion.config.js', import.meta.url));

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

export const pickPort = async (wanted: number | undefined): Promise<number> => {
  if (wanted !== undefined) {
    if (!(await portFree(wanted))) throw new StudioError(`端口 ${wanted} 已经被占用`);
    return wanted;
  }
  for (let port = 3100; port < 3200; port++) if (await portFree(port)) return port;
  throw new StudioError('3100–3199 没有空端口，用 --port 指定一个');
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 页面和 bundle 都能取到才算起好（bundle 要等第一次打包完，webpack 的开发中间件会一直等到打好再回）
const waitReady = async (url: string, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const page = await fetch(url, {signal: AbortSignal.timeout(5000)});
      if (page.ok) {
        const bundle = await fetch(`${url}/bundle.js`, {signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now()))});
        if (bundle.ok) {
          await bundle.arrayBuffer();
          return;
        }
        lastError = `bundle.js HTTP ${bundle.status}`;
      } else {
        lastError = `HTTP ${page.status}`;
      }
    } catch (error) {
      lastError = (error as Error).message;
    }
    await sleep(300);
  }
  throw new StudioError(`Studio ${Math.round(timeoutMs / 1000)} 秒内没起来：${lastError}`);
};

export const openStudio = async (p: Paths, opts: {port?: number | undefined; verbose: boolean}, log: (message: string) => void) => {
  const port = await pickPort(opts.port);
  const assets = await startAssetServer(p.content);
  const env = studioEnv(p, assets.url);
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  process.env.BROWSER = 'none';
  if (!process.env.REMOTION_VC_PROJECT) process.env.REMOTION_VC_PROJECT = p.project;

  // Studio 的日志都去 stderr，stdout 只留给本命令的 JSON
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  const output = (value: unknown) => stdoutWrite(JSON.stringify(value) + '\n');

  // 只听本机；不查新版本（不联网）
  const renderer = kitRequire('@remotion/renderer') as {RenderInternals: {getPortConfig: (preferIpv4: boolean) => unknown}};
  renderer.RenderInternals.getPortConfig = () => ({host: '127.0.0.1', hostsToTry: ['127.0.0.1']});
  const studioServerDir = path.dirname(kitRequire.resolve('@remotion/studio-server/package.json'));
  const latest = createRequire(path.join(studioServerDir, 'package.json'))('./dist/get-latest-remotion-version.js') as {getLatestRemotionVersion: () => Promise<string>};
  const remotionVersion = (kitRequire('remotion/package.json') as {version: string}).version;
  latest.getLatestRemotionVersion = () => Promise.resolve(remotionVersion);

  // webpack 增量缓存放到 vc-render 的缓存目录（不写进工程，也不写进底座）
  const webpackCache = path.join(await writableCacheDir(), 'studio-webpack-dev');
  await ensureDir(webpackCache);
  const bundler = kitRequire('@remotion/bundler') as {
    BundlerInternals: {webpackConfig: (...args: unknown[]) => Promise<[string, Record<string, unknown>]>};
  };
  const original = bundler.BundlerInternals.webpackConfig;
  bundler.BundlerInternals.webpackConfig = async (...args: unknown[]) => {
    const [hash, config] = await original(...args);
    const cache = config.cache;
    return [hash, cache && typeof cache === 'object' ? {...config, cache: {...cache, cacheDirectory: webpackCache}} : config];
  };

  const cliMain = kitRequire.resolve('@remotion/cli');
  const cliBin = path.join(path.dirname(path.dirname(cliMain)), 'remotion-cli.js');
  process.chdir(p.project);
  // @remotion/cli 在加载时就读 process.argv
  process.argv = [process.execPath, cliBin, 'studio', 'src/index.ts', `--port=${port}`, '--no-open', `--config=${EMPTY_CONFIG}`, `--log=${opts.verbose ? 'verbose' : 'info'}`];
  const config = kitRequire('@remotion/cli/config') as {
    Config: Parameters<typeof applyStudioUiConfig>[0] & {overrideWebpackConfig: (fn: (c: unknown) => unknown) => void};
  };
  const kitOverride = kitWebpackOverride(p.project, {tags: true});
  config.Config.overrideWebpackConfig((c) => studioUiWebpack(kitOverride(c)));
  applyStudioUiConfig(config.Config);
  const {cli} = kitRequire('@remotion/cli') as {cli: () => Promise<void>};

  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    await assets.close().catch(() => {});
    process.exit(code);
  };
  process.once('SIGTERM', () => void stop(0));
  process.once('SIGINT', () => void stop(0));
  // 只认管道和套接字：终端、/dev/null 不算（/dev/null 一读就是 EOF）
  let stdin: ReturnType<typeof fstatSync> | null = null;
  try {
    stdin = fstatSync(0);
  } catch {
    // 没有 stdin
  }
  if (stdin?.isFIFO() || stdin?.isSocket()) {
    process.stdin.on('end', () => void stop(0));
    process.stdin.on('close', () => void stop(0));
    process.stdin.on('error', () => void stop(0));
    process.stdin.resume();
  }

  cli().then(
    () => void stop(0),
    (error: unknown) => {
      log(`Studio 停了：${(error as Error)?.message ?? error}`);
      void stop(1);
    },
  );

  const url = `http://127.0.0.1:${port}`;
  await waitReady(url, Number(process.env.VC_STUDIO_READY_TIMEOUT_MS || 180_000));
  output({url, port});
};
