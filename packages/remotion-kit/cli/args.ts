// vc-render 的命令行参数。
import {parseArgs} from 'node:util';
import {TEMPLATES, type TemplateId} from '../src/schema.ts';

export const USAGE = `用法：
  vc-render --props <props.json> --assets <目录> --out <成片.mp4> [--cover <封面.jpg>]   渲染成片（和封面）
  vc-render --still --props <props.json> --assets <目录> --at-ms <毫秒> --out <帧.jpg|png>  出这份参数某一刻的一帧
  vc-render --preview --style <编号> --out <预览.jpg> [--frame <图片或视频> --at-ms <毫秒>] [--layout avatar|split]
                                            出一张风格预览图（--layout 出头像版式、上下分屏版式的样子）
  vc-render --check-style <风格.json>       校验客户模板文件
  vc-render --print-style <编号>            打印完整风格（内置或 STY-XXXX 合并后的结果）
  vc-render --print-style-schema            打印风格的 JSON Schema（每个字段的说明和取值范围）
  vc-render --print-props-schema [--template <片型>]  打印 props.json 的 JSON Schema（片型 talking-head（缺省）、quote-cards、data-cards）
  vc-render --list-fonts                    字体库：[{id, name, use, license, available}]
  vc-render --font-sheet --out <样张.jpg|png>  出一张字体样张（每款字体的名字和样例）
  vc-render --prepare                       打 bundle、准备浏览器、生成内置风格预览图（构建镜像时预热）

风格编号：clean、knowledge、variety、business，或 STY-XXXX（读 $VC_WORKSPACE/operations/styles/<编号>.json）。
成功时 stdout 最后一行是 JSON；失败退出码非 0（参数不对是 2，其余是 1），原因写在 stderr。
环境变量：
  VC_BROWSER_EXECUTABLE  Chrome／Chromium 路径；不给就从 npmmirror 下 Chrome Headless Shell
  VC_CHROME_MODE         headless-shell | chrome-for-testing；缺省按浏览器文件名判断
  VC_RENDER_CACHE        bundle 和浏览器的缓存目录（只读也行，要先 --prepare），缺省 <包目录>/.cache
  VC_RENDER_CACHE_READONLY  只读缓存目录（事先用 --prepare 备好的），先查它，从不往里写
  VC_RENDER_CONCURRENCY  同时渲染的帧数，缺省由 Remotion 按 CPU 决定
  VC_WORKSPACE           工作区根目录（读客户模板；有 .video-core/ 时记用量），缺省当前目录`;

export type RenderArgs = {kind: 'render'; props: string; assets: string; out: string; cover: string | undefined; verbose: boolean};
export type PreviewLayout = 'full' | 'avatar' | 'split';
export type PreviewArgs = {
  kind: 'preview';
  style: string;
  out: string;
  frame: string | undefined;
  atMs: number | undefined;
  layout: PreviewLayout;
  verbose: boolean;
};

export type StillArgs = {kind: 'still'; props: string; assets: string; atMs: number; out: string; verbose: boolean};

export type CliArgs =
  | RenderArgs
  | StillArgs
  | PreviewArgs
  | {kind: 'check-style'; file: string}
  | {kind: 'print-style'; ref: string}
  | {kind: 'print-style-schema'}
  | {kind: 'print-props-schema'; template: TemplateId}
  | {kind: 'list-fonts'}
  | {kind: 'font-sheet'; out: string; verbose: boolean}
  | {kind: 'prepare'; verbose: boolean}
  | {kind: 'help'};

const IMAGE_OUT = /\.(jpe?g|png)$/i;

export class UsageError extends Error {}

export const parseCliArgs = (argv: string[]): CliArgs => {
  let values;
  try {
    ({values} = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        props: {type: 'string'},
        assets: {type: 'string'},
        out: {type: 'string'},
        cover: {type: 'string'},
        preview: {type: 'boolean'},
        style: {type: 'string'},
        frame: {type: 'string'},
        'at-ms': {type: 'string'},
        layout: {type: 'string'},
        'check-style': {type: 'string'},
        'print-style': {type: 'string'},
        'print-style-schema': {type: 'boolean'},
        'print-props-schema': {type: 'boolean'},
        template: {type: 'string'},
        'list-fonts': {type: 'boolean'},
        'font-sheet': {type: 'boolean'},
        still: {type: 'boolean'},
        prepare: {type: 'boolean'},
        verbose: {type: 'boolean'},
        help: {type: 'boolean', short: 'h'},
      },
    }));
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  if (values.help) return {kind: 'help'};
  const modes = (
    ['preview', 'still', 'check-style', 'print-style', 'print-style-schema', 'print-props-schema', 'list-fonts', 'font-sheet', 'prepare'] as const
  ).filter(
    (key) => values[key] !== undefined && values[key] !== false,
  );
  if (modes.length > 1) throw new UsageError(`这几个不能一起用：${modes.map((m) => `--${m}`).join('、')}`);
  const verbose = Boolean(values.verbose);

  if (values['check-style'] !== undefined) return {kind: 'check-style', file: values['check-style']};
  if (values['print-style'] !== undefined) return {kind: 'print-style', ref: values['print-style']};
  if (values['print-style-schema']) return {kind: 'print-style-schema'};
  if (values.template !== undefined && !values['print-props-schema']) {
    throw new UsageError('--template 只用于 --print-props-schema；成片的片型写在 props.json 的 template 里');
  }
  if (values['print-props-schema']) {
    const template = (values.template ?? 'talking-head') as TemplateId;
    if (!TEMPLATES.includes(template)) throw new UsageError(`--template 要是 ${TEMPLATES.join('、')} 之一：${values.template}`);
    return {kind: 'print-props-schema', template};
  }
  if (values['list-fonts']) return {kind: 'list-fonts'};
  if (values['font-sheet']) {
    if (!values.out) throw new UsageError('--font-sheet 缺少参数：--out');
    if (!IMAGE_OUT.test(values.out)) throw new UsageError('--out 要是 .jpg 或 .png 文件');
    return {kind: 'font-sheet', out: values.out, verbose};
  }
  if (values.prepare) return {kind: 'prepare', verbose};

  if (values.still) {
    const missing = (['props', 'assets', 'at-ms', 'out'] as const).filter((key) => values[key] === undefined);
    if (missing.length) throw new UsageError(`--still 缺少参数：${missing.map((key) => `--${key}`).join('、')}`);
    if (!IMAGE_OUT.test(values.out!)) throw new UsageError('--out 要是 .jpg 或 .png 文件');
    const atMs = Number(values['at-ms']);
    if (!Number.isFinite(atMs) || atMs < 0) throw new UsageError(`--at-ms 要是不小于 0 的毫秒数：${values['at-ms']}`);
    if (values.cover || values.style || values.frame || values.layout !== undefined) {
      throw new UsageError('--still 只要 --props、--assets、--at-ms、--out');
    }
    return {kind: 'still', props: values.props!, assets: values.assets!, atMs, out: values.out!, verbose};
  }

  if (values.preview) {
    const missing = (['style', 'out'] as const).filter((key) => !values[key]);
    if (missing.length) throw new UsageError(`--preview 缺少参数：${missing.map((key) => `--${key}`).join('、')}`);
    if (!/\.jpe?g$/i.test(values.out!)) throw new UsageError('--out 要是 .jpg 文件');
    let atMs: number | undefined;
    if (values['at-ms'] !== undefined) {
      if (!values.frame) throw new UsageError('--at-ms 要和 --frame 一起用');
      atMs = Number(values['at-ms']);
      if (!Number.isFinite(atMs) || atMs < 0) throw new UsageError(`--at-ms 要是不小于 0 的毫秒数：${values['at-ms']}`);
    }
    const layout = (values.layout ?? 'full') as PreviewLayout;
    if (!['full', 'avatar', 'split'].includes(layout)) throw new UsageError(`--layout 要是 avatar 或 split：${values.layout}`);
    return {kind: 'preview', style: values.style!, out: values.out!, frame: values.frame, atMs, layout, verbose};
  }

  if (values.style || values.frame || values['at-ms'] !== undefined || values.layout !== undefined) {
    throw new UsageError('--style、--frame、--at-ms、--layout 只用于 --preview；成片的风格写在 props.json 的 style 里，版式写在 layouts 里');
  }
  const missing = (['props', 'assets', 'out'] as const).filter((key) => !values[key]);
  if (missing.length) {
    throw new UsageError(`缺少参数：${missing.map((key) => `--${key}`).join('、')}`);
  }
  if (!/\.mp4$/i.test(values.out!)) throw new UsageError('--out 要是 .mp4 文件');
  if (values.cover && !/\.jpe?g$/i.test(values.cover)) throw new UsageError('--cover 要是 .jpg 文件');
  return {kind: 'render', props: values.props!, assets: values.assets!, out: values.out!, cover: values.cover, verbose};
};
