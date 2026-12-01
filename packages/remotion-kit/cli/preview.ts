// 风格预览图：StylePreview 组合出一张 1080×1920 的 JPEG。底图是 --frame 给的图片或视频的一帧，
// 没给就用包里的示意底图 assets/sample-frame.svg。--layout avatar|split 出头像版式、上下分屏版式的样子。
import {renderStill, selectComposition} from '@remotion/renderer';
import {mkdir, rename, rm, stat} from 'node:fs/promises';
import path from 'node:path';
import {assetKind, joinAssetUrl} from '../src/lib/assets.ts';
import {PKG_ROOT} from './cache.ts';
import {startAssetServer} from './server.ts';
import type {PreviewLayout} from './args.ts';
import type {Session} from './session.ts';
import type {ResolvedStyle} from './styles.ts';

export const SAMPLE_FRAME = path.join(PKG_ROOT, 'assets', 'sample-frame.svg');

export class PreviewError extends Error {}

export const renderPreview = async (
  session: Session,
  options: {style: ResolvedStyle; out: string; frame?: string | undefined; atMs?: number | undefined; layout?: PreviewLayout},
): Promise<string> => {
  const framePath = path.resolve(options.frame ?? SAMPLE_FRAME);
  const kind = assetKind(framePath);
  if (kind !== 'image' && kind !== 'video') throw new PreviewError(`--frame 要是图片（jpg、png、webp……）或视频（mp4、mov、webm……）：${framePath}`);
  const info = await stat(framePath).catch(() => null);
  if (!info?.isFile()) throw new PreviewError(`找不到底图 ${framePath}`);

  const out = path.resolve(options.out);
  await mkdir(path.dirname(out), {recursive: true});
  const tmp = path.join(path.dirname(out), `.${path.basename(out, path.extname(out))}.rendering-${process.pid}${path.extname(out)}`);
  const server = await startAssetServer(path.dirname(framePath));
  try {
    const inputProps = {
      style: options.style.id,
      styleSpec: options.style.spec,
      frameUrl: joinAssetUrl(server.url, path.basename(framePath)),
      frameKind: kind,
      atMs: options.atMs,
      layout: options.layout ?? 'full',
    };
    const composition = await selectComposition({...session.common, id: 'StylePreview', inputProps});
    await renderStill({...session.common, composition, inputProps, output: tmp, imageFormat: 'jpeg', jpegQuality: 90, overwrite: true});
    await rename(tmp, out);
    return out;
  } catch (error) {
    await rm(tmp, {force: true});
    throw error;
  } finally {
    await server.close();
  }
};
