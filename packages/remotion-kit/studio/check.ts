// vc-studio check：专家工程的规矩（docs/mvp.md“专家模式：vc-studio 工程”）加打包一遍。
//   - 场景（src/scenes/）和本片元件（src/elements/）里不出现字体名、颜色值、字号字面量；单个实例的覆盖只写在场景里调用处的 style 里；
//   - 字体只用字体库编号；素材路径相对工程、文件存在、不跑出这条视频的目录；不联网取资源；不 import 底座里没有的包；
//   - 场景里的值写具体值（字面量），不抽常量、不写算式、不用循环生成元件；
//   - 本片元件用 Interactive.withSchema（或底座的 defineElement）写，schema 每个字段有 default 和中文 description，样子从 useTheme() 取。
// 老工程（adopt 来的）不在场景、元件目录里的旧代码，写死的字体、颜色只当提示，不算不通过。
// 源码用 Remotion Studio 自带的 @babel/parser 解析（底座 node_modules 里就有），报“文件:行 问题”。
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {builtinModules} from 'node:module';
import path from 'node:path';
import {FONT_IDS} from '../elements/catalog.ts';
import {normalizeRelPath} from '../src/lib/assets.ts';
import {BundleFailed, ensureProjectBundle, listFiles} from './bundle.ts';
import {KIT_ALIAS, KIT_ROOT, exists, type Paths, type ProjectJson} from './project.ts';

export type Problem = {file: string; line: number; message: string; hint?: boolean};

type Node = {type: string; loc?: {start: {line: number}}; [key: string]: unknown};

const kitRequire = createRequire(path.join(KIT_ROOT, 'package.json'));

let parser: {parse: (code: string, options: Record<string, unknown>) => Node} | null = null;
const babel = () => {
  if (!parser) {
    const studioServer = path.dirname(kitRequire.resolve('@remotion/studio-server/package.json'));
    parser = createRequire(path.join(studioServer, 'package.json'))('@babel/parser') as typeof parser;
  }
  return parser!;
};

const FONT_NAME =
  /(PingFang|Hiragino|Heiti|Songti|STSong|STHeiti|Kaiti|YaHei|SimSun|SimHei|Noto ?Sans|Noto ?Serif|Source Han|思源|霞鹜|LXGW|ZCOOL|站酷|Ma Shan Zheng|Smiley|得意黑|Helvetica|Arial|Roboto|Inter\b|Menlo|Monaco|Consolas|SF Mono|Courier|Times New Roman|Georgia|sans-serif|serif\b|monospace|cursive|fantasy|system-ui)/i;
const COLOR_LITERAL = /(#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklch|oklab)\()/;
const COLOR_KEYS = new Set([
  'color', 'backgroundColor', 'background', 'borderColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderRightColor',
  'outlineColor', 'fill', 'stroke', 'stopColor', 'textShadow', 'boxShadow', 'WebkitTextStroke', 'textDecorationColor', 'caretColor',
]);
const THEME_COLOR = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})|accent|accent2|auto|transparent)$/;
const CSS_NAMED_COLOR = /^(black|white|red|green|blue|yellow|orange|purple|pink|gray|grey|brown|cyan|magenta|gold|silver|navy|teal|lime|maroon|olive)$/i;
const MEDIA_EXT = /\.(png|jpe?g|webp|avif|gif|bmp|svg|mp4|mov|m4v|webm|mkv|mp3|m4a|aac|wav|ogg|flac|json|srt|vtt|ttf|otf|woff2?)$/i;
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

const lineOf = (node: Node) => node.loc?.start.line ?? 0;

const walk = (node: unknown, visit: (node: Node, parents: Node[]) => void, parents: Node[] = []) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parents);
    return;
  }
  const n = node as Node;
  if (typeof n.type !== 'string') return;
  visit(n, parents);
  const next = [...parents, n];
  for (const [key, value] of Object.entries(n)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'leadingComments' || key === 'trailingComments' || key === 'extra') continue;
    if (value && typeof value === 'object') walk(value, visit, next);
  }
};

const stringValue = (node: Node | undefined): string | null => {
  if (!node) return null;
  if (node.type === 'StringLiteral') return node.value as string;
  if (node.type === 'TemplateLiteral' && (node.expressions as unknown[]).length === 0) {
    return ((node.quasis as {value: {cooked: string}}[])[0]?.value.cooked ?? '') as string;
  }
  return null;
};

const keyName = (prop: Node): string | null => {
  const key = prop.key as Node | undefined;
  if (!key || prop.computed) return null;
  if (key.type === 'Identifier') return key.name as string;
  if (key.type === 'StringLiteral') return key.value as string;
  return null;
};

// 字面量：数字（可带负号）、字符串、布尔、null、undefined、只含字面量的数组和对象、JSX
const isLiteral = (node: Node): boolean => {
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'JSXElement':
    case 'JSXFragment':
    case 'JSXText':
      return true;
    case 'TemplateLiteral':
      return (node.expressions as unknown[]).length === 0;
    case 'Identifier':
      return node.name === 'undefined';
    case 'UnaryExpression':
      return (node.operator === '-' || node.operator === '+') && (node.argument as Node).type === 'NumericLiteral';
    case 'ArrayExpression':
      return (node.elements as (Node | null)[]).every((el) => el === null || isLiteral(el));
    case 'ObjectExpression':
      return (node.properties as Node[]).every((prop) => prop.type === 'ObjectProperty' && !prop.computed && isLiteral(prop.value as Node));
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
      return isLiteral(node.expression as Node);
    default:
      return false;
  }
};

// JSX 标签名：<Card> → Card，<Interactive.Div> → Interactive.Div
const tagName = (name: Node | undefined): string => {
  if (!name) return '';
  if (name.type === 'JSXIdentifier') return name.name as string;
  if (name.type === 'JSXMemberExpression') return `${tagName(name.object as Node)}.${tagName(name.property as Node)}`;
  return '';
};

// 在不在场景里某个元件（大写开头的组件，不是 div 这类标签）调用处的 style={{…}} 里
const inCallSiteStyle = (parents: Node[]) =>
  parents.some((p, i) => {
    if (p.type !== 'JSXAttribute' || tagName(p.name as Node) !== 'style') return false;
    const opening = parents[i - 1];
    return opening?.type === 'JSXOpeningElement' && /^[A-Z]/.test(tagName(opening.name as Node));
  });

// 这些属性写的是给人看的字（名字、标题、出处……），里面出现“.png”之类不当素材路径查
const TEXT_KEYS = new Set(['name', 'label', 'title', 'text', 'caption', 'source', 'kicker', 'subtitle', 'heading', 'org', 'footnote', 'note', 'line1', 'line2', 'account', 'description']);

type Role = 'scene' | 'element' | 'other';

const roleOf = (rel: string): Role => (rel.startsWith('src/scenes/') ? 'scene' : rel.startsWith('src/elements/') ? 'element' : 'other');

const packageName = (spec: string) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!);

const kitPathExists = async (spec: string) => {
  const rel = spec.slice(KIT_ALIAS.length + 1);
  const base = path.join(KIT_ROOT, rel);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (await exists(candidate)) return true;
  }
  return false;
};

export const checkFile = async (p: Paths, file: string, project: ProjectJson): Promise<Problem[]> => {
  const rel = path.relative(p.project, file).split(path.sep).join('/');
  const role = roleOf(rel);
  // 老工程搬来时就有的源码（project.json 的 legacy）：写死的样式只当提示
  const legacy = project.from === 'adopt' && (project.legacy ? project.legacy.includes(rel) : role === 'other');
  const problems: Problem[] = [];
  const add = (node: Node | number, message: string, hint = false) =>
    problems.push({file: rel, line: typeof node === 'number' ? node : lineOf(node), message, ...(hint ? {hint: true} : {})});
  const style = (node: Node | number, message: string) => add(node, message, legacy);

  let ast: Node;
  const code = await readFile(file, 'utf8');
  try {
    ast = babel().parse(code, {sourceType: 'module', plugins: ['typescript', 'jsx'], errorRecovery: false});
  } catch (error) {
    const e = error as Error & {loc?: {line: number}};
    add(e.loc?.line ?? 0, `语法错误：${e.message.replace(/\s*\(\d+:\d+\)$/, '')}`);
    return problems;
  }

  const importSources: Node[] = [];
  let usesTheme = false;
  let definesElement = false;

  walk(ast, (node, parents) => {
    // ---- import ----
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) {
      importSources.push(node.source as Node);
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node;
      const first = (node.arguments as Node[])[0];
      if ((callee.type === 'Import' || (callee.type === 'Identifier' && callee.name === 'require')) && first && stringValue(first) !== null) {
        importSources.push(first);
      }
      if (callee.type === 'Identifier' && (callee.name === 'useTheme' || callee.name === 'useLook')) usesTheme = true;
      if (
        (callee.type === 'Identifier' && callee.name === 'defineElement') ||
        (callee.type === 'MemberExpression' && (callee.object as Node).type === 'Identifier' && (callee.object as Node).name === 'Interactive' &&
          ['withSchema', 'create'].includes(((callee.property as Node).name as string) ?? ''))
      ) {
        definesElement = true;
        if (role === 'element' && !legacy) checkSchemaArgument(node, add);
      }
    }

    // ---- 字符串：联网、素材、颜色、字体 ----
    const text = stringValue(node);
    const parent = parents.at(-1);
    const isModuleSource =
      (parent?.type === 'ImportDeclaration' || parent?.type === 'ExportNamedDeclaration' || parent?.type === 'ExportAllDeclaration') && parent.source === node;
    if (text !== null && !isModuleSource && !parents.some((x) => x.type === 'TSLiteralType' || x.type === 'TSImportType')) {
      const isImportCall = parent?.type === 'CallExpression' && (((parent.callee as Node).type === 'Import') || ((parent.callee as Node).name === 'require'));
      if (!isImportCall) {
        const ownerKey = parent?.type === 'JSXAttribute' ? tagName(parent.name as Node) : parent?.type === 'ObjectProperty' ? keyName(parent) : null;
        if (/^(https?:)?\/\/[^\s]/i.test(text.trim())) add(node, `不联网取资源：${text.slice(0, 60)}（素材放进工程 assets/）`);
        else if (MEDIA_EXT.test(text.trim()) && !(ownerKey && TEXT_KEYS.has(ownerKey))) problems.push(...checkAssetLiteral(p, rel, node, text.trim(), parents));
        if (role !== 'other' || legacy) {
          const allowed = role === 'scene' && inCallSiteStyle(parents);
          const propKey = parent?.type === 'ObjectProperty' ? keyName(parent) : null;
          const isColor = COLOR_LITERAL.test(text) || (propKey !== null && COLOR_KEYS.has(propKey) && CSS_NAMED_COLOR.test(text));
          if (isColor && !allowed) {
            style(node, `写死了颜色 ${text.slice(0, 40)}：颜色从主题取（theme.json），单个实例要改写在场景里调用处的 style 里`);
          } else if (allowed && (propKey === 'color' || propKey === 'backgroundColor') && !THEME_COLOR.test(text)) {
            add(node, `颜色写 #RRGGBB，或 accent、accent2、auto、transparent：${text}`);
          }
          if (propKey === 'fontFamily') {
            if (!(FONT_IDS as readonly string[]).includes(text) && text !== 'theme') style(node, `字体只用字体库编号（${FONT_IDS.join('、')}）：${text}`);
            else if (!allowed) style(node, '场景、元件里不写字体：字体从主题取，单个实例要改写在调用处的 style 里');
          } else if ((propKey === 'font' || text.includes(',')) && FONT_NAME.test(text)) {
            style(node, `写死了字体名 ${text.slice(0, 40)}：字体只用字体库编号，从主题取`);
          }
        }
      }
    }

    // JSX 里直接写的字：只查联网
    if (node.type === 'JSXText' && /(https?:)?\/\/[^\s]+\.[a-z]/i.test(node.value as string)) add(node, `不联网取资源：${(node.value as string).trim().slice(0, 60)}`);

    // 场景只摆元件：不写 div 这类标签
    if (role === 'scene' && node.type === 'JSXOpeningElement' && /^[a-z]/.test(tagName(node.name as Node))) {
      style(node, `场景只摆元件，不写 <${tagName(node.name as Node)}> 这类标签（要画新东西就在 src/elements/ 写本片元件）`);
    }

    // ---- 字号字面量 ----
    if ((role !== 'other' || legacy) && node.type === 'ObjectProperty' && keyName(node) === 'fontSize') {
      const value = node.value as Node;
      const literalSize = value.type === 'NumericLiteral' || stringValue(value) !== null;
      if (literalSize && !(role === 'scene' && inCallSiteStyle(parents))) {
        style(node, '写死了字号：字号从主题取，单个实例要改写在场景里调用处的 style 里');
      }
    }
    if ((role !== 'other' || legacy) && node.type === 'JSXAttribute' && ['fontSize', 'fontFamily'].includes((node.name as Node).name as string)) {
      style(node, `写死了${(node.name as Node).name === 'fontSize' ? '字号' : '字体'}：从主题取`);
    }

    // ---- 场景里的值写具体值 ----
    if (role === 'scene' && node.type === 'JSXAttribute') {
      const value = node.value as Node | null;
      if (value?.type === 'JSXExpressionContainer') {
        const expression = value.expression as Node;
        if (expression.type !== 'JSXEmptyExpression' && !isLiteral(expression)) {
          style(node, `场景里的值写具体值，不抽常量、不写算式：${String((node.name as Node).name)}={…}`);
        }
      }
    }
    if (role === 'scene' && node.type === 'JSXExpressionContainer' && parents.at(-1)?.type !== 'JSXAttribute') {
      const expression = node.expression as Node;
      if (expression.type !== 'JSXEmptyExpression' && !isLiteral(expression)) {
        style(node, '场景里一个元件实例一处调用：不用循环、条件或变量生成元件');
      }
    }
  });

  // ---- import 的包 ----
  for (const source of importSources) {
    const spec = stringValue(source);
    if (!spec) continue;
    if (spec.startsWith('.') || spec.startsWith('/')) continue;
    if (/^(https?:)?\/\//i.test(spec)) {
      add(source, `不联网取资源：import ${spec}`);
    } else if (spec === KIT_ALIAS || spec.startsWith(`${KIT_ALIAS}/`)) {
      if (!(await kitPathExists(spec))) add(source, `底座里没有 ${spec}`);
    } else if (BUILTINS.has(spec) || BUILTINS.has(packageName(spec))) {
      add(source, `工程代码在浏览器里跑，不能用 Node 模块 ${spec}`);
    } else if (!(await exists(path.join(KIT_ROOT, 'node_modules', packageName(spec), 'package.json')))) {
      add(source, `底座里没有这个包：${packageName(spec)}（专家工程不装依赖，只能用底座带的包）`);
    }
  }

  if (role === 'element' && !legacy) {
    if (!definesElement) add(1, '本片元件要用 Interactive.withSchema（或底座的 defineElement）写');
    if (!usesTheme) add(1, '本片元件的样子要从主题取：useTheme()（或底座的 useLook）');
  }
  return problems;
};

// schema 的每个字段要有 default 和中文 description
const checkSchemaArgument = (call: Node, add: (node: Node | number, message: string) => void) => {
  const options = (call.arguments as Node[])[0];
  if (options?.type !== 'ObjectExpression') return;
  const schemaProp = (options.properties as Node[]).find((prop) => prop.type === 'ObjectProperty' && keyName(prop) === 'schema');
  const schema = schemaProp?.value as Node | undefined;
  if (!schema || schema.type !== 'ObjectExpression') return;
  for (const field of schema.properties as Node[]) {
    if (field.type !== 'ObjectProperty') continue;
    const value = field.value as Node;
    if (value.type !== 'ObjectExpression') continue;
    const keys = (value.properties as Node[]).filter((prop) => prop.type === 'ObjectProperty').map(keyName);
    const description = (value.properties as Node[]).find((prop) => prop.type === 'ObjectProperty' && keyName(prop) === 'description');
    const name = keyName(field) ?? '?';
    if (!keys.includes('default')) add(field, `schema 字段 ${name} 要有 default`);
    const text = description ? stringValue(description.value as Node) : null;
    if (!text || !/[一-鿿]/.test(text)) add(field, `schema 字段 ${name} 要有中文 description（Studio 属性面板的标签就用它）`);
  }
};

const checkAssetLiteral = (p: Paths, rel: string, node: Node, text: string, parents: Node[]): Problem[] => {
  const line = lineOf(node);
  const parent = parents.at(-1);
  const inStaticFile = parent?.type === 'CallExpression' && (parent.callee as Node).type === 'Identifier' && (parent.callee as Node).name === 'staticFile';
  if (path.isAbsolute(text) || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('file:')) {
    return [{file: rel, line, message: `素材路径要相对工程目录，不写绝对路径：${text}`}];
  }
  const full = inStaticFile ? path.join(p.project, 'public', text) : path.join(p.project, text);
  const inside = normalizeRelPath(path.relative(p.content, full).split(path.sep).join('/'));
  if (inside === null) return [{file: rel, line, message: `素材不能跑出这条视频的目录（data/media/<CNT>/）：${text}`}];
  return [{file: rel, line, message: `\0${full}\0${text}`}];
};

export const runCheck = async (
  p: Paths,
  project: ProjectJson,
  log: (message: string) => void,
  opts: {bundle: boolean} = {bundle: true},
): Promise<Problem[]> => {
  const files = (await listFiles(p.src)).filter((f) => /\.(tsx?|jsx?)$/.test(f) && path.relative(p.src, f) !== 'index.ts');
  const problems: Problem[] = [];
  for (const file of files) problems.push(...(await checkFile(p, file, project)));
  // 素材存不存在放到最后一起查
  const resolved: Problem[] = [];
  for (const problem of problems) {
    if (!problem.message.startsWith('\0')) {
      resolved.push(problem);
      continue;
    }
    const [, full, text] = problem.message.split('\0');
    if (!(await exists(full!))) resolved.push({file: problem.file, line: problem.line, message: `素材找不到：${text}（路径相对工程目录 ${path.relative(p.workspace, p.project)}）`});
  }
  if (opts.bundle && !resolved.some((x) => !x.hint && x.message.startsWith('语法错误'))) {
    try {
      await ensureProjectBundle(p, log);
    } catch (error) {
      if (!(error instanceof BundleFailed)) throw error;
      for (const e of error.errors) resolved.push({file: e.file ?? 'src', line: e.line ?? 0, message: `打包失败：${e.message}`});
    }
  }
  return resolved;
};

// 打到 stderr：问题全打；提示（老代码里写死的样式）最多打 limit 行，其余按文件汇总一行
export const reportProblems = (problems: Problem[], write: (line: string) => void, limit = 30) => {
  const errors = problems.filter((x) => !x.hint);
  const hints = problems.filter((x) => x.hint);
  for (const x of errors) write(`${x.file}:${x.line} ${x.message}`);
  for (const x of hints.slice(0, limit)) write(`${x.file}:${x.line} 提示：${x.message}`);
  if (hints.length > limit) {
    const byFile = new Map<string, number>();
    for (const x of hints.slice(limit)) byFile.set(x.file, (byFile.get(x.file) ?? 0) + 1);
    write(`另有 ${hints.length - limit} 处提示没列出（${[...byFile].map(([f, n]) => `${f} ${n} 处`).join('、')}）：老代码里写死的样式，不算不通过`);
  }
};
