// vc-studio adopt <CNT>：老工程 data/media/<CNT>/remotion/（各自装了 node_modules、写了 theme.ts 的自建工程）改成用底座：
//   1. 删掉它自己的 node_modules（换成指向底座的链接），整个目录搬到 data/media/<CNT>/studio/；
//   2. @fontsource、lxgw-wenkai-webfont 这些字体包的 import 换成底座字体库（studio/legacy-fonts.ts，按老代码里的字体名注册）；
//   3. theme.ts 里的强调色、标题和正文字体搬进 theme.json（底子取这条视频现在的风格，没有就看 theme.ts 里提到的 STY，再没有用 clean）；
//   4. 入口最前面接 Studio 桥接；写 project.json（from: adopt，legacy 记下搬来时就有的源码文件）；
//   5. 报出写死的字体、颜色（“文件:行 提示：…”），老代码不强求改，check 里也只当提示。
import {execFile} from 'node:child_process';
import {readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {parseStyleFile} from '../src/style.ts';
import {FONT_IDS} from '../elements/catalog.ts';
import type {ThemeFile} from '../elements/theme.tsx';
import {listFiles} from './bundle.ts';
import {checkFile, reportProblems, type Problem} from './check.ts';
import {themeForStyle} from './expand.ts';
import {LEGACY_FAMILIES} from './legacy-fonts.ts';
import {BRIDGE_IMPORT, KIT_ALIAS, StudioError, ensureLinks, exists, newProjectJson, writeJson, type Paths, type ProjectJson} from './project.ts';
import {snapshot} from './versions.ts';

const run = promisify(execFile);

// 字体包 → 它注册的字体名
const FONT_PACKAGES: Record<string, string> = {
  '@fontsource/noto-sans-sc': 'Noto Sans SC',
  '@fontsource/noto-serif-sc': 'Noto Serif SC',
  '@fontsource/zcool-kuaile': 'ZCOOL KuaiLe',
  '@fontsource/zcool-qingke-huangyou': 'ZCOOL QingKe HuangYou',
  '@fontsource/zcool-xiaowei': 'ZCOOL XiaoWei',
  '@fontsource/ma-shan-zheng': 'Ma Shan Zheng',
  'lxgw-wenkai-webfont': 'LXGW WenKai',
  'lxgw-wenkai-screen-webfont': 'LXGW WenKai Screen',
};

const FONT_IMPORT = /^\s*import\s+['"]((?:@fontsource\/[^'"/]+)|lxgw-wenkai(?:-screen)?-webfont)(?:\/[^'"]*)?['"];?\s*$/;

// 系统字体名也认一下（老代码的退回字体）
const SYSTEM_FAMILIES: Record<string, (typeof FONT_IDS)[number]> = {
  'PingFang SC': 'sans',
  'Hiragino Sans GB': 'sans',
  'Microsoft YaHei': 'sans',
  'Songti SC': 'serif',
  STSong: 'serif',
};

export const familyToFontId = (stack: string): string | null => {
  for (const raw of stack.split(',')) {
    const family = raw.trim().replace(/^["']|["']$/g, '');
    const id = LEGACY_FAMILIES[family] ?? SYSTEM_FAMILIES[family];
    if (id) return id;
    if (/^(sans-serif|system-ui)$/i.test(family)) return 'sans';
    if (/^serif$/i.test(family)) return 'serif';
  }
  return null;
};

type Literal = {name: string; value: string} | {name: string; colors: Record<string, string>};

// theme.ts 里导出的字符串常量和配色对象（只认字面量，不执行代码）
export const readLegacyTheme = (code: string) => {
  const consts: Record<string, string> = {};
  const colors: Record<string, string> = {};
  const literals: Literal[] = [];
  const decl = /export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*/g;
  let match: RegExpExecArray | null;
  while ((match = decl.exec(code))) {
    const name = match[1]!;
    const rest = code.slice(match.index + match[0].length);
    const str = /^(['"`])((?:\\.|(?!\1).)*)\1/.exec(rest);
    if (str) {
      consts[name] = str[2]!;
      literals.push({name, value: str[2]!});
      continue;
    }
    if (rest.startsWith('{')) {
      let depth = 0;
      let end = 0;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '{') depth++;
        else if (rest[i] === '}' && --depth === 0) {
          end = i;
          break;
        }
      }
      const body = rest.slice(1, end);
      const found: Record<string, string> = {};
      for (const m of body.matchAll(/(?:^|[,{\s])([A-Za-z_$][\w$]*)\s*:\s*['"](#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})['"]/g)) {
        found[m[1]!] ??= m[2]!;
        colors[m[1]!] ??= m[2]!;
      }
      if (Object.keys(found).length) literals.push({name, colors: found});
    }
  }
  const pick = (keys: string[]) => {
    for (const key of keys) {
      const hit = Object.keys(colors).find((k) => k.toLowerCase() === key);
      if (hit) return colors[hit];
    }
    return undefined;
  };
  const font = (names: string[]) => {
    for (const name of names) if (consts[name]) return familyToFontId(consts[name]!);
    return null;
  };
  return {
    accent: pick(['accent', 'primary', 'main', 'brand', 'mint', 'theme']),
    accent2: pick(['accent2', 'secondary', 'orange', 'yolk', 'highlight']),
    title: font(['DISPLAY', 'TITLE_FONT', 'TITLE', 'HEADING', 'FONT']),
    body: font(['TEXT', 'BODY_FONT', 'BODY', 'FONT']),
    styleRef: /STY-\d{4,}/.exec(code)?.[0],
    literals,
  };
};

const dirSize = async (dir: string): Promise<number> => {
  try {
    const {stdout} = await run('du', ['-sk', dir]);
    return Number(stdout.split(/\s/)[0]) * 1024;
  } catch {
    return 0;
  }
};

export const adopt = async (p: Paths, log: (message: string) => void) => {
  if (!(await exists(path.join(p.legacy, 'package.json'))) || !(await exists(path.join(p.legacy, 'src')))) {
    throw new StudioError(`没有老工程：${path.relative(p.workspace, p.legacy)}（要有 package.json 和 src/）`);
  }
  if (await exists(p.project)) throw new StudioError(`已经有专家工程 ${path.relative(p.workspace, p.project)}，不能再 adopt`);
  if (!(await exists(path.join(p.legacy, 'src', 'index.ts')))) throw new StudioError(`老工程没有入口 src/index.ts`);

  // 1. 删依赖，搬目录
  const ownModules = path.join(p.legacy, 'node_modules');
  let removedBytes = 0;
  const info = await stat(ownModules).catch(() => null);
  if (info) {
    removedBytes = info.isDirectory() ? await dirSize(ownModules) : 0;
    await rm(ownModules, {recursive: true, force: true});
    log(`删掉了老工程自己的 node_modules（${(removedBytes / 1048576).toFixed(0)} MB）`);
  }
  await rename(p.legacy, p.project);

  // 2. 字体包换成底座字体库
  const files = (await listFiles(p.src)).filter((f) => /\.(tsx?|jsx?)$/.test(f));
  const fonts: {file: string; from: string[]; families: string[]}[] = [];
  for (const file of files) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    const removed: string[] = [];
    const families: string[] = [];
    let first = -1;
    const kept = lines.filter((line, index) => {
      const m = FONT_IMPORT.exec(line);
      if (!m || !FONT_PACKAGES[m[1]!]) return true;
      removed.push(m[1]!);
      if (!families.includes(FONT_PACKAGES[m[1]!]!)) families.push(FONT_PACKAGES[m[1]!]!);
      if (first < 0) first = index;
      return false;
    });
    if (!removed.length) continue;
    const at = lines.slice(0, first).filter((line) => !FONT_IMPORT.test(line)).length;
    kept.splice(
      at,
      0,
      '// vc-studio adopt：字体包换成底座字体库（按原来的字体名注册，老代码里的 font-family 不用改）',
      `import {loadLegacyFonts} from '${KIT_ALIAS}/studio/legacy-fonts.ts';`,
      `loadLegacyFonts(${JSON.stringify(families)});`,
    );
    await writeFile(file, kept.join('\n'));
    fonts.push({file: path.relative(p.project, file), from: [...new Set(removed)], families});
  }

  // 3. theme.ts → theme.json
  const themeTs = path.join(p.src, 'theme.ts');
  const legacyTheme = (await exists(themeTs)) ? readLegacyTheme(await readFile(themeTs, 'utf8')) : null;
  const propsFile = path.join(p.content, 'edit', 'props.json');
  let styleRef: string | undefined;
  if (await exists(propsFile)) styleRef = ((JSON.parse(await readFile(propsFile, 'utf8')) as {style?: string}).style) ?? undefined;
  if (!styleRef && legacyTheme?.styleRef && (await exists(path.join(p.workspace, 'operations', 'styles', `${legacyTheme.styleRef}.json`)))) {
    styleRef = legacyTheme.styleRef;
  }
  const base = await themeForStyle(styleRef, p.workspace);
  const overrides = structuredClone(base.file.overrides ?? {}) as Record<string, Record<string, unknown>>;
  const moved: string[] = [];
  if (legacyTheme?.accent) {
    overrides.colors = {...overrides.colors, accent: legacyTheme.accent.toUpperCase()};
    moved.push(`colors.accent=${legacyTheme.accent}`);
  }
  if (legacyTheme?.accent2) {
    overrides.colors = {...overrides.colors, accent2: legacyTheme.accent2.toUpperCase()};
    moved.push(`colors.accent2=${legacyTheme.accent2}`);
  }
  if (legacyTheme?.title) {
    overrides.fonts = {...overrides.fonts, title: legacyTheme.title};
    moved.push(`fonts.title=${legacyTheme.title}`);
  }
  if (legacyTheme?.body) {
    overrides.fonts = {...overrides.fonts, body: legacyTheme.body};
    moved.push(`fonts.body=${legacyTheme.body}`);
  }
  let theme: ThemeFile = {name: `${path.basename(p.content)} 的主题（从老工程搬来）`, base: base.file.base, overrides};
  const checked = parseStyleFile(theme);
  if (!checked.ok) {
    log(`theme.ts 搬过来的值不合风格 schema，只用底子：${checked.errors.join('；')}`);
    theme = {...theme, overrides: base.file.overrides ?? {}};
  }
  await writeJson(p.theme, theme);

  // 4. 入口、project.json、链接
  const entry = path.join(p.src, 'index.ts');
  const old = (await readFile(entry, 'utf8'))
    .split('\n')
    .filter((line) => line.trim() !== BRIDGE_IMPORT)
    .join('\n');
  await writeFile(
    entry,
    [
      '// vc-studio adopt：最前面接 Studio 桥接（只在 vc-studio open 起的 Studio 里生效），再登记主题（theme.json，给用到的底座元件）；下面是老工程原来的入口。',
      BRIDGE_IMPORT,
      `import {setProjectTheme} from '${KIT_ALIAS}/elements';`,
      "import theme from '../theme.json';",
      old.trimEnd(),
      '',
      'setProjectTheme(theme);',
      '',
    ].join('\n'),
  );
  const rootFile = (await readdir(p.src)).find((name) => /^Root\.(tsx|jsx|ts)$/.test(name));
  const rootCode = rootFile ? await readFile(path.join(p.src, rootFile), 'utf8') : '';
  const composition = /<Composition[^>]*\bid=["']([^"']+)["']/.exec(rootCode)?.[1] ?? 'Main';
  const legacy = files.map((f) => path.relative(p.project, f).split(path.sep).join('/')).filter((f) => f !== 'src/index.ts');
  const project: ProjectJson & {legacy: string[]} = {...(await newProjectJson('adopt', composition)), legacy};
  await writeJson(p.projectJson, project);
  await ensureLinks(p.project);

  // 5. 报出写死的字体、颜色和用不了的包
  const problems: Problem[] = [];
  for (const file of files) problems.push(...(await checkFile(p, file, project)));
  const hints = problems.filter((x) => x.hint);
  const errors = problems.filter((x) => !x.hint && !x.message.startsWith('\0'));
  reportProblems([...errors, ...hints], (line) => process.stderr.write(`${line}\n`));
  const saved = await snapshot(p);
  log(
    `搬好了 ${path.relative(p.workspace, p.project)}：主题 ${theme.base}${moved.length ? `（theme.ts 搬来 ${moved.join('、')}）` : ''}；` +
      `写死的字体、颜色 ${hints.length} 处（老代码不强求改，新写的场景、元件要守规矩）${errors.length ? `；还有 ${errors.length} 个问题要改，见上面` : ''}`,
  );
  return {
    project: path.relative(p.workspace, p.project),
    composition,
    theme: {name: theme.name, base: theme.base, overrides: theme.overrides},
    removed: {nodeModulesBytes: removedBytes},
    fonts,
    hardcoded: hints.length,
    problems: errors.length,
    version: saved.version,
  };
};
