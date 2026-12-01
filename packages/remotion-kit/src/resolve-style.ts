// 组合里用哪个风格：vc-render 把合并好的完整风格放在 styleSpec 里；Studio 预览没有它时按 style 编号取内置风格，
// 客户模板（STY-XXXX）在 Studio 里读不到文件，先按 clean 显示。
import {DEFAULT_STYLE, builtinStyle, isBuiltinStyle, type StyleSpec} from './style.ts';

export const resolveStyleSpec = (props: {style?: string | undefined; styleSpec?: StyleSpec | undefined}): StyleSpec => {
  if (props.styleSpec) return props.styleSpec;
  const id = props.style ?? DEFAULT_STYLE;
  return builtinStyle(isBuiltinStyle(id) ? id : DEFAULT_STYLE);
};
