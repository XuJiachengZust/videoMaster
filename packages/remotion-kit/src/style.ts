// 动画风格：一个风格就是一个对象，各图层（字幕、标题、强调大字、字卡、插入、片尾、封面）的颜色、字号字重、
// 位置、描边阴影、入场动画、转场、动效强度都从这里取。内置四种见 builtin-styles.ts；客户自己的模板写成
// operations/styles/STY-XXXX.json：{"name", "base": "<内置编号>", "overrides": {…}}，overrides 按本 schema 深合并到 base 上。
// 坐标都按 1080×1920 竖屏；取值范围已经把抖音界面遮挡挡在外面（顶部约 220px、底部约 380px、右侧按钮栏）。
// 每个字段的说明写在 .describe() 里，vc-render --print-style-schema 会原样输出；README“风格 schema”一节和这里一起改。
import {z} from 'zod';
import {BUILTIN_STYLES} from './builtin-styles.ts';
import {FONT_CHOICES_TEXT, FONT_IDS, LABEL_FONT_IDS} from './font-catalog.ts';

z.config(z.locales.zhCN());

export const BUILTIN_STYLE_IDS = ['clean', 'knowledge', 'variety', 'business'] as const;
export type BuiltinStyleId = (typeof BUILTIN_STYLE_IDS)[number];
export const DEFAULT_STYLE: BuiltinStyleId = 'clean';

// props.style 和 --style 能写的：内置编号或客户模板编号
export const STYLE_REF = /^(clean|knowledge|variety|business|STY-\d{4,})$/;
export const isBuiltinStyle = (id: string): id is BuiltinStyleId => (BUILTIN_STYLE_IDS as readonly string[]).includes(id);

const hex = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, '不是颜色，要写成 #RRGGBB');

const COLOR_HINT = '颜色：#RRGGBB；或 accent（强调色，props 给了 brand.color 就用品牌色）、accent2（第二强调色）、auto（按底色自动取黑或白）、transparent（不要）';
const colorHex = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, '不是颜色，要写成 #RRGGBB，或 accent、accent2、auto、transparent');
export const colorSchema = z.union([colorHex, z.enum(['accent', 'accent2', 'auto', 'transparent'])], {
  error: '不是颜色，要写成 #RRGGBB，或 accent、accent2、auto、transparent',
});
export type ColorRef = z.infer<typeof colorSchema>;

const color = (what: string) => colorSchema.describe(`${what}。${COLOR_HINT}`);
const num = (min: number, max: number, what: string) => z.number().finite().min(min).max(max).describe(`${what}（${min}–${max}）`);
const weight = (what = '字重') =>
  z.number().int().min(100).max(900).multipleOf(100, '字重是 100–900 的整百数').describe(`${what}（100–900 的整百数，400 常规、700 粗、900 最粗）`);
const opacity = (what: string) => num(0, 1, `${what}不透明度，0 全透明，1 不透明`);
const align = z.enum(['left', 'center']).describe('对齐：left 靠左，center 居中');
const family = (what: string) => z.enum(FONT_IDS).describe(`${what}字体，字体库编号：${FONT_CHOICES_TEXT}`);

// 内置音效（src/sfx/ 里的 wav，包里自带）
export const SOUND_NAMES = ['pop', 'whoosh', 'swish', 'ding', 'click', 'stamp'] as const;
const sfx = (when: string) =>
  z
    .enum([...SOUND_NAMES, 'none'])
    .describe(`${when}自动配的音效：pop 啵的一声，whoosh 呼的一声，swish 短促的唰，ding 叮，click 咔哒，stamp 盖章的闷响，none 不配`);

const stroke = (what: string) =>
  z
    .strictObject({color: color(`${what}颜色`), width: num(0, 24, `${what}粗细，像素（按最大字号算，字号自动缩小时等比缩），0 表示没有`)})
    .describe(what);
const shadow = (what: string) =>
  z.enum(['none', 'soft', 'hard', 'glow']).describe(`${what}：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光`);

export const animationSchema = z
  .strictObject({
    type: z
      .enum(['none', 'fade', 'rise', 'slide', 'pop', 'bounce', 'wipe'])
      .describe('入场方式：none 直接出现，fade 淡入，rise 从下往上淡入，slide 从左滑入，pop 缩放弹出，bounce 弹跳放大，wipe 从左往右擦出'),
    durationMs: num(0, 2000, '入场时长，毫秒'),
    bounce: num(0, 1, '弹性，0 不回弹，1 很弹（rise、slide、pop、bounce 有效）'),
    exitMs: num(0, 1000, '结束时淡出的时长，毫秒，0 直接消失'),
  })
  .describe('入场动画');
export type Animation = z.infer<typeof animationSchema>;

// 文字共有的几项
const textLook = (what: string) => ({
  fontWeight: weight(),
  color: color(`${what}字色`),
  stroke: stroke('描边'),
  outline: stroke('外描边（描边外面再包一圈，花字常用）'),
  shadow: shadow('文字阴影'),
});

export const styleSchema = z.strictObject({
  name: z.string().trim().min(1).max(60).describe('风格名字'),
  fonts: z
    .strictObject({
      title: family('标题、强调大字、字卡标题和数字、印章、封面的'),
      body: family('字幕、标题条、字卡要点、片尾的'),
      label: z
        .enum(LABEL_FONT_IDS)
        .describe(`编号、日期、出处、网址这类标签（字卡小标签和 index 编号、进度标签的编号、插入素材和原文摘录的出处）的字体：字体库编号（${FONT_CHOICES_TEXT}），或 mono 等宽（系统字体）`),
    })
    .describe('字体：字体库里的开源中文字体，渲染时从字体文件加载（vc-render --list-fonts 列出、--font-sheet 出样张）；smiley、huangyou、mashan 只适合大字，给 title 用'),
  colors: z
    .strictObject({
      accent: hex.describe('强调色 #RRGGBB；props 给了 brand.color 时用品牌色代替'),
      accent2: hex.describe('第二强调色 #RRGGBB'),
    })
    .describe('配色：其余颜色字段写 accent、accent2 就引用这里'),
  motion: z
    .strictObject({
      intensity: num(0, 2, '动作幅度倍数：0 几乎不动，1 默认，2 很夸张（影响位移、缩放的幅度）'),
      shake: num(0, 1, '强调大字出现时的抖动，0 不抖'),
      punchZoom: num(0, 0.3, '强调大字出现时口播画面推近多少，0.1 = 放大 10%，0 不推近'),
    })
    .describe('动效强度'),
  captions: z
    .strictObject({
      ...textLook('字幕'),
      y: num(1100, 1480, '字幕行的垂直中线，像素（抖音建议 1300–1500）'),
      align,
      fontSize: num(40, 96, '最大字号，像素（一页字多时自动缩小）'),
      maxChars: num(6, 16, '每页最多几个字（英文字母算半个），越小换页越快'),
      highlightColor: color('正在说的词、highlights 里的词（关键词）的字色'),
      alertColor: color('要害词（highlights 里 tone 是 alert 的词）的字色，第二种高亮色'),
      highlightCurrentWord: z.boolean().describe('是否逐词点亮正在说的词（false 时只高亮 highlights 里的词）'),
      highlightScale: num(1, 1.4, '高亮的字放大倍数，1 不放大'),
      background: z
        .strictObject({
          type: z.enum(['none', 'box', 'bar']).describe('字幕底：none 无，box 贴着字的圆角底，bar 横贯画面的条（下三分之一字幕条）'),
          color: color('底色'),
          opacity: opacity('底的'),
          radius: num(0, 60, '圆角，像素（box 有效）'),
          edge: z.boolean().describe('是否在底的左边（box）或上沿（bar）加一道强调色'),
        })
        .describe('字幕底'),
      enter: animationSchema.describe('每页字幕的入场'),
      reveal: z
        .strictObject({
          type: z.enum(['page', 'word']).describe('出字方式：page 整页一起出（按 enter），word 逐词往外蹦（说到哪个词哪个词出来）'),
          untilMs: num(0, 600000, '逐词出字只用到第几毫秒（开头几秒逐词、之后整页出），0 表示全片都逐词'),
        })
        .describe('字幕出字方式'),
    })
    .describe('字幕'),
  title: z
    .strictObject({
      ...textLook('大标题'),
      y: num(240, 700, '开头大标题块的上沿，像素'),
      align,
      fontSize: num(60, 140, '大标题最大字号，像素（字多时自动缩小，超过 10 个字分两行）'),
      rotate: num(-10, 10, '倾斜角度，度，负数往左倾'),
      durationMs: num(1500, 6000, '开头大标题停多久，毫秒，之后收成顶部标题条'),
      background: z
        .strictObject({
          type: z.enum(['none', 'shade', 'box', 'band']).describe('标题底：none 无，shade 顶部压暗渐变，box 字后面一块底板，band 横贯画面的横幅'),
          color: color('底色'),
          opacity: opacity('底的'),
          radius: num(0, 60, '底板圆角，像素（box 有效）'),
        })
        .describe('大标题的底'),
      enter: animationSchema.describe('大标题入场'),
      subtitle: z
        .strictObject({
          position: z.enum(['above', 'below']).describe('副标题在大标题上面（像栏目名）还是下面'),
          fontSize: num(28, 64, '字号，像素'),
          fontWeight: weight(),
          color: color('字色'),
          background: color('副标题的底色，transparent 只有字'),
          radius: num(0, 60, '底的圆角，像素'),
        })
        .describe('副标题（props.subtitle）'),
      bar: z
        .strictObject({
          show: z.boolean().describe('开头大标题之后要不要顶部标题条'),
          style: z.enum(['pill', 'tab', 'line']).describe('样子：pill 半透明圆角条，tab 栏目条（从屏幕左边伸出的色条），line 只有字和一道强调色细线'),
          y: num(236, 420, '上沿，像素（抖音顶部约 220px 被遮挡）'),
          fontSize: num(28, 60, '字号，像素'),
          fontWeight: weight(),
          color: color('字色'),
          background: color('底色'),
          opacity: opacity('底的'),
          accentColor: color('色点、色条、细线的颜色'),
        })
        .describe('顶部标题条'),
    })
    .describe('开头大标题和顶部标题条'),
  pop: z
    .strictObject({
      ...textLook('强调大字'),
      look: z.enum(['box', 'flower', 'line']).describe('样子：box 色块底，flower 花字（描边、外描边、硬投影，不要底），line 只有字、下面一道强调色线'),
      placement: z
        .enum(['free', 'belowCaptions'])
        .describe('放哪：free 按 pop.y（和画中画、字卡同时出现时挪到卡片上方）；belowCaptions 压在字幕下方（钩子的叠排：小字、字幕、大字自上而下，底部放不下时字幕和大字一起往上挪，不进抖音底部遮挡）'),
      y: num(480, 1240, '垂直中线，像素（placement 是 free 时用；和画中画、字卡同时出现时自动挪到卡片上方）'),
      fontSize: num(80, 200, '最大字号，像素（字多时自动缩小）'),
      background: color('色块底色（look 是 box 时有效）'),
      rotate: num(-15, 15, '倾斜角度，度'),
      minDurationMs: num(500, 3000, '至少停留多久，毫秒'),
      enter: animationSchema.describe('强调大字入场'),
      kicker: z
        .strictObject({
          fontSize: num(28, 64, '字号，像素'),
          fontWeight: weight(),
          color: color('字色'),
          background: color('底色，transparent 只有字'),
        })
        .describe('强调大字上方的小字（highlights[].kicker）；belowCaptions 时在字幕上方'),
    })
    .describe('强调大字（highlights 里 pop: true 的词）'),
  cards: z
    .strictObject({
      y: num(560, 1200, '卡片垂直中线，像素（卡片太高时自动缩小，不压到字幕和顶部标题条）'),
      width: num(600, 864, '卡片宽度，像素'),
      align,
      padding: num(24, 72, '内边距，像素'),
      radius: num(0, 60, '圆角，像素'),
      rotate: num(-6, 6, '倾斜角度，度'),
      background: color('卡片底色'),
      opacity: opacity('卡片底的'),
      border: stroke('边框'),
      shadow: shadow('卡片阴影'),
      header: z.enum(['none', 'band']).describe('标题放哪：none 和要点在同一块底上，band 放在卡片顶上的强调色横条里'),
      titleFontSize: num(36, 72, '标题字号，像素'),
      titleColor: color('标题字色'),
      itemFontSize: num(30, 60, '要点字号，像素'),
      itemWeight: weight('要点字重'),
      itemColor: color('要点字色'),
      bullet: z
        .enum(['number', 'index', 'dot', 'check', 'none'])
        .describe('要点前的符号：number 圆圈数字，index “01”式编号（标签字体），dot 圆点，check 对勾，none 不要（要点自己带 mark 时用 mark）'),
      bulletColor: color('符号颜色'),
      numberFontSize: num(80, 220, '关键数字（cards[].number）的字号，像素'),
      numberColor: color('关键数字的颜色'),
      enter: animationSchema.describe('卡片入场'),
      itemStaggerMs: num(0, 600, '要点一条一条出来的间隔，毫秒，0 表示一起出现'),
      labelColor: color('小标签（cards[].label，如“01 交付”）的字色，标签字体'),
    })
    .describe('字卡（props.cards）'),
  inserts: z
    .strictObject({
      transition: z
        .strictObject({
          type: z.enum(['cut', 'fade', 'zoom', 'slide', 'flash']).describe('全屏插入的转场：cut 硬切，fade 淡入淡出，zoom 放大进入，slide 从右滑入，flash 白闪'),
          durationMs: num(0, 1000, '转场时长，毫秒'),
        })
        .describe('全屏插入的转场'),
      imageZoom: num(0, 0.2, '插入图片缓慢推近的幅度，0.08 = 放大 8%'),
      caption: z
        .strictObject({color: color('字色'), background: color('底色'), fontSize: num(30, 56, '字号，像素')})
        .describe('插入素材的说明文字（inserts[].caption）'),
      pip: z
        .strictObject({
          borderColor: color('边框颜色'),
          borderWidth: num(0, 16, '边框粗细，像素'),
          radius: num(0, 60, '圆角，像素'),
          rotate: num(-6, 6, '倾斜角度，度'),
          shadow: shadow('卡片阴影'),
          frame: z.enum(['border', 'corners']).describe('边框样子：border 整圈边框，corners 四角括角（截图卡常用），颜色和粗细取 borderColor、borderWidth'),
        })
        .describe('画中画卡片'),
      source: z
        .strictObject({color: color('字色'), background: color('底色（画成半透明），transparent 只有字'), fontSize: num(20, 40, '字号，像素')})
        .describe('出处小字（inserts[].source），用标签字体，在素材左上角'),
    })
    .describe('插入的客户材料'),
  marks: z
    .strictObject({
      color: color('框选、圈、打钩、锁的颜色'),
      alertColor: color('打叉、虚线缺项框和问号、tone 是 alert 的标注和印章的颜色'),
      width: num(2, 16, '线宽，像素'),
      drawMs: num(0, 1500, '框、圈、勾、叉画出来用多久，毫秒，0 直接出现'),
      stamp: z
        .strictObject({
          color: color('印章颜色（tone 是 alert 时用 marks.alertColor）'),
          fontSize: num(32, 120, '最大字号，像素（按区域宽度自动缩小）'),
          fontWeight: weight(),
          rotate: num(-30, 30, '倾斜角度，度'),
        })
        .describe('印章（标注里的 stamp、cards[].stamp）：双线框加字，砸下来的动作'),
    })
    .describe('标注（inserts[].annotations、字卡要点的 mark）和印章'),
  stage: z
    .strictObject({
      background: z
        .strictObject({
          type: z.enum(['solid', 'gradient', 'grid', 'dots']).describe('背景：solid 纯色，gradient 上下渐变，grid 网格，dots 点阵'),
          color: color('底色（渐变的上端）'),
          color2: color('渐变到的颜色（下端），transparent 就是纯色；grid、dots 也能叠渐变'),
          lineColor: color('网格线、点的颜色'),
          lineOpacity: opacity('网格线、点的'),
          size: num(24, 200, '网格、点阵的间距，像素'),
          glow: color('画面中间偏上的一团光，transparent 不要'),
        })
        .describe('版式段（props.layouts）里真人不再铺满时露出的背景'),
      focusX: num(0, 1, '人在口播画面里的水平位置，0 最左，0.5 居中，1 最右（头像和下半屏框按它取景）'),
      focusY: num(0, 1, '人脸在口播画面里的垂直位置，0 最上，1 最下（一般 0.3–0.4）'),
      avatar: z
        .strictObject({
          x: num(120, 960, '头像中心的 x，像素'),
          y: num(330, 1300, '头像中心的 y，像素（在画面上半部时，资料放在它下面；下半部时放在它上面）'),
          size: num(140, 480, '头像直径（圆角方形的边长），像素'),
          shape: z.enum(['circle', 'rounded']).describe('形状：circle 圆形，rounded 圆角方形'),
          zoom: num(1, 4, '取景放大倍数：1 是口播画面整个宽度塞进头像，越大脸越大'),
          border: stroke('边框'),
          shadow: shadow('阴影'),
        })
        .describe('头像版式（layouts 里 mode 是 avatar）：真人缩成一个小头像'),
      split: z
        .strictObject({
          top: num(700, 1300, '下半屏框的上沿，像素（上面是放关系图、大字、资料的地方）'),
          bottom: num(1300, 1920, '下半屏框的下沿，像素（抖音底部约 380px 有遮挡，人在框里偏上就行）'),
          side: num(0, 240, '框离左右边的距离，像素（大了框就窄，两边露出背景）'),
          radius: num(0, 80, '圆角，像素'),
          zoom: num(1, 3, '取景放大倍数：1 是口播画面整个宽度塞进框，越大人越大'),
          border: stroke('边框'),
          shadow: shadow('阴影'),
        })
        .describe('上下分屏版式（layouts 里 mode 是 split）：真人放进下半屏的圆角框'),
      transitionMs: num(0, 1500, '真人画面在全屏、头像、下半屏框之间变换用多久，毫秒'),
    })
    .describe('版式（props.layouts）：背景、头像、下半屏框'),
  progress: z
    .strictObject({
      y: num(236, 1300, '进度标签这一行的上沿，像素（在画面上半部时资料放在它下面，下半部时放在它上面）'),
      align,
      fontSize: num(24, 56, '字号，像素'),
      fontWeight: weight(),
      color: color('没点亮时的字色'),
      background: color('没点亮时的底色'),
      opacity: opacity('没点亮时整个标签的'),
      activeColor: color('点亮后的字色'),
      activeBackground: color('点亮后的底色'),
      radius: num(0, 40, '圆角，像素'),
      enter: animationSchema.describe('整行入场'),
    })
    .describe('进度标签（props.progress）：“01 交付／02 权限／03 验收”，编号用标签字体，逐个点亮'),
  diagram: z
    .strictObject({
      nodeSize: num(80, 200, '节点图标的直径，像素（节点多时自动缩小）'),
      fontSize: num(28, 56, '节点名字的字号，像素'),
      textColor: color('节点名字和图标题的字色'),
      nodeColor: color('人、文件、普通节点的图标底色'),
      aiColor: color('数字员工节点的图标底色'),
      lineColor: color('连线颜色'),
      lineWidth: num(2, 12, '连线粗细，像素'),
      labelColor: color('连线上说明文字的字色'),
      labelBackground: color('连线上说明文字的底色'),
      panel: color('真人全屏时图区的底色，transparent 不要（头像、分屏版式下不画，底就是 stage.background）'),
      panelOpacity: opacity('图区底的'),
      enter: animationSchema.describe('节点入场'),
      drawMs: num(0, 1500, '连线画出来用多久，毫秒'),
      staggerMs: num(0, 1000, '没写 atMs 的节点、连线一个接一个出来的间隔，毫秒'),
    })
    .describe('关系图（props.diagrams）：人、数字员工、文件节点和带箭头的连线'),
  headline: z
    .strictObject({
      ...textLook('第一行'),
      y: num(236, 900, '大字块的上沿，像素'),
      align,
      fontSize: num(56, 140, '最大字号，像素（字多时自动缩小）'),
      lastLineColor: color('最后一行的字色（两行时）'),
      background: z
        .strictObject({
          type: z.enum(['none', 'shade', 'box']).describe('底：none 无，shade 顶部压暗渐变，box 字后面一块底板'),
          color: color('底色'),
          opacity: opacity('底的'),
        })
        .describe('顶部大字的底'),
      enter: animationSchema.describe('顶部大字入场'),
    })
    .describe('顶部大字（props.headlines）：一两行，出现时顶部标题条收起'),
  audio: z
    .strictObject({
      musicVolume: num(0, 1, '配乐（props.music）音量，口播是 1；配乐一般 0.08–0.2'),
      sfxVolume: num(0, 1, '音效音量（自动配的和 props.sounds 里没写 volume 的）'),
      sfx: z
        .strictObject({
          pop: sfx('强调大字出现时'),
          card: sfx('字卡、关系图、顶部大字出现时'),
          insert: sfx('插入素材出现时'),
          mark: sfx('标注、要点标记、关系图连线画上时'),
          stamp: sfx('印章盖上时'),
          step: sfx('进度标签点亮时'),
          layout: sfx('切换版式时'),
        })
        .describe('自动配的音效（包里自带，不用客户提供）'),
    })
    .describe('声音：配乐音量和自动音效'),
  grade: z
    .strictObject({
      brightness: num(0.5, 1.3, '亮度，1 原样，小于 1 压暗'),
      contrast: num(0.7, 1.5, '对比度，1 原样'),
      saturation: num(0, 1.5, '饱和度，1 原样，0 黑白'),
      vignette: num(0, 1, '暗角：四周压暗多少，0 不要'),
      tint: color('色调：往这个颜色偏，transparent 不偏'),
      tintOpacity: num(0, 0.6, '色调的强度，0 不偏'),
    })
    .describe('口播画面的调色（只调真人画面和封面底图，不调插入素材和文字）：想要暗调就压亮度、加暗角、往深蓝偏'),
  quote: z
    .strictObject({
      font: family('摘录正文、机构、文件名的（要像正式文件就用 sans 或 serif，不用艺术字）'),
      width: num(600, 960, '纸的宽度，像素（资料区放不下时整张等比缩小）'),
      paper: color('纸的底色'),
      ink: color('摘录正文和文件名的字色'),
      muted: color('机构、页脚小字的字色'),
      accent: color('纸顶上的色条、小标签底色'),
      fontSize: num(32, 72, '摘录正文的最大字号，像素（字多时自动缩小）'),
      radius: num(0, 40, '纸的圆角，像素'),
      rotate: num(-4, 4, '倾斜角度，度'),
      shadow: shadow('纸的阴影'),
      highlight: color('荧光笔（标注 type 是 highlight）的颜色，画成半透明'),
      backdrop: color('口播包装里摘录卡出现时盖在真人画面上的一层底色，transparent 不盖（头像、分屏版式下不盖）'),
      backdropOpacity: opacity('那层底色的'),
      enter: animationSchema.describe('纸的入场'),
    })
    .describe('原文摘录卡（口播包装的 props.quotes、quote-cards 片型）：像一张纸的原文摘录（文字或截图），圈、划线、荧光笔、框选重点，下面标出处；标注的线宽、颜色和印章按 marks'),
  data: z
    .strictObject({
      valueFontSize: num(120, 320, '大数字的最大字号，像素（字多时自动缩小）'),
      countMs: num(0, 3000, '大数字从起始值滚到目标值用多久，毫秒，0 直接出现'),
      upColor: color('涨的颜色（中国习惯红涨绿跌）'),
      downColor: color('跌的颜色'),
      barColor: color('对比条的颜色'),
      barHighlight: color('重点那一条（compare[].highlight）的颜色'),
      barTrack: color('对比条底槽的颜色（画成淡色），transparent 不要'),
      textColor: color('对比项的名字和数值、说明文字的字色'),
    })
    .describe('数据卡片（data-cards 片型）：大数字、涨跌、对比条；卡片的底、边框、圆角、宽度、标题、小标签、数字颜色和入场按 cards'),
  outro: z
    .strictObject({
      background: color('底色'),
      background2: color('渐变到的颜色，transparent 就是纯色'),
      glow: color('画面中间的光，transparent 不要'),
      nameColor: color('@账号名的字色'),
      avatarColor: color('头像圆的底色（头像里的字自动取黑或白）'),
      textColor: color('片尾那句话的字色'),
      avatar: z.boolean().describe('是否显示账号名首字的圆形头像'),
      enter: animationSchema.describe('片尾文字入场'),
    })
    .describe('片尾卡'),
  cover: z
    .strictObject({
      ...textLook('封面大字'),
      y: num(700, 1450, '封面大字块的垂直中线，像素（要在抖音裁 3:4 的范围 y 240–1680 里）'),
      align,
      fontSize: num(100, 180, '最大字号，像素（字多时自动缩小，最多三行）'),
      lastLineColor: color('最后一行的字色（只有一行时不用）'),
      rotate: num(-10, 10, '倾斜角度，度'),
      shade: num(0, 1, '底图压暗多少，0 不压暗'),
      background: z
        .strictObject({
          type: z.enum(['none', 'box']).describe('字后面的底：none 无，box 一块底板'),
          color: color('底色'),
          opacity: opacity('底的'),
          radius: num(0, 60, '圆角，像素'),
        })
        .describe('封面大字的底'),
    })
    .describe('封面'),
});

export type StyleSpec = z.infer<typeof styleSchema>;

// 客户模板文件：operations/styles/STY-XXXX.json
export const styleFileSchema = z.strictObject({
  name: z.string().trim().min(1, '要有名字').max(60),
  base: z.enum(BUILTIN_STYLE_IDS, {error: `要是内置风格之一：${BUILTIN_STYLE_IDS.join('、')}`}),
  overrides: z.record(z.string(), z.unknown(), {error: '要是一个对象 {…}'}).optional(),
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// 深合并：对象逐层合并，其余（数字、字符串、数组、null）直接替换
export const deepMerge = (base: unknown, overrides: unknown): unknown => {
  if (!isPlainObject(base) || !isPlainObject(overrides)) return overrides === undefined ? base : overrides;
  const result: Record<string, unknown> = {...base};
  for (const [key, value] of Object.entries(overrides)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    result[key] = deepMerge(base[key], value);
  }
  return result;
};

export const builtinStyle = (id: BuiltinStyleId): StyleSpec => structuredClone(BUILTIN_STYLES[id]);

const formatPath = (path: readonly PropertyKey[]) =>
  path.map((key, i) => (typeof key === 'number' ? `[${key}]` : `${i ? '.' : ''}${String(key)}`)).join('');

// 一条报错：“overrides.captions.color：不是颜色，要写成 #RRGGBB……（现在是 "red-ish"）”
const describeIssue = (prefix: string, issue: z.core.$ZodIssue) => {
  const path = formatPath(issue.path);
  const where = prefix && path ? `${prefix}.${path}` : prefix || path || '（顶层）';
  if (issue.code === 'unrecognized_keys') {
    return `${where}：没有这个字段 ${issue.keys.map((key) => JSON.stringify(key)).join('、')}（能写的字段见 vc-render --print-style-schema）`;
  }
  const input = (issue as {input?: unknown}).input;
  const shown =
    input === undefined || (typeof input === 'object' && input !== null)
      ? ''
      : `（现在是 ${JSON.stringify(input)}）`;
  return `${where}：${issue.message}${shown}`;
};

export type StyleFileResult =
  | {ok: true; name: string; base: BuiltinStyleId; spec: StyleSpec}
  | {ok: false; errors: string[]};

// 校验并合并一个风格文件（已经 JSON.parse 过的内容）。报错里的路径和文件里一致
export const parseStyleFile = (json: unknown): StyleFileResult => {
  const file = styleFileSchema.safeParse(json, {reportInput: true});
  if (!file.success) return {ok: false, errors: file.error.issues.map((issue) => describeIssue('', issue))};
  const merged = deepMerge(builtinStyle(file.data.base), {...(file.data.overrides ?? {}), name: file.data.name});
  const spec = styleSchema.safeParse(merged, {reportInput: true});
  if (!spec.success) return {ok: false, errors: spec.error.issues.map((issue) => describeIssue('overrides', issue))};
  return {ok: true, name: file.data.name, base: file.data.base, spec: spec.data};
};

// 风格 schema 的 JSON Schema（带每个字段的说明和取值范围），给 --print-style-schema
export const styleJsonSchema = () => z.toJSONSchema(styleSchema);

// 风格的全部叶子字段路径（README 对照、测试用）
export const styleFieldPaths = (spec: unknown = builtinStyle(DEFAULT_STYLE), prefix = ''): string[] =>
  isPlainObject(spec)
    ? Object.entries(spec).flatMap(([key, value]) => styleFieldPaths(value, prefix ? `${prefix}.${key}` : key))
    : [prefix];
