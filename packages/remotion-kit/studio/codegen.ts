// 生成场景代码：一个元件实例一处调用，属性都写成具体值（字面量），不抽常量、不写算式，Studio 才能点选、改值。
export type ElementCall = {
  // 注释（写在调用上一行）
  comment?: string | undefined;
  tag: string;
  props: [string, unknown][];
};

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;

const round = (value: number) => (Number.isInteger(value) ? value : Math.round(value * 1000) / 1000);

// JS 字面量：字符串单引号，对象的键能不加引号就不加
export const literal = (value: unknown): string => {
  if (value === null) return 'null';
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'number') return String(round(value));
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (!entries.length) return '{}';
    return `{${entries.map(([k, v]) => `${IDENT.test(k) ? k : quote(k)}: ${literal(v)}`).join(', ')}}`;
  }
  throw new Error(`写不成字面量：${String(value)}`);
};

// JSX 属性：普通字符串写成 name="..."，其余写成 name={...}
export const attribute = (name: string, value: unknown): string => {
  if (typeof value === 'string' && !/["\\\n\r&{}<>]/.test(value)) return `${name}="${value}"`;
  return `${name}={${literal(value)}}`;
};

export const printCall = (call: ElementCall, indent: string): string => {
  const props = call.props.filter(([, v]) => v !== undefined);
  const lines: string[] = [];
  if (call.comment) lines.push(`${indent}{/* ${call.comment.replace(/\*\//g, '* /')} */}`);
  const oneLine = `${indent}<${call.tag}${props.map(([k, v]) => ` ${attribute(k, v)}`).join('')} />`;
  if (oneLine.length <= 140) {
    lines.push(oneLine);
  } else {
    lines.push(`${indent}<${call.tag}`);
    for (const [k, v] of props) lines.push(`${indent}  ${attribute(k, v)}`);
    lines.push(`${indent}/>`);
  }
  return lines.join('\n');
};
