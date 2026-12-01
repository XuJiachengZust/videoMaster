// 风格在 Node 这边的解析：内置编号直接取；STY-XXXX 从 $VC_WORKSPACE/operations/styles/<编号>.json 读，
// 校验后把 overrides 深合并到 base 上。--check-style、--print-style、--preview 和渲染都走这里。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {
  BUILTIN_STYLE_IDS,
  DEFAULT_STYLE,
  STYLE_REF,
  builtinStyle,
  isBuiltinStyle,
  parseStyleFile,
  type BuiltinStyleId,
  type StyleSpec,
} from '../src/style.ts';

export class StyleError extends Error {}

export type ResolvedStyle = {
  id: string;
  kind: 'builtin' | 'custom';
  name: string;
  base?: BuiltinStyleId;
  file?: string;
  spec: StyleSpec;
};

export const workspaceRoot = () => path.resolve(process.env.VC_WORKSPACE || process.cwd());

export const styleFilePath = (id: string, workspace = workspaceRoot()) => path.join(workspace, 'operations', 'styles', `${id}.json`);

// 读一个风格文件并校验、合并；出错时每个字段一行
export const loadStyleFile = async (file: string): Promise<ResolvedStyle> => {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new StyleError(code === 'ENOENT' ? `找不到风格文件 ${file}` : `读不了风格文件 ${file}：${code ?? (error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new StyleError(`风格文件 ${file} 不是合法 JSON：${(error as Error).message}`);
  }
  const result = parseStyleFile(json);
  if (!result.ok) throw new StyleError(`风格文件 ${file} 不对：\n  ${result.errors.join('\n  ')}`);
  return {id: path.basename(file, '.json'), kind: 'custom', name: result.name, base: result.base, file, spec: result.spec};
};

// 风格编号（或 .json 路径，预览没登记的文件时用）落成完整风格
export const resolveStyle = async (ref: string | undefined, workspace = workspaceRoot()): Promise<ResolvedStyle> => {
  const id = ref ?? DEFAULT_STYLE;
  if (isBuiltinStyle(id)) {
    const spec = builtinStyle(id);
    return {id, kind: 'builtin', name: spec.name, spec};
  }
  if (/\.json$/i.test(id)) return loadStyleFile(path.resolve(id));
  if (!STYLE_REF.test(id)) {
    throw new StyleError(`风格编号不对：${id}（内置 ${BUILTIN_STYLE_IDS.join('、')}，客户模板 STY-XXXX）`);
  }
  return {...(await loadStyleFile(styleFilePath(id, workspace))), id};
};
