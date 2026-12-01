// 浏览器：VC_BROWSER_EXECUTABLE 给了就用它（容器里是 Debian 的 chromium）；
// 没给就把本平台的 Chrome Headless Shell 从 npmmirror 下到缓存目录。Remotion 自带的下载走 Google／remotion.media，国内不通。
import {execFile} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {access, constants, mkdir, rename, rm, stat} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {findCached, writableCacheDir} from './cache.ts';

// 和 @remotion/renderer 4.0.539 的 TESTED_VERSION 一致；升级 Remotion 时一起改
export const CHROME_VERSION = '157.0.8080.0';
const MIRROR = 'https://registry.npmmirror.com/-/binary/chrome-for-testing';

export type ChromeMode = 'headless-shell' | 'chrome-for-testing';

export type BrowserChoice = {executable: string; chromeMode: ChromeMode; source: 'env' | 'cache' | 'download'};

export const chromePlatform = (platform = process.platform, arch = process.arch): string => {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  if (platform === 'linux') return arch === 'arm64' ? 'linux-arm64' : 'linux64';
  if (platform === 'win32') return 'win64';
  throw new Error(`不支持的平台 ${platform}/${arch}，用 VC_BROWSER_EXECUTABLE 指定浏览器`);
};

// 完整版 Chrome／Chromium 已经去掉了旧版 headless，要用 chrome-for-testing 模式（--headless=new）
export const guessChromeMode = (executable: string): ChromeMode =>
  /headless[-_]shell/i.test(path.basename(executable)) ? 'headless-shell' : 'chrome-for-testing';

const parseMode = (value: string | undefined): ChromeMode | null => {
  if (!value) return null;
  if (value === 'headless-shell' || value === 'chrome-for-testing') return value;
  throw new Error(`VC_CHROME_MODE 只能是 headless-shell 或 chrome-for-testing，现在是 ${value}`);
};

const isExecutable = async (file: string) => {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
};

const download = async (url: string, file: string, log: (message: string) => void) => {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`下载失败 ${url}：HTTP ${response.status}`);
  const total = Number(response.headers.get('content-length')) || 0;
  let received = 0;
  let lastStep = -1;
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
  body.on('data', (chunk: Buffer) => {
    received += chunk.length;
    const step = total ? Math.floor((received / total) * 4) : -1;
    if (step > lastStep) {
      lastStep = step;
      log(`下载浏览器 ${Math.round((received / total) * 100)}%（${(total / 1048576).toFixed(0)} MB）`);
    }
  });
  await pipeline(body, createWriteStream(file));
};

// target 的意思同 ensureBundle
export const resolveBrowser = async (log: (message: string) => void, target?: string): Promise<BrowserChoice> => {
  const fromEnv = process.env.VC_BROWSER_EXECUTABLE;
  const modeFromEnv = parseMode(process.env.VC_CHROME_MODE);
  if (fromEnv) {
    if (!(await isExecutable(fromEnv))) throw new Error(`VC_BROWSER_EXECUTABLE 不是可执行文件：${fromEnv}`);
    return {executable: fromEnv, chromeMode: modeFromEnv ?? guessChromeMode(fromEnv), source: 'env'};
  }

  const platform = chromePlatform();
  const binary = platform === 'win64' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
  const relExecutable = path.join('chrome-headless-shell', CHROME_VERSION, platform, `chrome-headless-shell-${platform}`, binary);
  const cached = await findCached(relExecutable, isExecutable, target);
  if (cached) return {executable: cached, chromeMode: 'headless-shell', source: 'cache'};
  const cacheDir = target ?? (await writableCacheDir());
  const root = path.join(cacheDir, 'chrome-headless-shell', CHROME_VERSION, platform);
  const executable = path.join(cacheDir, relExecutable);

  const url = `${MIRROR}/${CHROME_VERSION}/${platform}/chrome-headless-shell-${platform}.zip`;
  log(`没有浏览器，从 npmmirror 下 Chrome Headless Shell ${CHROME_VERSION}（${platform}）…`);
  const tmp = `${root}.tmp-${process.pid}-${Date.now()}`;
  await mkdir(tmp, {recursive: true});
  try {
    const zip = path.join(tmp, 'download.zip');
    await download(url, zip, log);
    try {
      await promisify(execFile)('unzip', ['-q', '-o', zip, '-d', tmp]);
    } catch (error) {
      throw new Error(`解压失败（需要 unzip 命令）：${(error as Error).message}`);
    }
    await rm(zip);
    await rm(root, {recursive: true, force: true});
    await rename(tmp, root);
  } catch (error) {
    await rm(tmp, {recursive: true, force: true});
    if (await isExecutable(executable)) return {executable, chromeMode: 'headless-shell', source: 'cache'};
    throw error;
  }
  if (!(await isExecutable(executable))) throw new Error(`解压后找不到 ${executable}`);
  return {executable, chromeMode: 'headless-shell', source: 'download'};
};
