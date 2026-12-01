// 专家工程出一帧、出成片：bundle 见 bundle.ts；浏览器（Chrome Headless Shell）和缓存目录和 vc-render 共用（cli/browser.ts、cli/cache.ts）；
// 素材由本地只读素材服务给（根是 data/media/<CNT>/，地址经环境变量 REMOTION_VC_ASSETS 交给页面）。
import {makeCancelSignal, openBrowser, renderMedia, renderStill, selectComposition, type ChromeMode, type LogLevel} from '@remotion/renderer';
import {mkdir, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {resolveBrowser} from '../cli/browser.ts';
import {startAssetServer} from '../cli/server.ts';
import {recordUsage} from '../cli/usage.ts';
import {ensureProjectBundle} from './bundle.ts';
import {StudioError, type Paths, type ProjectJson} from './project.ts';

type Log = (message: string) => void;

export const studioEnv = (p: Paths, assetsUrl: string): Record<string, string> => ({
  REMOTION_VC_ASSETS: assetsUrl,
  REMOTION_VC_STUDIO_DIR: path.basename(p.project),
});

const tempPath = (file: string) =>
  path.join(path.dirname(file), `.${path.basename(file, path.extname(file))}.rendering-${process.pid}${path.extname(file)}`);

type Session = {
  common: {
    serveUrl: string;
    puppeteerInstance: Awaited<ReturnType<typeof openBrowser>>;
    browserExecutable: string;
    chromeMode: ChromeMode;
    logLevel: LogLevel;
    envVariables: Record<string, string>;
    timeoutInMilliseconds: number;
    onBrowserLog: (entry: {type: string; text: string}) => void;
  };
  close: () => Promise<void>;
};

const openSession = async (p: Paths, log: Log, verbose: boolean): Promise<Session> => {
  const [serveUrl, browser] = await Promise.all([ensureProjectBundle(p, log), resolveBrowser(log)]);
  const server = await startAssetServer(p.content);
  const logLevel: LogLevel = verbose ? 'info' : 'error';
  const chrome = await openBrowser('chrome', {browserExecutable: browser.executable, chromeMode: browser.chromeMode, logLevel});
  return {
    common: {
      serveUrl,
      puppeteerInstance: chrome,
      browserExecutable: browser.executable,
      chromeMode: browser.chromeMode,
      logLevel,
      envVariables: studioEnv(p, server.url),
      timeoutInMilliseconds: 120_000,
      onBrowserLog: (entry) => {
        if (verbose || entry.type === 'error') log(`[浏览器 ${entry.type}] ${entry.text}`);
      },
    },
    close: async () => {
      await chrome.close({silent: true}).catch(() => {});
      await server.close();
    },
  };
};

const pickComposition = async (session: Session, id: string) => {
  try {
    return await selectComposition({...session.common, id, inputProps: {}});
  } catch (error) {
    const message = (error as Error).message;
    if (/Could not find composition/i.test(message)) throw new StudioError(`工程里没有合成 ${id}（Root.tsx 里注册的 id）`);
    throw error;
  }
};

export const still = async (
  p: Paths,
  project: ProjectJson,
  opts: {frame: number; out: string; composition?: string | undefined; verbose: boolean},
  log: Log,
) => {
  const out = path.resolve(opts.out);
  await mkdir(path.dirname(out), {recursive: true});
  const session = await openSession(p, log, opts.verbose);
  try {
    const id = opts.composition ?? project.composition;
    const composition = await pickComposition(session, id);
    if (opts.frame < 0 || opts.frame >= composition.durationInFrames) {
      throw new StudioError(`--frame 超出范围：合成 ${id} 只有 ${composition.durationInFrames} 帧（0–${composition.durationInFrames - 1}）`);
    }
    const tmp = tempPath(out);
    const format = /\.jpe?g$/i.test(out) ? 'jpeg' : 'png';
    await renderStill({...session.common, composition, inputProps: {}, frame: opts.frame, output: tmp, imageFormat: format, ...(format === 'jpeg' ? {jpegQuality: 92} : {}), overwrite: true});
    await rename(tmp, out);
    return {out, frame: opts.frame, composition: id};
  } finally {
    await session.close();
  }
};

export const render = async (
  p: Paths,
  project: ProjectJson,
  opts: {out: string; cover?: string | undefined; verbose: boolean},
  log: Log,
) => {
  const started = Date.now();
  const out = path.resolve(opts.out);
  const cover = opts.cover ? path.resolve(opts.cover) : undefined;
  await mkdir(path.dirname(out), {recursive: true});
  if (cover) await mkdir(path.dirname(cover), {recursive: true});
  const tmpOut = tempPath(out);
  const tmpCover = cover ? tempPath(cover) : undefined;
  const {cancelSignal, cancel} = makeCancelSignal();
  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
    log('收到中断，停止渲染…');
    cancel();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const concurrency = process.env.VC_RENDER_CONCURRENCY ? Number(process.env.VC_RENDER_CONCURRENCY) : null;
  const session = await openSession(p, log, opts.verbose);
  try {
    const composition = await pickComposition(session, project.composition);
    const seconds = composition.durationInFrames / composition.fps;
    log(`开始渲染 ${project.composition}：${composition.durationInFrames} 帧（${seconds.toFixed(2)} 秒）`);
    let lastStep = -1;
    await renderMedia({
      ...session.common,
      composition,
      inputProps: {},
      codec: 'h264',
      audioCodec: 'aac',
      pixelFormat: 'yuv420p',
      colorSpace: 'bt709',
      crf: 18,
      enforceAudioTrack: true,
      outputLocation: tmpOut,
      overwrite: true,
      concurrency,
      cancelSignal,
      onProgress: ({progress}) => {
        const step = Math.floor(progress * 10);
        if (step > lastStep) {
          lastStep = step;
          log(`渲染 ${Math.round(progress * 100)}%`);
        }
      },
    });
    await rename(tmpOut, out);
    if (cover && tmpCover) {
      // 工程里注册了 Cover 合成就出它，没有就取成片第 1 秒那一帧
      const coverComposition = await pickComposition(session, 'Cover').catch(() => null);
      await renderStill({
        ...session.common,
        composition: coverComposition ?? composition,
        inputProps: {},
        frame: coverComposition ? 0 : Math.min(composition.fps, composition.durationInFrames - 1),
        output: tmpCover,
        imageFormat: 'jpeg',
        jpegQuality: 92,
        overwrite: true,
        cancelSignal,
      });
      await rename(tmpCover, cover);
    }
    const elapsed = Date.now() - started;
    const usageFile = await recordUsage({seconds: Math.round(seconds * 100) / 100, durationMs: elapsed});
    log(`完成，用时 ${(elapsed / 1000).toFixed(1)} 秒${usageFile ? `，用量已记到 ${usageFile}` : ''}`);
    const result: Record<string, unknown> = {out, durationMs: Math.round(seconds * 1000), frames: composition.durationInFrames};
    if (cover) result.cover = cover;
    return result;
  } catch (error) {
    await rm(tmpOut, {force: true});
    if (tmpCover) await rm(tmpCover, {force: true});
    if (interrupted) throw new StudioError('渲染被中断');
    throw error;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await session.close();
  }
};
