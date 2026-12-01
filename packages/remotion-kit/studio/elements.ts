// vc-studio elements [--json]：底座元件清单（数字员工在工作区里读不到 App 里的 README，靠这条命令查）。
// 每个元件：名字、中文名、用途、属性（类型、缺省值、中文说明）。Studio 属性面板能改的那些直接从元件的 schema 生成，
// 只能在场景里写的（数组、对象）从 elements/catalog.ts 的说明来，另有每个元件都有的 name、from、durationInFrames、style。
import {COMMON_PROPS, ELEMENT_CATALOG, FONT_IDS, type PropDoc} from '../elements/catalog.ts';
import {compileForNode} from './kit-modules.ts';

export type ElementProp = {
  name: string;
  type: string;
  default?: unknown;
  description: string;
  // Studio 属性面板里能改
  editable: boolean;
};

export type ElementDoc = {name: string; tag: string; kind: string; summary: string; props: ElementProp[]};

type SchemaField = {type: string; default?: unknown; description?: string; variants?: Record<string, unknown>; min?: number; max?: number};

const typeOf = (field: SchemaField): string => {
  if (field.type === 'enum') return Object.keys(field.variants ?? {}).map((v) => `'${v}'`).join(' | ');
  if (field.type === 'number') {
    const range = field.min !== undefined || field.max !== undefined ? `（${field.min ?? ''}–${field.max ?? ''}）` : '';
    return `number${range}`;
  }
  if (field.type === 'color') return 'color（#RRGGBB 或 accent、accent2）';
  return field.type;
};

export const elementDocs = async (): Promise<ElementDoc[]> => {
  const mod = await compileForNode<{ELEMENT_SCHEMAS: Record<string, Record<string, SchemaField>>}>(
    'elements',
    "import './elements/index.ts';\nexport {ELEMENT_SCHEMAS} from './elements/runtime.tsx';\n",
    ['src', 'elements'],
  );
  return ELEMENT_CATALOG.filter((entry) => mod.ELEMENT_SCHEMAS[entry.name]).map((entry) => {
    const schema = mod.ELEMENT_SCHEMAS[entry.name]!;
    const fromSchema: ElementProp[] = Object.entries(schema).map(([name, field]) => ({
      name,
      type: typeOf(field),
      ...(field.default !== undefined ? {default: field.default} : {}),
      description: field.description ?? '',
      editable: true,
    }));
    const plain = (docs: PropDoc[]): ElementProp[] => docs.map((doc) => ({...doc, editable: false}));
    return {
      name: entry.name,
      tag: `<${entry.name}>`,
      kind: entry.kind,
      summary: entry.summary,
      props: [...plain(COMMON_PROPS), ...fromSchema, ...plain(entry.props ?? [])],
    };
  });
};

export const formatElementDocs = (docs: ElementDoc[]): string => {
  const out = [
    `底座元件（工程里 import {…} from '@vc/kit/elements'，场景最外层用 <Canvas> 包住）。字体库编号：${FONT_IDS.join('、')}。`,
    '每个元件都有：name、from（第几帧出现）、durationInFrames（停多少帧）、premountFor、style（覆盖主题和位移缩放旋转）。',
    '“面板”是 Studio 属性面板能改的；其余只能在场景里写。时间：from、durationInFrames 是帧（30 帧一秒），子项的 atMs 是毫秒、从元件出现算起。',
    '',
  ];
  for (const doc of docs) {
    out.push(`${doc.tag} ${doc.kind}：${doc.summary}`);
    for (const prop of doc.props) {
      if (COMMON_PROPS.some((c) => c.name === prop.name)) continue;
      const value = prop.default === undefined || prop.default === '' ? '' : ` = ${JSON.stringify(prop.default)}`;
      out.push(`  ${prop.name}: ${prop.type}${value}${prop.editable ? '（面板）' : ''}  ${prop.description}`);
    }
    out.push('');
  }
  return out.join('\n');
};
