// 一次渲染会话：准备好 bundle 和浏览器，开一个浏览器给成片、封面、预览共用；再起一个字体文件的本地服务，
// 地址通过 envVariables（VC_KIT_FONTS）交给页面（vc-render 的 bundle 不打字体文件）。
import {openBrowser, type BrowserLog, type ChromeMode, type LogLevel} from '@remotion/renderer';
import {resolveBrowser} from './browser.ts';
import {ensureBundle} from './bundle.ts';
import {startFontServer} from './fonts.ts';

export type Session = {
  serveUrl: string;
  common: {
    serveUrl: string;
    puppeteerInstance: Awaited<ReturnType<typeof openBrowser>>;
    browserExecutable: string;
    chromeMode: ChromeMode;
    logLevel: LogLevel;
    onBrowserLog: (entry: BrowserLog) => void;
    timeoutInMilliseconds: number;
    envVariables: Record<string, string>;
  };
  close: () => Promise<void>;
};

// target：只用、只写这个缓存目录（--prepare 预热时用）
export const openSession = async (log: (message: string) => void, verbose: boolean, target?: string): Promise<Session> => {
  const [serveUrl, browser] = await Promise.all([ensureBundle(log, target), resolveBrowser(log, target)]);
  if (verbose) log(`bundle ${serveUrl}；浏览器 ${browser.executable}（${browser.chromeMode}）`);
  const logLevel: LogLevel = verbose ? 'info' : 'error';
  const chrome = await openBrowser('chrome', {browserExecutable: browser.executable, chromeMode: browser.chromeMode, logLevel});
  const fonts = await startFontServer();
  return {
    serveUrl,
    common: {
      serveUrl,
      puppeteerInstance: chrome,
      browserExecutable: browser.executable,
      chromeMode: browser.chromeMode,
      logLevel,
      onBrowserLog: (entry) => {
        if (verbose || entry.type === 'error') log(`[浏览器 ${entry.type}] ${entry.text}`);
      },
      timeoutInMilliseconds: 120_000,
      envVariables: fonts.env,
    },
    close: async () => {
      await chrome.close({silent: true}).catch(() => {});
      await fonts.close();
    },
  };
};
