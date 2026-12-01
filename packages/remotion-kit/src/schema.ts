// 包装参数（props.json）的结构，见 docs/mvp.md“包装参数”“快速模式：vc-render 补能力”。vc-render 在 Node 里用它校验 props.json，
// Remotion 组合也挂同一份 schema。只写结构和取值范围；文件在不在、时间有没有超出片长由 vc-render 和 calculateMetadata 管。
// 片型（template）：talking-head 口播包装（缺省）、quote-cards 原文摘录卡、data-cards 数据卡片，各一份 schema；
// 每个字段的说明写在 .describe() 里，vc-render --print-props-schema [--template <片型>] 原样输出，工作区 Skill 照它写。
import {z} from 'zod';
import {assetKind, normalizeRelPath} from './lib/assets.ts';
import {textUnits} from './lib/text.ts';
import {SOUND_NAMES, STYLE_REF, styleSchema} from './style.ts';

// 校验报错用中文
z.config(z.locales.zhCN());

const ms = z.number().finite().min(0);
const startMs = ms.describe('开始时间，毫秒');
const endMs = ms.describe('结束时间，毫秒（要大于 startMs）');

const relPath = z
  .string()
  .trim()
  .min(1)
  .refine((p) => normalizeRelPath(p) !== null, '路径要相对 --assets 目录，不能是绝对路径，也不能用 .. 跑出去');

const mediaPath = (kinds: readonly string[], hint: string) =>
  relPath.refine((p) => kinds.includes(assetKind(p) ?? ''), hint);

const hexColor = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, '颜色写成 #RRGGBB');

const words = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((t) => textUnits(t) <= max, `最多 ${max} 个字（英文字母和数字算半个）`);

const timeRange = <T extends {startMs: number; endMs: number}>(value: T) => value.endMs > value.startMs;
const timeRangeError = {message: 'endMs 要大于 startMs', path: ['endMs']};
// endMs 可以不写（停到口播结束）的那几种
const openRange = <T extends {startMs: number; endMs?: number | undefined}>(value: T) => value.endMs === undefined || value.endMs > value.startMs;

// 占图片宽高的比例
const fraction = z.number().finite().min(0).max(1);
const volume = z.number().finite().min(0).max(1);

// key 用 captions.highlightColor（关键词），alert 用 captions.alertColor（要害词）
export const TONES = ['key', 'alert'] as const;
const tone = z.enum(TONES);

export const TEMPLATES = ['talking-head', 'quote-cards', 'data-cards'] as const;
export type TemplateId = (typeof TEMPLATES)[number];
export const DEFAULT_TEMPLATE: TemplateId = 'talking-head';
// 片型 → 成片和封面用哪个组合（Root.tsx 注册，vc-render 按这张表选）
export const COMPOSITIONS: Record<TemplateId, {main: string; cover: string}> = {
  'talking-head': {main: 'TalkingHead', cover: 'Cover'},
  'quote-cards': {main: 'QuoteCards', cover: 'QuoteCardsCover'},
  'data-cards': {main: 'DataCards', cover: 'DataCardsCover'},
};
export const TEMPLATE_NAMES: Record<TemplateId, string> = {
  'talking-head': '口播包装',
  'quote-cards': '原文摘录卡',
  'data-cards': '数据卡片',
};

export const highlightSchema = z
  .strictObject({
    text: words(12).describe('字幕里要高亮的词，最多 12 个字'),
    startMs,
    endMs,
    pop: z.boolean().optional().describe('true 时同时弹出强调大字'),
    tone: tone.optional().describe('key 关键词（缺省，captions.highlightColor），alert 要害词（captions.alertColor）'),
    kicker: words(12).optional().describe('强调大字上方的小字，最多 12 个字（只配 pop: true）'),
  })
  .refine(timeRange, timeRangeError)
  .refine((h) => !h.kicker || h.pop, {message: 'kicker 只配强调大字用，要同时写 "pop": true', path: ['kicker']});

// 图上的标注：x、y 是区域左上角，w、h 是区域宽高，都按占图宽高的比例。框、圈、虚线框、荧光笔画在区域上，
// 划线画在区域底边、删除线画在区域中线；勾、叉、锁画在区域中间，大小按区域的短边；印章盖在区域中间，宽不超过区域
export const ANNOTATION_TYPES = ['box', 'circle', 'dashed', 'check', 'cross', 'lock', 'stamp', 'highlight', 'underline', 'strike'] as const;
const ANNOTATION_HINT =
  'box 框选，circle 圈出，dashed 虚线缺项框（框里写 text，缺省问号），check 打钩，cross 打叉，lock 锁，stamp 印章（要写 text），highlight 荧光笔涂一道，underline 底下划一道线，strike 删除线';
export const annotationSchema = z
  .strictObject({
    type: z.enum(ANNOTATION_TYPES).describe(ANNOTATION_HINT),
    x: fraction.describe('区域左上角的 x，占图片宽的比例（0–1）'),
    y: fraction.describe('区域左上角的 y，占图片高的比例（0–1）'),
    w: fraction.refine((v) => v > 0, '要大于 0').describe('区域宽，占图片宽的比例'),
    h: fraction.refine((v) => v > 0, '要大于 0').describe('区域高，占图片高的比例'),
    atMs: ms.optional().describe('什么时候画上（毫秒，要落在这张图出现的时间里）；不写的从出现半秒后一个接一个'),
    text: words(8).optional().describe('印章的字或虚线框里的字，最多 8 个字（只有 stamp、dashed 能写）'),
    tone: tone.optional().describe('alert 用警示色（marks.alertColor）；不写时打叉、虚线框、删除线用警示色，其余用 marks.color'),
  })
  .refine((a) => a.type !== 'stamp' || Boolean(a.text), {message: '印章要写 text', path: ['text']})
  .refine((a) => !a.text || a.type === 'stamp' || a.type === 'dashed', {message: '只有 stamp 和 dashed 能写 text', path: ['text']})
  .refine((a) => a.x + a.w <= 1.001 && a.y + a.h <= 1.001, {message: '区域超出了图片（x + w、y + h 都不能超过 1）', path: ['w']});

export const insertSchema = z
  .strictObject({
    src: mediaPath(['image', 'video'], '插入素材要是图片（jpg、png、webp……）或视频（mp4、mov、webm……）').describe(
      '图片（jpg、png、webp、avif、gif、bmp、svg）或视频（mp4、mov、m4v、webm、mkv）',
    ),
    startMs,
    endMs,
    mode: z.enum(['full', 'pip']).optional().describe('full 全屏切换（缺省），pip 画中画'),
    caption: words(20).optional().describe('说明文字，最多 20 个字'),
    source: words(30).optional().describe('出处小字：来源、日期、网址，最多 30 个字'),
    annotations: z.array(annotationSchema).max(8, '标注最多 8 个').optional().describe('图上的标注，最多 8 个（只有图片能加）'),
  })
  .refine(timeRange, timeRangeError)
  .superRefine((insert, ctx) => {
    if (insert.annotations?.length && assetKind(insert.src) !== 'image') {
      ctx.addIssue({code: 'custom', message: '只有图片能加标注', path: ['annotations']});
    }
    insert.annotations?.forEach((a, i) => {
      if (a.atMs !== undefined && (a.atMs < insert.startMs || a.atMs >= insert.endMs)) {
        ctx.addIssue({code: 'custom', message: 'atMs 要落在这条插入素材的 startMs–endMs 里', path: ['annotations', i, 'atMs']});
      }
    });
  });

// 要点前的标记：check 打钩、cross 打叉、lock 锁、missing 虚线框加问号（缺的那一项）；有 atMs 时到点才画上
export const ITEM_MARKS = ['check', 'cross', 'lock', 'missing'] as const;
export const cardItemSchema = z.union(
  [
    words(16),
    z.strictObject({
      text: words(16),
      mark: z.enum(ITEM_MARKS).optional().describe('check 打钩、cross 打叉、lock 锁、missing 缺项（虚线框加问号），代替这条的符号'),
      atMs: ms.optional().describe('到点才画上标记'),
    }),
  ],
  {error: '要点写一句话，或 {"text", "mark"?, "atMs"?}（mark 是 check、cross、lock、missing），最多 16 个字'},
);

const stampSchema = z
  .strictObject({
    text: words(8).describe('印章的字，最多 8 个字；有空格时分两行（前一段大字，后面一行小字）'),
    atMs: ms.optional().describe('什么时候盖上；不写等别的都出来后再盖'),
    tone: tone.optional().describe('alert 用警示色'),
  })
  .describe('印章');

// 字卡：number 是大号关键数字（“37%”“3 步”“¥1200 万”），不是序号；title 一行标题；items 要点，最多 4 条；
// label 是标题上方的小标签（“01 交付”“方法 02”）；stamp 是盖在卡上的印章
export const cardSchema = z
  .strictObject({
    startMs,
    endMs,
    label: words(10).optional().describe('标题上方的小标签，如“01 交付”，最多 10 个字'),
    title: words(14).optional().describe('卡片标题，一行，最多 14 个字'),
    items: z.array(cardItemSchema).max(4, '要点最多 4 条').describe('要点，最多 4 条，每条最多 16 个字；只放数字或标题时写 []'),
    number: words(8).optional().describe('大号关键数字，如“37%”“3 步”，不是序号，最多 8 个字'),
    stamp: stampSchema.optional(),
  })
  .refine(timeRange, timeRangeError)
  .refine((card) => Boolean(card.title || card.number || card.items.length), {
    message: '字卡至少要有 title、number、items 里的一样',
    path: ['items'],
  })
  .superRefine((card, ctx) => {
    const inside = (at: number | undefined) => at === undefined || (at >= card.startMs && at < card.endMs);
    card.items.forEach((item, i) => {
      if (typeof item !== 'string' && !inside(item.atMs)) {
        ctx.addIssue({code: 'custom', message: 'atMs 要落在这张字卡的 startMs–endMs 里', path: ['items', i, 'atMs']});
      }
    });
    if (card.stamp && !inside(card.stamp.atMs)) {
      ctx.addIssue({code: 'custom', message: 'atMs 要落在这张字卡的 startMs–endMs 里', path: ['stamp', 'atMs']});
    }
  });

// ---------- 原文摘录卡（口播包装的 quotes、quote-cards 片型共用） ----------

// 文字摘录上的标注：text 是要标的原文片段（和 lines 里的字一字不差，标第一处）
export const QUOTE_MARK_TYPES = ['highlight', 'underline', 'circle', 'box', 'strike'] as const;
const QUOTE_MARK_HINT = 'highlight 荧光笔涂（缺省），underline 底下划线，circle 手画的圈，box 框选，strike 删除线（缺省用警示色）';

export const quoteMarkSchema = z
  .strictObject({
    text: z.string().trim().min(1).max(60).describe('要标的原文片段，和 lines 里的字一字不差（标第一处）；circle、box 最多 16 个字'),
    type: z.enum(QUOTE_MARK_TYPES).optional().describe(QUOTE_MARK_HINT),
    atMs: ms.optional().describe('什么时候画上（毫秒）；不写的从卡片出现后一个接一个'),
    tone: tone.optional().describe('alert 用警示色（marks.alertColor）'),
  })
  .refine((m) => !['circle', 'box'].includes(m.type ?? '') || textUnits(m.text) <= 16, {
    message: 'circle、box 圈的字最多 16 个（长句用 highlight 或 underline）',
    path: ['text'],
  });

// marks 的元素按摘录是文字还是截图分开校验（见 checkQuote），JSON Schema 里写成两种之一
const jsonOf = (schema: z.ZodType): Record<string, unknown> => {
  const {$schema: _drop, ...rest} = z.toJSONSchema(schema, {unrepresentable: 'any'}) as Record<string, unknown>;
  return rest;
};
const quoteMarkItem = z.unknown().meta({anyOf: [jsonOf(quoteMarkSchema), jsonOf(annotationSchema)]});

const quoteFields = {
  startMs,
  endMs,
  label: words(8).optional().describe('纸顶上的小标签，如“原文摘录”“官方原文”，最多 8 个字'),
  org: words(20).optional().describe('发文机构，如“中国营养学会”，最多 20 个字'),
  heading: words(24).optional().describe('文件名或标题，如“《中国居民膳食指南（2022）》”，最多 24 个字'),
  lines: z
    .array(z.string().trim().min(1).max(60, '每段最多 60 个字'))
    .min(1)
    .max(6, '最多 6 段')
    .optional()
    .describe('文字摘录：原文一段一项（最多 6 段，每段最多 60 个字，自动换行），和 image 二选一'),
  image: mediaPath(['image'], '截图要是图片（jpg、png、webp……）').optional().describe('截图摘录：原文的截图，和 lines 二选一'),
  footnote: words(30).optional().describe('纸底部的小字，如“据新华网转引（2026-03-10）”，最多 30 个字'),
  source: words(40).describe('出处（必填），写在纸下面，如“中国营养学会《中国居民膳食指南（2022）》”，最多 40 个字'),
  marks: z
    .array(quoteMarkItem)
    .max(8, '标注最多 8 个')
    .optional()
    .describe('重点标注，最多 8 个：文字摘录写 {text, type?, atMs?, tone?}；截图写和 inserts[].annotations 一样的 {type, x, y, w, h, atMs?, text?, tone?}'),
  stamp: stampSchema.optional().describe('盖在纸右下角的印章，如“官方原文”'),
};

// 文字摘录的 marks 按 quoteMarkSchema、截图的按 annotationSchema 校验；再查时间和原文里找不找得到
const checkQuote = (q: {startMs: number; endMs: number; lines?: string[] | undefined; image?: string | undefined; marks?: unknown[] | undefined; stamp?: {atMs?: number | undefined} | undefined}, ctx: z.RefinementCtx) => {
  if (Boolean(q.lines) === Boolean(q.image)) {
    ctx.addIssue({code: 'custom', message: 'lines（文字摘录）和 image（截图）写一个', path: ['lines']});
    return;
  }
  const inside = (at: number | undefined) => at === undefined || (at >= q.startMs && at < q.endMs);
  const joined = (q.lines ?? []).join('\n');
  (q.marks ?? []).forEach((mark, i) => {
    const parsed = (q.lines ? quoteMarkSchema : annotationSchema).safeParse(mark);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({code: 'custom', message: issue.message, path: ['marks', i, ...issue.path]});
      return;
    }
    const value = parsed.data as {text?: string; atMs?: number};
    if (q.lines && value.text && !joined.includes(value.text)) {
      ctx.addIssue({code: 'custom', message: `原文里找不到“${value.text}”（要和 lines 里的字一字不差，不能跨段）`, path: ['marks', i, 'text']});
    }
    if (!inside(value.atMs)) ctx.addIssue({code: 'custom', message: 'atMs 要落在这张卡的 startMs–endMs 里', path: ['marks', i, 'atMs']});
  });
  if (q.stamp && !inside(q.stamp.atMs)) ctx.addIssue({code: 'custom', message: 'atMs 要落在这张卡的 startMs–endMs 里', path: ['stamp', 'atMs']});
};

export const quoteSchema = z.strictObject(quoteFields).refine(timeRange, timeRangeError).superRefine(checkQuote);

// ---------- 数据卡片（data-cards 片型） ----------

export const dataCardSchema = z
  .strictObject({
    startMs,
    endMs,
    label: words(10).optional().describe('小标签，如“2025 年报”，最多 10 个字'),
    title: words(16).optional().describe('指标名，如“全年营收”，最多 16 个字'),
    value: z
      .strictObject({
        number: z.number().finite().describe('目标值，如 1234.5'),
        from: z.number().finite().optional().describe('从多少开始滚动（缺省 0）'),
        decimals: z.number().int().min(0).max(3).optional().describe('显示几位小数（缺省按 number 自己的位数）'),
        prefix: z.string().max(4).optional().describe('前缀，如“¥”“$”，最多 4 个字符'),
        suffix: z.string().max(6).optional().describe('后缀单位，如“万”“%”“亿元”，最多 6 个字符'),
      })
      .optional()
      .describe('大数字：从 from 滚到 number，用 data.countMs'),
    change: z
      .strictObject({
        value: z.number().finite().describe('涨跌幅：37 是涨 37，-12 是跌 12，0 是持平'),
        suffix: z.string().max(4).optional().describe('单位，缺省“%”'),
        label: words(8).optional().describe('比的是什么，如“同比”“环比”“比去年”，最多 8 个字'),
      })
      .optional()
      .describe('涨跌：箭头加幅度，涨用 data.upColor、跌用 data.downColor'),
    compare: z
      .array(
        z.strictObject({
          label: words(10).describe('对比项名字，最多 10 个字'),
          value: z.number().finite().min(0).describe('数值（不小于 0，条的长短按它算）'),
          display: z.string().trim().min(1).max(12).optional().describe('条后面显示的文字（缺省是 value 加 unit）'),
          highlight: z.boolean().optional().describe('重点那一条，用 data.barHighlight'),
        }),
      )
      .min(2, '对比至少 2 项')
      .max(5, '对比最多 5 项')
      .optional()
      .describe('对比条，2–5 项，一条一条长出来'),
    unit: z.string().max(6).optional().describe('对比条数值的单位，如“万”“%”'),
    note: words(30).optional().describe('一句说明，最多 30 个字'),
    source: words(40).optional().describe('出处，写在卡片底部，最多 40 个字'),
  })
  .refine(timeRange, timeRangeError)
  .refine((card) => Boolean(card.value || card.compare || card.change), {message: '数据卡片至少要有 value、change、compare 里的一样', path: ['value']});

// 版式段：avatar 真人缩成小头像、主画面换成风格背景放资料；split 真人放进下半屏的框，上半屏放关系图和大字。段外是真人全屏
export const LAYOUT_MODES = ['avatar', 'split'] as const;
export const layoutSchema = z
  .strictObject({startMs, endMs, mode: z.enum(LAYOUT_MODES).describe('avatar 真人缩成小头像，split 真人放进下半屏的框')})
  .refine(timeRange, timeRangeError)
  .refine((l) => l.endMs - l.startMs >= 1000, {message: '一段版式至少 1000ms', path: ['endMs']});

// 进度标签：“01 交付／02 权限／03 验收”，到各自的 atMs 点亮
export const progressSchema = z
  .strictObject({
    startMs,
    endMs: ms.optional().describe('结束时间；不写停到口播结束'),
    items: z
      .array(z.strictObject({text: words(6).describe('最多 6 个字'), atMs: ms.describe('点亮的时间')}))
      .min(2, '进度标签至少 2 个')
      .max(5, '进度标签最多 5 个')
      .describe('2–5 个标签，atMs 从小到大'),
  })
  .refine(openRange, timeRangeError)
  .superRefine((p, ctx) => {
    p.items.forEach((item, i) => {
      const prev = p.items[i - 1];
      if (prev && item.atMs < prev.atMs) ctx.addIssue({code: 'custom', message: 'atMs 要按顺序从小到大', path: ['items', i, 'atMs']});
      if (item.atMs < p.startMs || (p.endMs !== undefined && item.atMs >= p.endMs)) {
        ctx.addIssue({code: 'custom', message: 'atMs 要落在 startMs–endMs 里', path: ['items', i, 'atMs']});
      }
    });
  });

// 关系图：节点（人、数字员工、文件、普通）和连线。节点的 x、y 是在图区里的位置（0–1，节点中心）；都不写就按连线自动分层排
export const NODE_KINDS = ['person', 'ai', 'doc', 'plain'] as const;
export const diagramSchema = z
  .strictObject({
    startMs,
    endMs,
    title: words(14).optional().describe('图标题，最多 14 个字'),
    nodes: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[A-Za-z0-9_-]{1,24}$/, 'id 用英文字母、数字、-、_，最多 24 个').describe('节点 id：英文字母、数字、-、_'),
          label: words(8).describe('节点名字，最多 8 个字'),
          kind: z.enum(NODE_KINDS).optional().describe('person 人，ai 数字员工（发光），doc 文件，plain 只有字的圆角块（缺省）'),
          x: fraction.optional().describe('节点中心在图区里的 x（0–1），和 y 一起写；都不写就自动排'),
          y: fraction.optional().describe('节点中心在图区里的 y（0–1）'),
          atMs: ms.optional().describe('出现时间'),
        }),
      )
      .min(2, '至少 2 个节点')
      .max(8, '最多 8 个节点')
      .describe('2–8 个节点'),
    links: z
      .array(
        z.strictObject({
          from: z.string().describe('起点节点 id'),
          to: z.string().describe('终点节点 id（带箭头）'),
          label: words(8).optional().describe('写在线中间的字，最多 8 个字'),
          dashed: z.boolean().optional().describe('虚线'),
          atMs: ms.optional().describe('画出来的时间'),
        }),
      )
      .max(12, '最多 12 条连线')
      .describe('连线，最多 12 条'),
  })
  .refine(timeRange, timeRangeError)
  .superRefine((d, ctx) => {
    const ids = new Set<string>();
    d.nodes.forEach((node, i) => {
      if (ids.has(node.id)) ctx.addIssue({code: 'custom', message: `id 重复：${node.id}`, path: ['nodes', i, 'id']});
      ids.add(node.id);
      if ((node.x === undefined) !== (node.y === undefined)) {
        ctx.addIssue({code: 'custom', message: 'x、y 要一起写', path: ['nodes', i, 'x']});
      }
    });
    const placed = d.nodes.filter((n) => n.x !== undefined).length;
    if (placed > 0 && placed < d.nodes.length) {
      ctx.addIssue({code: 'custom', message: '节点的 x、y 要么都写，要么都不写（自动排）', path: ['nodes']});
    }
    d.links.forEach((link, i) => {
      for (const end of ['from', 'to'] as const) {
        if (!ids.has(link[end])) ctx.addIssue({code: 'custom', message: `没有这个节点：${link[end]}`, path: ['links', i, end]});
      }
      if (link.from === link.to) ctx.addIssue({code: 'custom', message: '连线两头不能是同一个节点', path: ['links', i, 'to']});
    });
    const inside = (at: number | undefined) => at === undefined || (at >= d.startMs && at < d.endMs);
    d.nodes.forEach((n, i) => {
      if (!inside(n.atMs)) ctx.addIssue({code: 'custom', message: 'atMs 要落在这张图的 startMs–endMs 里', path: ['nodes', i, 'atMs']});
    });
    d.links.forEach((l, i) => {
      if (!inside(l.atMs)) ctx.addIssue({code: 'custom', message: 'atMs 要落在这张图的 startMs–endMs 里', path: ['links', i, 'atMs']});
    });
  });

// 顶部大字：一两行，第一行用 headline.color，最后一行用 headline.lastLineColor；endMs 不写停到口播结束
export const headlineSchema = z
  .strictObject({
    startMs,
    endMs: ms.optional().describe('结束时间；不写停到口播结束'),
    lines: z.array(words(12)).min(1, '至少一行').max(2, '最多两行').describe('一两行，每行最多 12 个字，最后一行用 headline.lastLineColor'),
  })
  .refine(openRange, timeRangeError);

const audioPath = mediaPath(['audio'], '音频要是 mp3、m4a、aac、wav、ogg、flac');

export type SoundName = (typeof SOUND_NAMES)[number];

export const soundSchema = z
  .strictObject({
    atMs: ms.describe('什么时候响'),
    sound: z.enum(SOUND_NAMES).optional().describe('内置音效：pop、whoosh、swish、ding、click、stamp（和 src 二选一）'),
    src: audioPath.optional().describe('客户的音频文件（和 sound 二选一）'),
    volume: volume.optional().describe('音量 0–1，不写按风格 audio.sfxVolume'),
  })
  .refine((s) => Boolean(s.sound) !== Boolean(s.src), {message: 'sound（内置音效）和 src（音频文件）写一个', path: ['sound']});

const noOverlap = <T extends {startMs: number; endMs?: number | undefined}>(items: readonly T[] | undefined) => {
  const sorted = [...(items ?? [])].sort((a, b) => a.startMs - b.startMs);
  return sorted.every((item, i) => i === 0 || sorted[i - 1]!.endMs === undefined || sorted[i - 1]!.endMs! <= item.startMs);
};

// 几个片型共用的字段
const styleRef = z
  .string()
  .regex(STYLE_REF, '风格写内置编号（clean、knowledge、variety、business）或客户模板编号 STY-XXXX')
  .optional()
  .describe('动画风格：内置 clean（缺省）、knowledge、variety、business，或客户模板 STY-XXXX');
const musicSchema = z
  .strictObject({src: audioPath.describe('客户提供的音频（mp3、m4a、aac、wav、ogg、flac）'), volume: volume.optional().describe('音量 0–1，不写按风格 audio.musicVolume')})
  .describe('配乐：循环，开头淡入、结尾淡出');
const soundsField = z.array(soundSchema).max(60, '音效最多 60 个').optional().describe('单个音效，最多 60 个；按事件自动配的音效在风格 audio.sfx 里');
const outroField = z
  .strictObject({
    text: words(30).describe('片尾那句话，最多 30 个字'),
    durationMs: z.number().finite().min(500).max(10000).optional().describe('片尾时长，缺省 2000，范围 500–10000'),
  })
  .optional()
  .describe('结束后接片尾卡');
const brandField = z
  .strictObject({
    name: words(20).optional().describe('账号名（片尾显示），最多 20 个字'),
    color: hexColor.optional().describe('品牌色 #RRGGBB，给了就代替风格的强调色 accent'),
  })
  .optional()
  .describe('账号名和品牌色');
const coverField = z
  .strictObject({
    title: words(16).optional().describe('封面大字，缺省用 title，最多 16 个字'),
    atMs: ms.optional().describe('取哪一刻的画面当封面底图，缺省 1000ms'),
  })
  .optional()
  .describe('封面（--cover）');

export const propsSchema = z
  .strictObject({
    template: z.literal('talking-head').optional().describe('片型：talking-head 口播包装（缺省，可以不写）'),
    style: styleRef,
    aRoll: mediaPath(['video'], '粗剪片要是视频文件（mp4、mov、webm……）').describe('粗剪片（mp4、mov、m4v、webm、mkv），竖屏横屏都行'),
    captions: relPath
      .refine((p) => p.toLowerCase().endsWith('.json'), '字幕要是 Caption[] 的 JSON 文件')
      .describe('字幕：Caption[] 的 JSON 文件 {text, startMs, endMs, timestampMs, confidence}'),
    title: words(16).describe('开头大标题，最多 16 个字；想指定两行在哪断，就在断开处写一个空格'),
    subtitle: words(24).optional().describe('副标题，最多 24 个字，和开头大标题一起出现'),
    highlights: z.array(highlightSchema).optional().describe('字幕高亮和强调大字'),
    inserts: z.array(insertSchema).optional().describe('插入图片或视频（全屏或画中画），图片上可以标注'),
    quotes: z
      .array(quoteSchema)
      .optional()
      .describe('原文摘录卡：文字或截图摘录，圈、划线、荧光笔标重点，下面标出处；放在资料区（配 layouts 的 avatar 版式最像“真人缩到角上讲原文”）'),
    cards: z.array(cardSchema).optional().describe('字卡'),
    layouts: z.array(layoutSchema).optional().refine(noOverlap, '版式段不能重叠').describe('版式段，不能重叠，每段至少 1000ms；段外是真人全屏'),
    progress: progressSchema.optional().describe('进度标签：一行“01 交付／02 权限／03 验收”，逐个点亮'),
    diagrams: z.array(diagramSchema).optional().describe('关系图'),
    headlines: z.array(headlineSchema).optional().describe('顶部大字，出现时顶部标题条收起'),
    music: musicSchema.optional(),
    sounds: soundsField,
    outro: outroField,
    brand: brandField,
    cover: coverField,
  })
  .describe('口播包装（talking-head）：粗剪片加字幕、标题、强调大字、字卡、插图、原文摘录卡等');

// 新片型（没有口播画面）：配音（voice）或配乐，可带字幕；时长不写按配音，没有配音按最后一张卡
const templateCommon = {
  style: styleRef,
  title: words(16).describe('开头大标题，最多 16 个字，停 title.durationMs 后收成顶部标题条'),
  subtitle: words(24).optional().describe('副标题，最多 24 个字'),
  voice: z
    .strictObject({src: audioPath.describe('配音音频（mp3、m4a、aac、wav、ogg、flac）'), volume: volume.optional().describe('音量 0–1，缺省 1')})
    .optional()
    .describe('配音（整条旁白），从第 0 毫秒开始放'),
  captions: relPath
    .refine((p) => p.toLowerCase().endsWith('.json'), '字幕要是 Caption[] 的 JSON 文件')
    .optional()
    .describe('配音的字幕：Caption[] 的 JSON 文件（时间按成片时间线）'),
  durationMs: z.number().finite().min(1000).max(600000).optional().describe('正片时长（不含片尾），毫秒；不写按配音时长，没有配音按最后一张卡的 endMs 再加 500'),
  music: musicSchema.optional(),
  sounds: soundsField,
  outro: outroField,
  brand: brandField,
  cover: coverField,
};

const noOverlapCards = <T extends {startMs: number; endMs: number}>(items: readonly T[]) => noOverlap(items);

export const quoteCardsPropsSchema = z
  .strictObject({
    template: z.literal('quote-cards').describe('片型：quote-cards 原文摘录卡'),
    ...templateCommon,
    cards: z
      .array(quoteSchema)
      .min(1, '至少 1 张卡')
      .max(12, '最多 12 张卡')
      .refine(noOverlapCards, '卡片时间不能重叠')
      .describe('原文摘录卡，1–12 张，时间不能重叠；每张是文字摘录（lines）或截图（image），带出处'),
  })
  .describe('原文摘录卡（quote-cards）：风格背景上一张张原文摘录（文字或截图），圈、划线、荧光笔标重点，标出处；可带配音、配乐、字幕');

export const dataCardsPropsSchema = z
  .strictObject({
    template: z.literal('data-cards').describe('片型：data-cards 数据卡片'),
    ...templateCommon,
    cards: z
      .array(dataCardSchema)
      .min(1, '至少 1 张卡')
      .max(12, '最多 12 张卡')
      .refine(noOverlapCards, '卡片时间不能重叠')
      .describe('数据卡片，1–12 张，时间不能重叠；每张可以有大数字、涨跌、对比条、说明和出处'),
  })
  .describe('数据卡片（data-cards）：风格背景上一张张数据卡（大数字滚动、涨跌、对比条）；可带配音、配乐、字幕');

export const PROPS_SCHEMAS = {
  'talking-head': propsSchema,
  'quote-cards': quoteCardsPropsSchema,
  'data-cards': dataCardsPropsSchema,
} as const;

/** props.json 里写的片型（不写是 talking-head）；写错了返回 null */
export const templateOf = (json: unknown): TemplateId | null => {
  const value = json && typeof json === 'object' && !Array.isArray(json) ? (json as {template?: unknown}).template : undefined;
  if (value === undefined) return DEFAULT_TEMPLATE;
  return (TEMPLATES as readonly unknown[]).includes(value) ? (value as TemplateId) : null;
};

/** 片型的 JSON Schema（带每个字段的中文说明），给 --print-props-schema */
export const propsJsonSchema = (template: TemplateId = DEFAULT_TEMPLATE) => z.toJSONSchema(PROPS_SCHEMAS[template], {unrepresentable: 'any'});

// 组合的 props：props.json 加上 vc-render 填的素材地址前缀和合并好的完整风格（props.json 里不能写这两个）
export const compositionSchema = propsSchema.extend({
  assetsBaseUrl: z.string().optional(),
  styleSpec: styleSchema.optional(),
});
export const quoteCardsCompositionSchema = quoteCardsPropsSchema.extend({assetsBaseUrl: z.string().optional(), styleSpec: styleSchema.optional()});
export const dataCardsCompositionSchema = dataCardsPropsSchema.extend({assetsBaseUrl: z.string().optional(), styleSpec: styleSchema.optional()});

export type PackagingProps = z.infer<typeof propsSchema>;
export type QuoteCardsProps = z.infer<typeof quoteCardsPropsSchema>;
export type DataCardsProps = z.infer<typeof dataCardsPropsSchema>;
export type AnyProps = PackagingProps | QuoteCardsProps | DataCardsProps;
export type CompositionInput = z.infer<typeof compositionSchema>;
export type QuoteCardsInput = z.infer<typeof quoteCardsCompositionSchema>;
export type DataCardsInput = z.infer<typeof dataCardsCompositionSchema>;
export type Insert = z.infer<typeof insertSchema>;
export type CardInput = z.infer<typeof cardSchema>;
export type Annotation = z.infer<typeof annotationSchema>;
export type QuoteInput = z.infer<typeof quoteSchema>;
export type QuoteMark = z.infer<typeof quoteMarkSchema>;
export type DataCardInput = z.infer<typeof dataCardSchema>;
export type Tone = (typeof TONES)[number];
export type LayoutSegment = z.infer<typeof layoutSchema>;
export type LayoutMode = 'full' | LayoutSegment['mode'];
export type ProgressInput = z.infer<typeof progressSchema>;
export type DiagramInput = z.infer<typeof diagramSchema>;
export type HeadlineInput = z.infer<typeof headlineSchema>;
export type SoundInput = z.infer<typeof soundSchema>;

export const captionSchema = z.object({
  text: z.string(),
  startMs: z.number().finite(),
  endMs: z.number().finite(),
  timestampMs: z.number().finite().nullable(),
  confidence: z.number().finite().nullable(),
  pageBreakAfter: z.boolean().optional(),
});

export const captionsFileSchema = z.array(captionSchema);

export const DEFAULTS = {
  fps: 30,
  width: 1080,
  height: 1920,
  outroMs: 2000,
  coverAtMs: 1000,
  insertMode: 'full' as const,
};

// zod 的报错整理成一行一条：“inserts[0].mode：……”
export const formatIssues = (error: z.ZodError): string[] =>
  error.issues.map((issue) => {
    const where = issue.path
      .map((key, i) => (typeof key === 'number' ? `[${key}]` : `${i ? '.' : ''}${String(key)}`))
      .join('');
    return `${where || '（顶层）'}：${issue.message}`;
  });
