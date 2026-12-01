// 视频面板的“主题”一栏（docs/mvp.md“统一改主题：vc theme”）：标题字体、正文字体、强调色、第二强调色，改了走 PATCH /api/themes/:target。
// 纯函数：字段名、字体下拉的选项、预览图是一张字体表还是每款一张、颜色写法、出错原因换成客户看得懂的字段名。测试在 test/expert.test.ts。
import type { FontRecord, ThemeField, ThemeInfo } from '../api/types.ts';

export const THEME_LABEL: Record<ThemeField, string> = {
  'fonts.title': '标题字体',
  'fonts.body': '正文字体',
  'colors.accent': '强调色',
  'colors.accent2': '第二强调色',
};

/** 等宽只能用在标签上（fonts.label），标题和正文的下拉里不列。 */
const LABEL_ONLY = new Set(['mono']);

/** 标题、正文字体下拉的选项：字体库里除了等宽的都列，文件不在的排后面。 */
export function fontOptions(fonts: FontRecord[]): FontRecord[] {
  return fonts.filter((f) => !LABEL_ONLY.has(f.id)).sort((a, b) => Number(b.available) - Number(a.available));
}

/**
 * 预览图的用法：每款一张就放在各自的选项里；所有字体共用一张字体表（`vc theme fonts` 出的 fonts.jpg）就在下拉顶上放这一张。
 * 都没有就只写名字。
 */
export function fontPreviews(fonts: FontRecord[]): { kind: 'each' } | { kind: 'sheet'; path: string } | { kind: 'none' } {
  const paths = fonts.map((f) => f.preview).filter((p): p is string => !!p);
  if (!paths.length) return { kind: 'none' };
  const distinct = new Set(paths);
  if (distinct.size === 1 && fonts.length > 1) return { kind: 'sheet', path: paths[0] };
  return { kind: 'each' };
}

/** 字体编号 → 名字（字体库里没有的照原样写编号；sans、serif 是老风格文件里的写法）。 */
export function fontName(id: string | null | undefined, fonts: FontRecord[]): string | null {
  if (!id) return null;
  const hit = fonts.find((f) => f.id === id);
  if (hit) return hit.name;
  return id === 'sans' ? '黑体' : id === 'serif' ? '宋体' : id;
}

/** 颜色写法：#RGB 或 #RRGGBB，统一成大写 #RRGGBB；不是颜色返回 null。 */
export function normalizeHex(v: string): string | null {
  const t = v.trim().replace(/^#?/, '#');
  if (/^#[0-9a-f]{6}$/i.test(t)) return t.toUpperCase();
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(t);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toUpperCase() : null;
}

/** 这一栏顶上的一行摘要：标题字体、正文字体（没覆盖、接口也没给合并值时写“随风格”）。 */
export function themeSummary(t: ThemeInfo, fonts: FontRecord[]): string {
  const f = (k: ThemeField) => fontName(t.fields[k].value, fonts) || '随风格';
  return `标题 ${f('fonts.title')}　正文 ${f('fonts.body')}`;
}

/** 把出错原因里的字段路径换成中文名（“colors.accent：不是颜色” → “强调色：不是颜色”）。 */
export function friendlyField(text: string): string {
  let out = text;
  // 长的先换：colors.accent2 不能被 colors.accent 先换掉一截
  for (const [k, label] of Object.entries(THEME_LABEL).sort((a, b) => b[0].length - a[0].length)) out = out.split(k).join(label);
  return out.replace(/\s*[:：]\s*/g, '：');
}

/**
 * PATCH 失败的正文（400）：`error` 可能是一句话、几行字、[{field, error}] 列表，或 {字段: 原因}；都换成一行一个原因。
 * 不是这些形状的返回空表，由调用方写一句兜底的话。
 */
export function themeErrors(body: unknown): string[] {
  const out: string[] = [];
  const add = (field: string | null, reason: unknown) => {
    const r = typeof reason === 'string' ? reason.trim() : '';
    if (!r) return;
    out.push(friendlyField(field ? `${field}：${r}` : r));
  };
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      for (const line of v.split('\n')) add(null, line);
    } else if (Array.isArray(v)) {
      for (const x of v) {
        if (typeof x === 'string') add(null, x);
        else if (x && typeof x === 'object') {
          const o = x as Record<string, unknown>;
          add(typeof (o.field ?? o.path) === 'string' ? String(o.field ?? o.path) : null, o.error ?? o.message ?? o.reason);
        }
      }
    } else if (v && typeof v === 'object') {
      for (const [k, r] of Object.entries(v as Record<string, unknown>)) add(k, Array.isArray(r) ? r.join('；') : r);
    }
  };
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    walk(b.errors ?? b.fields ?? b.error);
    // 有逐项原因时，笼统的那句 error 不重复
    if (!out.length && b.error !== undefined) walk(b.error);
  } else walk(body);
  return [...new Set(out)];
}
