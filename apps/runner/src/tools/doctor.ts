// vc doctor：检查各环节要用的程序和转写模型，只查不装。改写自模板里的 scripts/doctor.py：
// 查本机的 ffmpeg、ffprobe（连同要用的编码器和滤镜）、whisper-cli、转写模型、vc-render、vc-studio、字体库、node；
// 不查 git、Python、Pillow、剪映。
//
//   vc doctor                    全部分组
//   vc doctor teardown           只查拆解（转写、抽帧）
//   vc doctor edit [CNT-XXXX]    剪辑前检查：每条内容第一次剪辑或渲染前跑；给了内容编号时再查 data/media/CNT-XXXX/ 下的专家工程（studio/）和老工程
//
// 输出和 doctor.py 一样：[分组] 下每项一行，OK／缺失（必需项）／注意（可选项）；所查分组缺必需项时退出码为 1。最后一行 JSON。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { findExecutable } from '../proc.ts';
import { findWorkspace } from '../vc/main.ts';
import { emitJson, guard, pyCompare, pyStrip, ToolError, usageError, type Io } from './cli.ts';

export const GROUPS = ['teardown', 'edit'] as const;
export type Group = (typeof GROUPS)[number];
const NODE_MIN = 22; // Remotion 4 要 node>=22
export const MODEL_DIR = 'data/media/whisper-models';

/** 拆解要用的 ffmpeg 滤镜和编码器（切镜打分、抽帧、联系表、静音检测、转写用的 16k 单声道 wav）。 */
export const TEARDOWN_FFMPEG = { filters: ['scale', 'select', 'metadata', 'drawbox', 'xstack', 'silencedetect'], encoders: ['mjpeg', 'pcm_s16le'] };
/** 粗剪出片要用的（按保留段选帧、改时间戳、逐段裁音频再拼接，H.264 + AAC）。 */
export const EDIT_FFMPEG = { filters: ['select', 'setpts', 'asplit', 'atrim', 'asetpts', 'concat'], encoders: ['libx264', 'aac'] };

export type Item = { required: boolean; name: string; ok: boolean; detail: string; hint: string };

export function item(required: boolean, name: string, ok: boolean, detail: string, hint = ''): Item {
  return { required, name, ok, detail, hint };
}

export type Ctx = { env: NodeJS.ProcessEnv; cwd: string };

/** 跑一下拿输出（stdout 为空就取 stderr），出错或超时返回空。 */
function runText(cmd: string, args: string[], ctx: Ctx, timeout = 15_000): string {
  const r = spawnSync(cmd, args, { env: ctx.env, cwd: ctx.cwd, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) return '';
  return pyStrip(r.stdout || r.stderr || '');
}

function firstLine(text: string): string {
  if (!text) return '';
  return [...text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)[0]].slice(0, 70).join('');
}

/** versionArgs 为 null 时只显示路径（有的工具没有干净的版本输出）。 */
export function tool(ctx: Ctx, required: boolean, name: string, hint: string, versionArgs: string[] | null = ['--version']): Item {
  const path = findExecutable(name, ctx.env);
  const detail = path ? (versionArgs ? firstLine(runText(path, versionArgs, ctx)) : path) : '';
  return item(required, name, Boolean(path), detail, hint);
}

/** ffmpeg -encoders／-filters 列出来的名字（第一列是标志：编码器 6 位，滤镜 2～3 位，看版本）。 */
function ffmpegNames(ffmpeg: string, flag: string, ctx: Ctx): Set<string> {
  const names = new Set<string>();
  for (const line of runText(ffmpeg, ['-hide_banner', flag], ctx).split('\n')) {
    const m = /^\s*[A-Z.|]{2,6}\s+(\S+)/.exec(line);
    if (m) names.add(m[1]);
  }
  return names;
}

export function ffmpegFeatures(ctx: Ctx, required: boolean, need: { filters: string[]; encoders: string[] }): Item {
  const name = 'ffmpeg 编码器和滤镜';
  const want = [...need.encoders, ...need.filters].join('、');
  const ffmpeg = findExecutable('ffmpeg', ctx.env);
  if (!ffmpeg) return item(required, name, false, '', `没有 ffmpeg，查不了（要 ${want}）`);
  const encoders = ffmpegNames(ffmpeg, '-encoders', ctx);
  const filters = ffmpegNames(ffmpeg, '-filters', ctx);
  const missing = [...need.encoders.filter((n) => !encoders.has(n)), ...need.filters.filter((n) => !filters.has(n))];
  return item(required, name, !missing.length, want, `这个 ffmpeg 缺 ${missing.join('、')}：换带齐的版本（官方静态版带齐了）`);
}

export function skillVersion(root: string, name: string): string | null {
  const path = join(root, '.agents/skills', name, 'SKILL.md');
  try {
    if (!statSync(path).isFile()) return null;
  } catch {
    return null;
  }
  const m = /^version:[ \t\n\v\f\r]*"?([^"\s]+)/m.exec(readFileSync(path, 'utf8'));
  return m ? m[1] : '';
}

/** 和 vc teardown 的查找顺序一致：环境变量 TEARDOWN_WHISPER_MODEL，再到工作区的 data/media/whisper-models/。 */
export function findModel(root: string | null, env: NodeJS.ProcessEnv): string | null {
  if (env.TEARDOWN_WHISPER_MODEL) return env.TEARDOWN_WHISPER_MODEL;
  if (!root) return null;
  let names: string[];
  try {
    names = readdirSync(join(root, MODEL_DIR));
  } catch {
    return null;
  }
  const models = names.filter((n) => /^ggml-.*\.bin$/s.test(n)).sort(pyCompare);
  return models.length ? join(root, MODEL_DIR, models[0]) : null;
}

function modelItem(root: string | null, ctx: Ctx): Item {
  const model = findModel(root, ctx.env);
  let detail = '';
  let ok = false;
  if (model) {
    try {
      const st = statSync(resolve(ctx.cwd, model));
      ok = st.isFile();
      if (ok) {
        const inside = root && isAbsolute(model) && !relative(root, model).startsWith('..') ? relative(root, model) : model;
        detail = `${inside}（${Math.floor(st.size / 2 ** 20)} MB）`;
      }
    } catch {
      ok = false;
    }
  }
  const hint = model
    ? `找不到 ${model}；按 video-core 的 README 下载转写模型`
    : `没有转写模型：按 video-core 的 README 下载 ggml-large-v3-turbo-q5_0.bin，设 TEARDOWN_WHISPER_MODEL 指向它，或放进工作区的 ${MODEL_DIR}/`;
  return item(false, 'whisper 模型', ok, detail, hint);
}

export function nodeItem(ctx: Ctx): Item {
  const path = findExecutable('node', ctx.env);
  const version = path ? runText(path, ['--version'], ctx) : '';
  const m = /^v(\d+)/.exec(version);
  const ok = Boolean(m) && Number(m![1]) >= NODE_MIN;
  return item(true, 'node', ok, version, `需要 Node ${NODE_MIN} 以上（建议 24）：用 brew install node 或 nvm 安装`);
}

export function teardownItems(root: string | null, ctx: Ctx): Item[] {
  return [
    tool(ctx, true, 'ffmpeg', '没有 ffmpeg：macOS 用 brew install ffmpeg 装（见 video-core 的 README）', ['-version']),
    tool(ctx, true, 'ffprobe', '没有 ffprobe：它和 ffmpeg 一起装（brew install ffmpeg）', ['-version']),
    ffmpegFeatures(ctx, true, TEARDOWN_FFMPEG),
    tool(ctx, false, 'whisper-cli', '没有 whisper-cli：macOS 用 brew install whisper-cpp 装；没有它只抽帧不转写', null),
    modelItem(root, ctx),
  ];
}

export function editItems(root: string | null, ctx: Ctx, content: string | null = null): Item[] {
  const items = [
    nodeItem(ctx),
    tool(ctx, true, 'ffmpeg', '没有 ffmpeg：macOS 用 brew install ffmpeg 装（见 video-core 的 README）', ['-version']),
    tool(ctx, true, 'ffprobe', '没有 ffprobe：它和 ffmpeg 一起装（brew install ffmpeg）', ['-version']),
    ffmpegFeatures(ctx, true, EDIT_FFMPEG),
    tool(
      ctx,
      true,
      'vc-render',
      '快速模式出成片和封面要用；vc-render 在 video-core 仓库的 packages/remotion-kit/bin 下，工作台启动时会加进 PATH，终端里用时自己加',
      null,
    ),
    tool(
      ctx,
      false,
      'vc-studio',
      '专家模式（视频工作台）要用，快速模式不用；vc-studio 在 video-core 仓库的 packages/remotion-kit/bin 下，工作台启动时会加进 PATH',
      null,
    ),
    fontsItem(ctx),
  ];
  if (content) {
    if (!root) throw new ToolError(`查 ${content} 的 Remotion 工程要在工作区里跑（设 VC_WORKSPACE，或 cd 进工作区）`);
    items.push(...project(root, content, ctx));
  }
  return items;
}

/** 字体库：vc-render --list-fonts 里每款的 available（字体文件在不在）。缺了渲染时退回系统字体，不算必需。 */
export function fontsItem(ctx: Ctx): Item {
  const name = '字体库';
  const bin = findExecutable('vc-render', ctx.env);
  if (!bin) return item(false, name, false, '', '没有 vc-render，查不了字体库');
  const r = spawnSync(bin, ['--list-fonts'], { env: ctx.env, cwd: ctx.cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  let fonts: { id?: unknown; available?: unknown }[] | null = null;
  if (!r.error && r.status === 0) {
    try {
      const last = JSON.parse(pyStrip(r.stdout || '').split('\n').at(-1) || 'null');
      if (Array.isArray(last)) fonts = last;
    } catch {
      fonts = null;
    }
  }
  if (!fonts) return item(false, name, false, '', `vc-render --list-fonts 没跑成${r.stderr ? `：${firstLine(pyStrip(r.stderr))}` : ''}（vc-render 太旧就更新 video-core 仓库）`);
  const missing = fonts.filter((f) => !f.available).map((f) => String(f.id));
  return item(
    false,
    name,
    fonts.length > 0 && !missing.length,
    `${fonts.length} 款都在`,
    fonts.length ? `缺字体文件：${missing.join('、')}（渲染时退回系统字体；在 video-core 仓库的 packages/remotion-kit 下跑 npm run fonts 下载）` : '字体库是空的',
  );
}

/**
 * data/media/<CNT>/ 下的工程：专家模式的工程在 studio/（vc-studio new 建，用底座，不装依赖），要 PATH 上有 vc-studio 才能出片；
 * 以前自己装依赖的老 Remotion 工程（remotion/ 之类，带 package.json）提示用 vc-studio adopt 改成用底座，不再 npm ci、npx remotion。
 * 快速模式的视频不用工程。
 */
export function project(root: string, content: string, ctx: Ctx | null = null): Item[] {
  const baseDir = join(root, 'data/media', content);
  let subdirs: string[] = [];
  try {
    subdirs = readdirSync(baseDir);
  } catch {
    subdirs = [];
  }
  const legacy = subdirs
    .filter((d) => {
      if (d === 'studio') return false;
      const pkg = join(baseDir, d, 'package.json');
      try {
        return statSync(join(baseDir, d)).isDirectory() && existsSync(pkg) && readFileSync(pkg).toString('utf8').includes('remotion');
      } catch {
        return false;
      }
    })
    .sort(pyCompare)
    .map((d) => relative(root, join(baseDir, d)).split('\\').join('/'));
  const studio = existsSync(join(baseDir, 'studio', 'project.json'));
  const items: Item[] = [];
  if (studio) {
    const bin = ctx ? findExecutable('vc-studio', ctx.env) : null;
    items.push(
      item(
        true,
        `${content} 专家工程`,
        !ctx || Boolean(bin),
        `data/media/${content}/studio/（vc-studio check ${content} 查规矩和打包）`,
        'PATH 上没有 vc-studio，专家工程出不了片；它在 video-core 仓库的 packages/remotion-kit/bin 下，工作台启动时会加进 PATH',
      ),
    );
  }
  for (const name of legacy) {
    items.push(
      studio
        ? item(false, `${name} 老工程`, true, `已经有专家工程 data/media/${content}/studio/，这个老工程不再用`)
        : item(false, `${name} 老工程`, false, '', `自己装依赖的老工程：用 vc-studio adopt ${content} 改成用底座（搬进 data/media/${content}/studio/），不要 npm ci、npx remotion`),
    );
  }
  if (!items.length) {
    items.push(
      item(
        false,
        `${content} 工程`,
        false,
        '',
        `还没有；快速模式不用工程（vc-render 按 data/media/${content}/edit/props.json 出片），要专家模式用 vc-studio new ${content} --from props（建在 data/media/${content}/studio/，不装依赖）`,
      ),
    );
  }
  return items;
}

export type Checks = { teardown: (root: string | null, ctx: Ctx) => Item[]; edit: (root: string | null, ctx: Ctx, content: string | null) => Item[] };
export const CHECKS: Checks = { teardown: teardownItems, edit: editItems };

export function run(args: string[], io: Io, checks: Checks = CHECKS): Promise<number> {
  return guard(io, () => {
    if (args.some((a) => a.startsWith('--'))) throw usageError(`不认识的参数 ${args.find((a) => a.startsWith('--'))}（用法：vc doctor [teardown|edit] [CNT-XXXX]）`);
    let [group, content] = args;
    if (args.length > 2) throw usageError(`多余的参数：${args.slice(2).join(' ')}`);
    if (group && /^CNT-/i.test(group) && content === undefined) [group, content] = ['edit', group];
    group = group ?? 'all';
    if (group !== 'all' && !GROUPS.includes(group as Group)) throw usageError(`分组只能是 teardown 或 edit（不给就全查）：${group}`);
    const ctx: Ctx = { env: io.env, cwd: io.cwd };
    let root: string | null;
    try {
      root = findWorkspace(io.cwd, io.env);
    } catch {
      root = null;
    }
    const groups: Group[] = group === 'all' ? [...GROUPS] : [group as Group];
    const cnt = content ? content.toUpperCase() : null;
    const result: Record<string, Item[]> = {};
    let missing = false;
    for (const g of groups) {
      const items = g === 'edit' ? checks.edit(root, ctx, cnt) : checks.teardown(root, ctx);
      result[g] = items;
      io.out(`[${g}]\n`);
      for (const it of items) {
        const mark = it.ok ? 'OK' : it.required ? '缺失' : '注意';
        io.out(`  ${mark.padEnd(4)} ${it.name}  ${it.ok ? it.detail : it.hint}\n`);
        missing ||= it.required && !it.ok;
      }
    }
    if (missing) io.out('\n有必需项缺失：先补环境再开工。\n');
    emitJson(io, { ok: !missing, workspace: root, groups: result });
    return missing ? 1 : 0;
  });
}
