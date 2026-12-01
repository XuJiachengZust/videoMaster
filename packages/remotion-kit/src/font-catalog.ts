// 字体库的目录（纯数据，Node 和 Remotion 两边共用，不碰 DOM 和 node:*）。下载信息（来源、sha256、大小、授权）在
// fonts/fonts.json，两边的 id、name、family、file、use 由 test/fonts.test.ts 保证一致。
// 都是 SIL OFL 1.1 的开源字体；mono 不在字体库里，是系统等宽字体，只能用在 fonts.label。

export const FONT_IDS = ['sans', 'serif', 'wenkai', 'smiley', 'kuaile', 'huangyou', 'xiaowei', 'mashan'] as const;
export type FontId = (typeof FONT_IDS)[number];
export const LABEL_FONT_IDS = [...FONT_IDS, 'mono'] as const;
export type LabelFontId = (typeof LABEL_FONT_IDS)[number];

export const isFontId = (id: unknown): id is FontId => typeof id === 'string' && (FONT_IDS as readonly string[]).includes(id);

// 字体文件没加载时（没跑 npm run fonts、字缺字）退回的系统字体
const SANS = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", sans-serif';
const SERIF = '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Noto Serif SC", serif';
const KAI = `"Kaiti SC", "STKaiti", "KaiTi", ${SERIF}`;
// 等宽：编号、日期、网址；中文落到思源等宽（fonts-noto-cjk 带）或苹方
const MONO = '"SF Mono", "JetBrains Mono", Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "PingFang SC", monospace';

export type FontInfo = {
  id: FontId;
  // 中文名、一句话说明（schema 说明、--list-fonts、字体样张都用）
  name: string;
  short: string;
  use: string;
  // CSS font-family 名字和字体文件（fonts/files/ 下）
  family: string;
  file: string;
  // @font-face 的 font-weight：可变字体写实际范围；单字重的写满 100 900，粗字重时不让浏览器假加粗
  weight: string;
  fallback: string;
};

export const FONT_CATALOG: Record<FontId, FontInfo> = {
  sans: {
    id: 'sans',
    name: '思源黑体',
    short: '黑体',
    use: '端正清楚的黑体，什么都能用：字幕、要点、正文、原文摘录（可变字重 250–900）',
    family: 'Source Han Sans SC',
    file: 'SourceHanSansSC-VF.ttf.woff2',
    weight: '250 900',
    fallback: SANS,
  },
  serif: {
    id: 'serif',
    name: '思源宋体',
    short: '宋体',
    use: '稳重、有书卷气的宋体：商务、文化类标题，正式文件的原文摘录（可变字重 250–900）',
    family: 'Source Han Serif SC',
    file: 'SourceHanSerifSC-VF.ttf.woff2',
    weight: '250 900',
    fallback: SERIF,
  },
  wenkai: {
    id: 'wenkai',
    name: '霞鹜文楷',
    short: '楷体',
    use: '温和的楷体：讲故事、生活、情感、知识分享的标题和字幕（中等字重，视频里更清楚）',
    family: 'LXGW WenKai',
    file: 'LXGWWenKai-Medium.ttf',
    weight: '100 900',
    fallback: KAI,
  },
  smiley: {
    id: 'smiley',
    name: '得意黑',
    short: '窄斜黑体',
    use: '窄长的斜体黑，利落有劲：大标题、强调大字、封面（只适合大字）',
    family: 'Smiley Sans',
    file: 'SmileySans-Oblique.ttf.woff2',
    weight: '100 900',
    fallback: SANS,
  },
  kuaile: {
    id: 'kuaile',
    name: '站酷快乐体',
    short: '圆润艺术字',
    use: '圆润活泼的艺术字：轻松、亲和的标题、强调大字、字幕（约 7000 常用字，生僻字退回黑体）',
    family: 'ZCOOL KuaiLe',
    file: 'ZCOOLKuaiLe_400Regular.ttf',
    weight: '100 900',
    fallback: SANS,
  },
  huangyou: {
    id: 'huangyou',
    name: '站酷庆科黄油体',
    short: '粗壮艺术字',
    use: '方正粗壮的艺术字、很醒目：大标题、封面大字、带货（只适合大字）',
    family: 'ZCOOL QingKe HuangYou',
    file: 'ZCOOLQingKeHuangYou_400Regular.ttf',
    weight: '100 900',
    fallback: SANS,
  },
  xiaowei: {
    id: 'xiaowei',
    name: '站酷小薇',
    short: '标题宋',
    use: '清秀的标题宋：文艺、美食、生活方式的标题（约 7000 常用字，生僻字退回宋体）',
    family: 'ZCOOL XiaoWei',
    file: 'ZCOOLXiaoWei_400Regular.ttf',
    weight: '100 900',
    fallback: SERIF,
  },
  mashan: {
    id: 'mashan',
    name: '马善政毛笔楷书',
    short: '毛笔字',
    use: '毛笔书法：国风、传统文化、节日的标题和印章（只适合大字，约 7000 常用字）',
    family: 'Ma Shan Zheng',
    file: 'MaShanZheng_400Regular.ttf',
    weight: '100 900',
    fallback: KAI,
  },
};

// CSS font-family：字体库的字体在前，后面是退回的系统字体；mono 是系统等宽字体。认不出的编号按黑体
export const fontFamilyOf = (id: LabelFontId | string): string => {
  if (id === 'mono') return MONO;
  const info = isFontId(id) ? FONT_CATALOG[id] : FONT_CATALOG.sans;
  return `"${info.family}", ${info.fallback}`;
};

// 给 schema 说明用：“sans 思源黑体，serif 思源宋体，……”
export const FONT_CHOICES_TEXT = FONT_IDS.map((id) => `${id} ${FONT_CATALOG[id].name}`).join('，');
