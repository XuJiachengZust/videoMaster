// vc-render：按 props.json 出 1080×1920、30fps、H.264 + AAC 的成片（片型 talking-head 口播包装、quote-cards 原文摘录卡、
// data-cards 数据卡片），可选再出一张封面；也能出某一刻的一帧、风格预览图、字体样张，校验和打印风格、打印 props 的 JSON Schema。
// 进度和提示写 stderr；stdout 只有最后一行 JSON。见 ../README.md。
import {makeCancelSignal, renderMedia, renderStill, selectComposition} from '@remotion/renderer';
import {access, constants, mkdir, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {FONT_IDS} from '../src/font-catalog.ts';
import {COMPOSITIONS, TEMPLATE_NAMES, propsJsonSchema} from '../src/schema.ts';
import {BUILTIN_STYLE_IDS, styleJsonSchema} from '../src/style.ts';
import {USAGE, UsageError, parseCliArgs, type PreviewArgs, type RenderArgs, type StillArgs} from './args.ts';
import {PKG_ROOT, readonlyCacheDir, writableCacheDir} from './cache.ts';
import {listFonts, missingFonts, warnMissingFonts} from './fonts.ts';
import {JobError, loadJob, type Job} from './job.ts';
import {PreviewError, renderPreview} from './preview.ts';
import {startAssetServer} from './server.ts';
import {openSession} from './session.ts';
import {StyleError, loadStyleFile, resolveStyle} from './styles.ts';
import {recordUsage} from './usage.ts';

const log = (message: string) => process.stderr.write(`vc-render：${message}\n`);
const output = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');

const tempPath = (file: string) =>
  path.join(path.dirname(file), `.${path.basename(file, path.extname(file))}.rendering-${process.pid}${path.extname(file)}`);

const describeJob = (job: Job, frames: number, seconds: number) => {
  const what =
    job.template === 'talking-head' ? `字幕 ${job.captionCount} 个词` : `${TEMPLATE_NAMES[job.template]} ${(job.props as {cards: unknown[]}).cards.length} 张`;
  return `${frames} 帧（${seconds.toFixed(2)} 秒），风格 ${job.style.id}（${job.style.name}），${what}`;
};

const render = async (args: RenderArgs) => {
  const started = Date.now();
  const job = await loadJob(args.props, args.assets);
  for (const warning of job.warnings) log(`注意：${warning}`);
  await warnMissingFonts(job.fonts, log);
  const ids = COMPOSITIONS[job.template];

  const out = path.resolve(args.out);
  const cover = args.cover ? path.resolve(args.cover) : undefined;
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

  const session = await openSession(log, args.verbose);
  const server = await startAssetServer(job.assetsDir);
  try {
    const inputProps = {...job.props, assetsBaseUrl: server.url, styleSpec: job.style.spec};
    const common = {...session.common, inputProps};
    const composition = await selectComposition({...common, id: ids.main});
    const seconds = composition.durationInFrames / composition.fps;
    log(`开始渲染：${describeJob(job, composition.durationInFrames, seconds)}`);
    let lastStep = -1;
    await renderMedia({
      ...common,
      composition,
      codec: 'h264',
      audioCodec: 'aac',
      pixelFormat: 'yuv420p',
      // 标成 BT.709、tv range；缺省会沿用截图的 full range（yuvj420p），有的播放器会偏色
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
      const coverComposition = await selectComposition({...common, id: ids.cover});
      await renderStill({
        ...common,
        composition: coverComposition,
        output: tmpCover,
        imageFormat: 'jpeg',
        jpegQuality: 92,
        overwrite: true,
        cancelSignal,
      });
      await rename(tmpCover, cover);
    }

    const elapsed = Date.now() - started;
    const durationMs = Math.round(seconds * 1000);
    const usageFile = await recordUsage({seconds: Math.round(seconds * 100) / 100, durationMs: elapsed});
    log(`完成，用时 ${(elapsed / 1000).toFixed(1)} 秒${usageFile ? `，用量已记到 ${usageFile}` : ''}`);
    const result: Record<string, unknown> = {out, durationMs, frames: composition.durationInFrames};
    if (cover) result.cover = cover;
    output(result);
  } catch (error) {
    await rm(tmpOut, {force: true});
    if (tmpCover) await rm(tmpCover, {force: true});
    if (interrupted) throw new Error('渲染被中断');
    throw error;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await session.close();
    await server.close();
  }
};

// 出这份参数在某一时刻的一帧（自查、给客户看、挑封面）
const still = async (args: StillArgs) => {
  const job = await loadJob(args.props, args.assets);
  for (const warning of job.warnings) log(`注意：${warning}`);
  await warnMissingFonts(job.fonts, log);
  const out = path.resolve(args.out);
  await mkdir(path.dirname(out), {recursive: true});
  const tmp = tempPath(out);
  const session = await openSession(log, args.verbose);
  const server = await startAssetServer(job.assetsDir);
  try {
    const inputProps = {...job.props, assetsBaseUrl: server.url, styleSpec: job.style.spec};
    const common = {...session.common, inputProps};
    const composition = await selectComposition({...common, id: COMPOSITIONS[job.template].main});
    const frame = Math.min(composition.durationInFrames - 1, Math.max(0, Math.round((args.atMs / 1000) * composition.fps)));
    const png = /\.png$/i.test(out);
    await renderStill({...common, composition, frame, output: tmp, imageFormat: png ? 'png' : 'jpeg', jpegQuality: png ? undefined : 92, overwrite: true});
    await rename(tmp, out);
    const atMs = Math.round((frame / composition.fps) * 1000);
    log(`第 ${frame} 帧（${(atMs / 1000).toFixed(2)} 秒）：${out}`);
    output({out, atMs, frame});
  } catch (error) {
    await rm(tmp, {force: true});
    throw error;
  } finally {
    await session.close();
    await server.close();
  }
};

// 字体样张：每款字体的名字和样例
const fontSheet = async (out: string, verbose: boolean) => {
  const missing = await missingFonts(FONT_IDS);
  if (missing.length) log(`注意：字体文件缺失（${missing.map((r) => `${r.id} ${r.name}`).join('、')}），样张里这几行是系统字体；在 ${PKG_ROOT} 跑 npm run fonts 下载`);
  const target = path.resolve(out);
  await mkdir(path.dirname(target), {recursive: true});
  const tmp = tempPath(target);
  const session = await openSession(log, verbose);
  try {
    const composition = await selectComposition({...session.common, id: 'FontSheet', inputProps: {}});
    const png = /\.png$/i.test(target);
    await renderStill({...session.common, composition, inputProps: {}, output: tmp, imageFormat: png ? 'png' : 'jpeg', jpegQuality: png ? undefined : 90, overwrite: true});
    await rename(tmp, target);
    log(`字体样张：${target}`);
    output({out: target, missing: missing.map((r) => r.id)});
  } catch (error) {
    await rm(tmp, {force: true});
    throw error;
  } finally {
    await session.close();
  }
};

const preview = async (args: PreviewArgs) => {
  const style = await resolveStyle(args.style);
  await warnMissingFonts([style.spec.fonts.title, style.spec.fonts.body, style.spec.fonts.label], log);
  const session = await openSession(log, args.verbose);
  try {
    const out = await renderPreview(session, {style, out: args.out, frame: args.frame, atMs: args.atMs, layout: args.layout});
    log(`风格 ${style.id}（${style.name}）的${args.layout === 'full' ? '' : args.layout === 'avatar' ? '头像版式' : '上下分屏版式'}预览图：${out}`);
    output({out, style: style.id, name: style.name, ...(args.layout === 'full' ? {} : {layout: args.layout})});
  } finally {
    await session.close();
  }
};

// 预热：打 bundle、准备浏览器，再把四种内置风格的预览图出到包里 previews/<编号>.jpg
const prepare = async (verbose: boolean) => {
  const target = await writableCacheDir();
  const session = await openSession(log, verbose, target);
  const previews: Record<string, string> = {};
  try {
    const dir = path.join(PKG_ROOT, 'previews');
    // 设了 VC_RENDER_CACHE_READONLY 是只读安装（.app 里），包里的东西不能动
    const writable =
      !readonlyCacheDir() &&
      (await mkdir(dir, {recursive: true})
        .then(() => access(dir, constants.W_OK))
        .then(
          () => true,
          () => false,
        ));
    if (!writable) {
      log(`注意：${dir} 不可写（或设了 VC_RENDER_CACHE_READONLY），跳过内置风格预览图`);
    } else {
      for (const id of BUILTIN_STYLE_IDS) {
        previews[id] = await renderPreview(session, {style: await resolveStyle(id), out: path.join(dir, `${id}.jpg`)});
      }
      log(`内置风格预览图：${dir}`);
    }
  } finally {
    await session.close();
  }
  log(`准备好了：bundle ${session.serveUrl}`);
  output({bundle: session.serveUrl, browser: session.common.browserExecutable, chromeMode: session.common.chromeMode, previews});
};

const main = async () => {
  const args = parseCliArgs(process.argv.slice(2));
  switch (args.kind) {
    case 'help':
      process.stdout.write(USAGE + '\n');
      return;
    case 'check-style': {
      const style = await loadStyleFile(path.resolve(args.file));
      log(`风格文件没问题：${style.name}（基于 ${style.base}）`);
      output({ok: true, name: style.name, base: style.base});
      return;
    }
    case 'print-style': {
      const {spec, ...meta} = await resolveStyle(args.ref);
      output({...meta, style: spec});
      return;
    }
    case 'print-style-schema':
      output(styleJsonSchema());
      return;
    case 'print-props-schema':
      output(propsJsonSchema(args.template));
      return;
    case 'list-fonts':
      output(await listFonts());
      return;
    case 'font-sheet':
      await fontSheet(args.out, args.verbose);
      return;
    case 'still':
      await still(args);
      return;
    case 'prepare':
      await prepare(args.verbose);
      return;
    case 'preview':
      await preview(args);
      return;
    case 'render':
      await render(args);
  }
};

// stdout、stderr 接的是管道时写入是异步的，直接 process.exit 会截掉还没写完的内容（大的 JSON 会被截断）
const flushAndExit = (code: number) => {
  let pending = 2;
  const done = () => {
    pending -= 1;
    if (pending === 0) process.exit(code);
  };
  process.stdout.write('', done);
  process.stderr.write('', done);
};

main().then(
  () => flushAndExit(0),
  (error: unknown) => {
    if (error instanceof UsageError) {
      log(error.message);
      process.stderr.write(USAGE + '\n');
      flushAndExit(2);
      return;
    }
    const known = error instanceof JobError || error instanceof StyleError || error instanceof PreviewError;
    const message = known ? (error as Error).message : (error as Error)?.stack || String(error);
    log(`失败：${message}`);
    flushAndExit(1);
  },
);
