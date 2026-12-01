// 元件清单和字体库编号（纯数据，Node 这边的 vc-studio check、测试、README 也读它）。
// 加元件时在这里登记一行，元件文件里用 defineElement({name}) 对上。

// 字体库编号（docs/mvp.md“字体库”，底座 src/font-catalog.ts）；mono 只能用在主题的 fonts.label
export {FONT_IDS} from '../src/font-catalog.ts';

// 不在 schema 里（Studio 属性面板改不了、只能在场景里写）的属性
export type PropDoc = {name: string; type: string; description: string};

export type ElementEntry = {
  // 组件名，场景里写 <Card …/>
  name: string;
  // 中文名：Studio 桥接拼引用标签“<Card> 字卡”用
  kind: string;
  summary: string;
  // 这个元件在 elements/ 下的文件
  file: string;
  props?: PropDoc[];
};

// 每个元件都有的属性（Interactive.withSchema 的 wrapInSequence 加的）
export const COMMON_PROPS: PropDoc[] = [
  {name: 'name', type: 'string', description: '实例名字，Studio 时间线上显示，如“字卡：开头定生死”'},
  {name: 'from', type: 'number', description: '第几帧出现（30 帧一秒，从合成开头算），缺省 0'},
  {name: 'durationInFrames', type: 'number', description: '停多少帧'},
  {name: 'premountFor', type: 'number', description: '提前多少帧预载（视频素材写 30）'},
  {
    name: 'style',
    type: 'object',
    description:
      '单个实例覆盖主题，只写这个元件 schema 里列了的 style.* 几项（fontFamily 写字体库编号、fontSize 像素、color 和 backgroundColor 写 #RRGGBB 或 accent、accent2）；另可写位移 translate、缩放 scale、旋转 rotate、不透明度 opacity',
  },
];

const AREA: PropDoc = {name: 'area', type: '{top, bottom}', description: '能占的上下范围（像素）；不写按主题算（展开参数时按版式、进度标签、顶部大字算好写进来）'};
const STAGE: PropDoc = {name: 'stage', type: "'full' | 'avatar' | 'split'", description: '这时真人画面的版式，缺省 full'};

export const ELEMENT_CATALOG: ElementEntry[] = [
  {name: 'ARoll', kind: '口播画面', file: 'ARoll.tsx', summary: '真人口播（粗剪片）；layouts 切头像、上下分屏版式，punches 推近', props: [
    {name: 'layouts', type: "{startMs, endMs, mode: 'avatar' | 'split'}[]", description: '版式段（毫秒，从元件出现算起）：avatar 真人缩成头像、split 放进下半屏框，段外全屏'},
    {name: 'punches', type: '{from, durationInFrames}[]', description: '推近段（帧，从元件出现算起），推多少按主题 motion.punchZoom'},
  ]},
  {name: 'Captions', kind: '字幕', file: 'Captions.tsx', summary: '逐词字幕（Caption[] JSON），按主题分页、高亮关键词和要害词、出字', props: [{name: 'highlights', type: "{text, startMs, endMs, pop?, tone?: 'key' | 'alert', kicker?}[]", description: '高亮词（毫秒，按口播时间线）；pop 的在钩子叠排时让字幕上移'}]},
  {name: 'IntroTitle', kind: '开头大标题', file: 'Title.tsx', summary: '开头的大标题，可带副标题（栏目名或副题）'},
  {name: 'TitleBar', kind: '顶部标题条', file: 'Title.tsx', summary: '开头大标题收起后常驻顶部的标题条，hideDuring 段里让位', props: [{name: 'hideDuring', type: '{from, to}[]', description: '这几段收起让位（帧，从元件出现算起），比如顶部大字出现的时候'}]},
  {name: 'Pop', kind: '强调大字', file: 'Pop.tsx', summary: '蹦出来的强调大字，可带上方小字（kicker）'},
  {name: 'Card', kind: '字卡', file: 'Card.tsx', summary: '小标签、大号数字、标题、要点（可带勾叉锁缺项标记）、印章', props: [
    {name: 'items', type: "(string | {text, mark?: 'check' | 'cross' | 'lock' | 'missing', atMs?})[]", description: '要点，最多 4 条；atMs 从卡片出现算起（毫秒）'},
    {name: 'stamp', type: "{text, atMs?, tone?: 'key' | 'alert'}", description: '盖在卡上的印章'},
    AREA,
  ]},
  {name: 'QuoteCard', kind: '原文摘录卡', file: 'QuoteCard.tsx', summary: '一张“纸”：原文截图或文字，圈、划线、荧光笔标重点，下面写出处', props: [
    {name: 'lines', type: 'string[]', description: '文字摘录：原文一段一项（最多 6 段），和 image 二选一'},
    {name: 'marks', type: "({text, type?: 'highlight' | 'underline' | 'circle' | 'box' | 'strike', atMs?, tone?} | {type, x, y, w, h, atMs?, text?, tone?})[]", description: '重点标注：文字摘录按原文片段标，截图按占图宽高的比例标；atMs 从卡片出现算起'},
    {name: 'stamp', type: "{text, atMs?, tone?}", description: '盖在纸右下角的印章'},
    AREA,
  ]},
  {name: 'DataCard', kind: '数据卡', file: 'QuoteCard.tsx', summary: '滚动的大数字、涨跌、对比条，说明和出处', props: [
    {name: 'value', type: '{number, from?, decimals?, prefix?, suffix?}', description: '大数字：从 from 滚到 number'},
    {name: 'change', type: '{value, suffix?, label?}', description: '涨跌：37 是涨 37，-12 是跌 12'},
    {name: 'compare', type: '{label, value, display?, highlight?}[]', description: '对比条，2–5 项'},
    AREA,
  ]},
  {name: 'Insert', kind: '插图', file: 'Insert.tsx', summary: '客户的图片或视频：全屏切换或画中画，可带说明、出处和标注', props: [
    {name: 'annotations', type: "{type, x, y, w, h, atMs?, text?, tone?}[]", description: '图上的标注（按占图宽高的比例；atMs 从图出现算起）：box、circle、dashed、check、cross、lock、stamp、highlight、underline、strike'},
    AREA,
    STAGE,
  ]},
  {name: 'Mark', kind: '标注', file: 'Overlays.tsx', summary: '在画面上框、圈、打钩打叉、加锁、盖印章'},
  {name: 'Progress', kind: '进度标签', file: 'Overlays.tsx', summary: '一行“01 交付 › 02 权限 › 03 验收”，各自到点亮起', props: [{name: 'items', type: '{text, atMs}[]', description: '标签和点亮时间（毫秒，从元件出现算起，按顺序），2–5 个'}]},
  {name: 'Diagram', kind: '关系图', file: 'Overlays.tsx', summary: '人、数字员工、文件节点和带箭头的连线，一个个出来', props: [
    {name: 'nodes', type: "{id, label, kind?: 'person' | 'ai' | 'doc' | 'plain', x?, y?, atMs?}[]", description: '节点（x、y 是图区里的位置 0–1，都不写就自动排；atMs 从图出现算起）'},
    {name: 'links', type: '{from, to, label?, dashed?, atMs?}[]', description: '连线'},
    AREA,
  ]},
  {name: 'Headline', kind: '顶部大字', file: 'Overlays.tsx', summary: '顶部一两行大字，最后一行用主题的 lastLineColor'},
  {name: 'Music', kind: '配乐', file: 'Media.tsx', summary: '循环的配乐，开头淡入、结尾淡出'},
  {name: 'Sfx', kind: '音效', file: 'Media.tsx', summary: '一声音效：内置的 pop、whoosh、swish、ding、click、stamp，或自己的音频文件'},
  {name: 'Outro', kind: '片尾', file: 'Media.tsx', summary: '账号头像、@账号名、一句话'},
  {name: 'Cover', kind: '封面', file: 'Media.tsx', summary: '口播某一帧当底图，叠封面大字'},
];

export const elementEntry = (name: string): ElementEntry | undefined => ELEMENT_CATALOG.find((e) => e.name === name);
