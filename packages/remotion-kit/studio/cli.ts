// vc-studio：专家模式的工程命令（docs/mvp.md“专家模式：vc-studio 工程”）。在工作区根目录跑，或设 VC_WORKSPACE。
// 结果是 stdout 的最后一行 JSON（open 是第一行），提示写 stderr，失败退出码非 0（参数不对 2，其余 1）。见 README.md。
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {workspaceRoot} from '../cli/styles.ts';
import {adopt} from './adopt.ts';
import {reportProblems, runCheck} from './check.ts';
import {elementDocs, formatElementDocs} from './elements.ts';
import {blankScenes, expandProps, readProps, rootSource, themeForStyle} from './expand.ts';
import {openStudio} from './open.ts';
import {
  StudioError,
  ensureBridgeImport,
  ensureLinks,
  exists,
  indexSource,
  loadProject,
  newProjectJson,
  prepareProject,
  projectPaths,
  writeJson,
  type Paths,
} from './project.ts';
import {render, still} from './render.ts';
import {listVersions, parseVersion, restore, snapshot} from './versions.ts';

export const USAGE = `用法（在工作区根目录跑，或设 VC_WORKSPACE）：
  vc-studio new <CNT> [--from props] [--force] [--style <风格>]
                                      建专家工程 data/media/<CNT>/studio/；--from props 把 edit/props.json 展开成场景和元件调用
  vc-studio adopt <CNT>               老工程 data/media/<CNT>/remotion/ 改成用底座（搬到 studio/）
  vc-studio check <CNT>               规矩检查加打包一遍；不通过退出码 1，stderr 每行“文件:行 问题”
  vc-studio open <CNT> [--port <端口>] 起 Studio，常驻；页面能打开时 stdout 第一行 {url, port}
  vc-studio still <CNT> --frame <帧> --out <png|jpg> [--composition <合成>]
  vc-studio render <CNT> --out <mp4> [--cover <jpg>]
  vc-studio snapshot <CNT>            有改动就存一版到 .versions/：{version, changed}
  vc-studio versions <CNT>            [{version, at, files}]
  vc-studio restore <CNT> <版本>      回到某一版（先把现在的存一版）
  vc-studio elements [--json]         底座元件清单：名字、用途、属性（类型、缺省值、中文说明）

成功时结果是 stdout 最后一行 JSON；失败退出码非 0（参数不对是 2，其余是 1），原因写在 stderr。
环境变量：VC_WORKSPACE（工作区根目录）、VC_RENDER_CACHE／VC_RENDER_CACHE_READONLY（和 vc-render 共用的缓存）、
  VC_BROWSER_EXECUTABLE（浏览器）、REMOTION_VC_BRIDGE_URL／REMOTION_VC_BRIDGE_TOKEN／REMOTION_VC_PROJECT（open 时的桥接）`;

class UsageError extends Error {}

const log = (message: string) => process.stderr.write(`vc-studio：${message}\n`);
const output = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');

const rel = (p: Paths, file: string) => path.relative(p.workspace, file).split(path.sep).join('/');

type Parsed = {command: string; cnt: string; rest: string[]; values: Record<string, string | boolean | undefined>};

const parse = (argv: string[]): Parsed => {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        from: {type: 'string'},
        force: {type: 'boolean'},
        style: {type: 'string'},
        port: {type: 'string'},
        frame: {type: 'string'},
        out: {type: 'string'},
        cover: {type: 'string'},
        composition: {type: 'string'},
        verbose: {type: 'boolean'},
        'no-bundle': {type: 'boolean'},
        json: {type: 'boolean'},
        help: {type: 'boolean', short: 'h'},
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const [command = 'help', cnt = '', ...rest] = parsed.positionals;
  return {command: parsed.values.help ? 'help' : command, cnt, rest, values: parsed.values};
};

const requireCnt = (args: Parsed) => {
  if (!args.cnt) throw new UsageError(`${args.command} 要写视频编号，如 vc-studio ${args.command} CNT-0008`);
  return projectPaths(args.cnt);
};

const numberArg = (value: string | boolean | undefined, name: string, min = 0) => {
  if (value === undefined || value === true || value === false) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`${name} 要是不小于 ${min} 的整数：${value}`);
  return n;
};

// ---------- new ----------

const newProject = async (p: Paths, args: Parsed) => {
  const from = (args.values.from as string | undefined) ?? 'blank';
  if (from !== 'props' && from !== 'blank') throw new UsageError(`--from 只能是 props：${from}`);
  if (!(await exists(p.content))) await mkdir(p.content, {recursive: true});
  if (await exists(p.project)) {
    if (!args.values.force) throw new StudioError(`已经有专家工程 ${rel(p, p.project)}；要重建加 --force（会先把现在的存一版到 .versions/）`);
    if (await exists(p.src)) {
      const saved = await snapshot(p);
      log(`重建前把现在的工程存成了第 ${saved.version} 版`);
    }
    for (const name of ['src', 'theme.json', 'project.json']) await rm(path.join(p.project, name), {recursive: true, force: true});
  }
  await mkdir(path.join(p.src, 'scenes'), {recursive: true});
  await mkdir(path.join(p.src, 'elements'), {recursive: true});
  await mkdir(path.join(p.project, 'assets'), {recursive: true});
  const propsFile = path.join(p.content, 'edit', 'props.json');
  let theme;
  let root: string;
  let scenes: Record<string, string>;
  let elements = 0;
  if (from === 'props') {
    const props = await readProps(propsFile);
    if (args.values.style) props.style = args.values.style as string;
    const expansion = await expandProps({props, editDir: path.dirname(propsFile), projectDir: p.project, workspace: p.workspace});
    for (const warning of expansion.warnings) log(`注意：${warning}`);
    theme = expansion.theme;
    root = expansion.root;
    scenes = expansion.scenes;
    elements = expansion.elements;
  } else {
    let styleRef = args.values.style as string | undefined;
    let title = '标题';
    if (!styleRef && (await exists(propsFile))) {
      const props = JSON.parse(await readFile(propsFile, 'utf8')) as {style?: string; title?: string};
      styleRef = props.style;
      title = props.title ?? title;
    }
    theme = (await themeForStyle(styleRef, p.workspace)).file;
    root = rootSource(300, false);
    scenes = blankScenes(title);
  }
  await writeJson(p.theme, theme);
  await writeJson(p.projectJson, await newProjectJson(from === 'props' ? 'props' : 'blank', 'Main'));
  await writeFile(path.join(p.src, 'index.ts'), indexSource());
  await writeFile(path.join(p.src, 'Root.tsx'), root);
  for (const [name, source] of Object.entries(scenes)) await writeFile(path.join(p.src, 'scenes', name), source);
  await writeFile(path.join(p.src, 'elements', '.keep'), '');
  await ensureLinks(p.project);
  const saved = await snapshot(p);
  log(`建好了 ${rel(p, p.project)}（${from === 'props' ? `从 edit/props.json 展开，${elements} 个元件` : '空白工程'}，主题 ${theme.name}，基于 ${theme.base}）`);
  return {project: rel(p, p.project), from, composition: 'Main', theme: rel(p, p.theme), elements, version: saved.version};
};

// ---------- 其余命令 ----------

const main = async () => {
  const args = parse(process.argv.slice(2));
  const verbose = Boolean(args.values.verbose);
  switch (args.command) {
    case 'help':
      process.stdout.write(USAGE + '\n');
      return;
    case 'new': {
      output(await newProject(requireCnt(args), args));
      return;
    }
    case 'elements': {
      const docs = await elementDocs();
      if (args.values.json) output(docs);
      else process.stdout.write(formatElementDocs(docs) + '\n');
      return;
    }
    case 'adopt': {
      output(await adopt(requireCnt(args), log));
      return;
    }
    case 'check': {
      const p = requireCnt(args);
      const project = await prepareProject(p, log);
      const problems = await runCheck(p, project, log, {bundle: !args.values['no-bundle']});
      reportProblems(problems, (line) => process.stderr.write(`${line}\n`));
      const errors = problems.filter((x) => !x.hint);
      if (errors.length) {
        output({ok: false, problems: errors.length, hints: problems.length - errors.length});
        process.exitCode = 1;
        return;
      }
      output({ok: true, ...(problems.length ? {hints: problems.length} : {})});
      return;
    }
    case 'open': {
      const p = requireCnt(args);
      await prepareProject(p, log);
      await openStudio(p, {port: numberArg(args.values.port, '--port', 1), verbose}, log);
      // 常驻：Studio 停了或收到信号才退出（见 open.ts）
      await new Promise(() => {});
      return;
    }
    case 'still': {
      const p = requireCnt(args);
      const frame = numberArg(args.values.frame, '--frame');
      if (frame === undefined) throw new UsageError('still 要 --frame <帧>');
      const out = args.values.out as string | undefined;
      if (!out || !/\.(png|jpe?g)$/i.test(out)) throw new UsageError('still 要 --out <png 或 jpg>');
      const project = await prepareProject(p, log);
      output(await still(p, project, {frame, out, composition: args.values.composition as string | undefined, verbose}, log));
      return;
    }
    case 'render': {
      const p = requireCnt(args);
      const out = args.values.out as string | undefined;
      if (!out || !/\.mp4$/i.test(out)) throw new UsageError('render 要 --out <mp4>');
      const cover = args.values.cover as string | undefined;
      if (cover && !/\.jpe?g$/i.test(cover)) throw new UsageError('--cover 要是 .jpg');
      const project = await prepareProject(p, log);
      output(await render(p, project, {out, cover, verbose}, log));
      return;
    }
    case 'snapshot': {
      const p = requireCnt(args);
      await loadProject(p);
      output(await snapshot(p));
      return;
    }
    case 'versions': {
      const p = requireCnt(args);
      await loadProject(p);
      output(await listVersions(p));
      return;
    }
    case 'restore': {
      const p = requireCnt(args);
      await loadProject(p);
      const version = args.rest[0];
      if (!version) throw new UsageError('restore 要写版本号，如 vc-studio restore CNT-0008 3');
      const result = await restore(p, parseVersion(version));
      await ensureBridgeImport(p.src).catch(() => false);
      output(result);
      return;
    }
    default:
      throw new UsageError(`不认识的命令：${args.command}`);
  }
};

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
  () => {
    if (process.argv[2] !== 'open') flushAndExit(process.exitCode === 1 ? 1 : 0);
  },
  (error: unknown) => {
    if (error instanceof UsageError) {
      log(error.message);
      process.stderr.write(USAGE + '\n');
      flushAndExit(2);
      return;
    }
    const known = error instanceof StudioError;
    log(`失败：${known ? (error as Error).message : ((error as Error)?.stack ?? String(error))}`);
    flushAndExit(1);
  },
);
