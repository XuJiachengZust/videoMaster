// 主题：专家工程的 theme.json（格式同客户模板 STY 文件：{name, base, overrides}）按底座的风格 schema 合成完整风格。
// 元件的样子一律从这里取：useTheme() 返回 {spec, palette}；单个实例要覆盖，只写在调用处的 style 里，
// 元件按自己的覆盖表（overrideFields）改这一份风格，不改主题。
// 主题的来源依次是：外面包了 <ThemeProvider> 的用它；否则用工程入口 setProjectTheme() 登记的（生成的 src/index.ts 会登记 theme.json）；
// 都没有就是内置 clean。元件单独当合成打开（connected composition）时也能取到主题。
import type React from 'react';
import {createContext, useContext, useMemo} from 'react';
import {makePalette, type Palette} from '../src/look.ts';
import {DEFAULT_STYLE, builtinStyle, deepMerge, parseStyleFile, type StyleSpec} from '../src/style.ts';

export type ThemeFile = {name: string; base: string; overrides?: Record<string, unknown> | undefined};

export type Theme = {
  file: ThemeFile;
  spec: StyleSpec;
  palette: Palette;
};

const fallbackFile = (): ThemeFile => ({name: builtinStyle(DEFAULT_STYLE).name, base: DEFAULT_STYLE, overrides: {}});

// theme.json 落成完整风格；不对时抛错（Studio 里显示成报错页，渲染时整次失败），每个字段一行原因
export const resolveTheme = (file: ThemeFile | null | undefined): Theme => {
  const theme = file ?? fallbackFile();
  const result = parseStyleFile(theme);
  if (!result.ok) throw new Error(`theme.json 不对：\n  ${result.errors.join('\n  ')}`);
  return {file: theme, spec: result.spec, palette: makePalette(result.spec)};
};

let projectTheme: Theme | null = null;

// 工程入口登记主题（生成的 src/index.ts 调用）；同一份文件重复登记不重算
export const setProjectTheme = (file: ThemeFile) => {
  projectTheme = resolveTheme(file);
};

const ThemeContext = createContext<Theme | null>(null);

export const ThemeProvider: React.FC<{theme: ThemeFile; children: React.ReactNode}> = ({theme, children}) => {
  const value = useMemo(() => resolveTheme(theme), [theme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

let fallback: Theme | null = null;

export const useTheme = (): Theme => {
  const fromContext = useContext(ThemeContext);
  if (fromContext) return fromContext;
  if (projectTheme) return projectTheme;
  fallback ??= resolveTheme(null);
  return fallback;
};

// ---------- 单个实例覆盖主题 ----------

// 调用处 style 里能写的覆盖项 → 风格 schema 的字段路径（每个元件自己定一张表）
export type OverrideFields = Partial<Record<'fontFamily' | 'fontSize' | 'color' | 'backgroundColor' | 'fontWeight', string>>;

const OVERRIDE_KEYS = ['fontFamily', 'fontSize', 'color', 'backgroundColor', 'fontWeight'] as const;

const COLOR_REF = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})|accent|accent2|auto|transparent)$/;

const setPath = (target: Record<string, unknown>, dotted: string, value: unknown) => {
  const keys = dotted.split('.');
  let node = target;
  keys.forEach((key, i) => {
    if (i === keys.length - 1) {
      node[key] = value;
    } else {
      node[key] ??= {};
      node = node[key] as Record<string, unknown>;
    }
  });
};

// 把调用处的 style 分成两份：覆盖主题的几项（改进这个实例自己的风格）和其余（位移、缩放、旋转、不透明度等，交给元件根节点）。
// 覆盖值不合规矩（字体不是字体库编号、颜色不是 #RRGGBB 或 accent 这类引用）时不用它，vc-studio check 会报出来。
export const applyOverrides = (
  theme: Theme,
  fields: OverrideFields,
  style: React.CSSProperties | undefined,
): {spec: StyleSpec; palette: Palette; rest: React.CSSProperties; overridden: string[]} => {
  if (!style) return {spec: theme.spec, palette: theme.palette, rest: {}, overridden: []};
  const rest: Record<string, unknown> = {...style};
  const patch: Record<string, unknown> = {};
  const overridden: string[] = [];
  for (const key of OVERRIDE_KEYS) {
    if (!(key in rest)) continue;
    const value = rest[key];
    const target = fields[key];
    if (!target) continue;
    delete rest[key];
    if (value === undefined || value === null || value === 'theme') continue;
    if (key === 'fontFamily' && (typeof value !== 'string' || !/^[a-z][a-z0-9-]*$/.test(value))) continue;
    if ((key === 'color' || key === 'backgroundColor') && (typeof value !== 'string' || !COLOR_REF.test(value))) continue;
    if ((key === 'fontSize' || key === 'fontWeight') && (typeof value !== 'number' || !Number.isFinite(value))) continue;
    setPath(patch, target, value);
    overridden.push(key);
  }
  if (!overridden.length) return {spec: theme.spec, palette: theme.palette, rest: rest as React.CSSProperties, overridden};
  const spec = deepMerge(theme.spec, patch) as StyleSpec;
  return {spec, palette: makePalette(spec), rest: rest as React.CSSProperties, overridden};
};
