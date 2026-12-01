# vc-studio：专家模式的工程命令

快速模式只写参数、调 `vc-render`；专家模式给一条视频建一个 Remotion 工程（`data/media/<CNT>/studio/`），用底座的元件摆场景、在 Remotion Studio 里逐帧看、点选、改。接口契约见 `docs/mvp.md`“Remotion 底座：快速模式和专家模式”，本文写实现上的细节。

- **不装依赖**：工程的 `node_modules` 是指向底座 `node_modules` 的符号链接，每次命令自动建、自动修；数字员工不跑 `npm install`、`npx remotion`。
- **和快速模式同一套画法**：底座元件（`elements/`）就是 `src/layers` 的图层包一层；`new --from props` 把 `edit/props.json` 按快速模式的同一套规则（`src/metadata.ts`、`src/scene.ts`、`src/layers/*`）展开成具体值，出来的画面和 `vc-render` 一致（验收时同一时刻逐帧比 SSIM 都是 1.000）。
- **Studio 由本命令起**：`vc-studio open` 在同一个进程里跑底座的 `@remotion/cli` Studio，只听 `127.0.0.1`，不联网查新版本；界面按本项目改过（清掉菜单、出片、文档和编程助手的入口，界面文字改中文，配色字体照 DESIGN.md），见“Studio 界面”。

## 工程结构

```
data/media/<CNT>/studio/
  project.json       {kit, remotion, from: "props"|"blank"|"adopt", composition, createdAt}；adopt 来的多一个 legacy（搬来时就有的源码文件）
  theme.json         {name, base, overrides}，格式同客户模板 STY 文件；换字体、配色只改这里（或 vc theme set）
  src/index.ts       生成的入口：最前面 import 桥接，再 setProjectTheme(theme.json)、registerRoot。不改
  src/Root.tsx       只注册合成（Main，--from props 时还有封面 Cover），时长、尺寸、帧率写具体值
  src/scenes/*.tsx   只摆元件：一个实例一处调用，文字、时间、位置写具体值
  src/elements/*.tsx 本片自己的元件（底座没有的才写）
  assets/            本片素材
  node_modules       → 底座的 node_modules（链接，不是安装）
  tsconfig.json      生成的：jsx 用 react-jsx（Remotion 的 esbuild 按它编译），paths 里 @vc/kit 指到本机底座
  package.json       生成的空壳：Remotion 认它所在目录为工程根，不列依赖
  .versions/NNN/     每一版的 src/ 和 theme.json，外加 version.json
  .compare/          改前改后对比图（runner 写）
```

工程里引底座：`import {Card, Captions} from '@vc/kit/elements'`（打包时 `@vc/kit` 指到底座目录，见 `studio/webpack.ts`）。只能 import 底座 `node_modules` 里有的包。

素材路径都相对工程目录：`assets/x.png`、`../edit/cut/a-roll.mp4`，不能跑出这条视频的目录 `data/media/<CNT>/`。打包时素材不进 bundle：出帧、出片、Studio 都由 vc-studio 起一个只读的本地素材服务（根是 `data/media/<CNT>/`），地址经环境变量 `REMOTION_VC_ASSETS` 交给页面，元件用 `assetUrl()` 换成地址。老工程 `public/` 里的文件照旧用 `staticFile()`。

## 命令

在工作区根目录跑，或设 `VC_WORKSPACE`。结果是 stdout 最后一行 JSON（`open` 是第一行），提示写 stderr；失败退出码非 0（参数不对 2，其余 1），原因写在 stderr。

```
vc-studio new <CNT> [--from props] [--force] [--style <风格>]
  → {project, from, composition, theme, elements, version}
  --from props：读 data/media/<CNT>/edit/props.json（只支持口播包装 talking-head；quote-cards、data-cards 片型报错，先用 vc-render），
    主题取 props.style（STY 读 $VC_WORKSPACE/operations/styles/），品牌色 brand.color 并进主题的强调色；
  不带 --from：空白工程，主题取 --style，没给就取 props.json 的 style，再没有用 clean；
  建好就存第 1 版；已有工程要 --force（先把现在的存一版再重建）。
vc-studio adopt <CNT>
  → {project, composition, theme: {name, base, overrides}, removed: {nodeModulesBytes}, fonts: [{file, from, families}], hardcoded, problems, version}
  把 data/media/<CNT>/remotion/ 删掉 node_modules、整个搬到 studio/；@fontsource、lxgw-wenkai-webfont 的 import 换成底座字体库
  （按老代码里的字体名注册，font-family 不用改）；theme.ts 的强调色和字体搬进 theme.json；入口最前面接桥接；
  stderr 报写死的字体、颜色（“文件:行 提示：…”，最多列 30 行，其余按文件汇总）。
vc-studio check <CNT> [--no-bundle]
  → 通过 {ok: true}（有提示时 {ok: true, hints}）；不通过退出码 1，stdout {ok: false, problems, hints}，stderr 每行“文件:行 问题”
vc-studio open <CNT> [--port <端口>]
  → 第一行 {url: "http://127.0.0.1:<端口>", port}，常驻（见下面“给 runner”）
vc-studio still <CNT> --frame <帧> --out <png|jpg> [--composition <合成>]
  → {out, frame, composition}（合成缺省是 project.json 的 composition）
vc-studio render <CNT> --out <mp4> [--cover <jpg>]
  → {out, durationMs, frames, cover?}；封面出 Cover 合成，没有就取第 1 秒那一帧；H.264 + AAC、BT.709，和 vc-render 一样；工作区有 .video-core/ 时记用量
vc-studio snapshot <CNT>   → {version, changed}（version 是数字；没改动 changed: false、version 是最近一版）
vc-studio versions <CNT>   → [{version, at, files}]（files 是比上一版改了的文件，删掉的前面带 -；at 是 +08:00 时间）
vc-studio restore <CNT> <版本>  → {version, saved}（版本写 3、003、v003；saved 是还原前先存的那一版）
vc-studio elements [--json]     底座元件清单：名字、中文名、用途、属性（类型、缺省值、中文说明）；--json 是一行 JSON 数组
                                [{name, tag, kind, summary, props: [{name, type, default?, description, editable}]}]
```

`elements` 不在契约的命令清单里：数字员工在工作区里读不到 App 里的这份 README，写场景前用它查元件和属性（数据直接从元件的 schema 和 `elements/catalog.ts` 生成）。

出帧、出片用的 Chrome Headless Shell 和缓存目录和 `vc-render` 共用（`VC_RENDER_CACHE`、`VC_RENDER_CACHE_READONLY`、`VC_BROWSER_EXECUTABLE`）。缓存目录里多了：`studio-bundle/<工程>/<指纹>/`（工程的 bundle，源码没变就复用）、`studio-webpack/`、`studio-webpack-dev/`（webpack 增量缓存，打包、Studio 用）、`studio-node/`（给 Node 用的底座函数，展开参数、元件清单用）。

## 规矩（check 查的）

- 场景（`src/scenes/`）和本片元件（`src/elements/`）里不写颜色值、字体名、字号字面量；单个实例要覆盖，只写在场景里调用处的 `style={{…}}` 里（`fontFamily` 写字体库编号或 `theme`，`color`、`backgroundColor` 写 `#RRGGBB` 或 `accent`、`accent2`、`auto`、`transparent`，`fontSize` 写数字）。
- 字体只用字体库编号：`sans`、`serif`、`wenkai`、`smiley`、`kuaile`、`huangyou`、`xiaowei`、`mashan`。
- 场景只摆元件：不写 `<div>` 这类标签；属性值写字面量，不抽常量、不写算式、不用循环和条件生成元件。
- 素材路径相对工程、文件存在、不跑出 `data/media/<CNT>/`；不写 `http(s)://` 地址；不 import Node 模块和底座里没有的包。
- 本片元件用 `Interactive.withSchema`（或底座的 `defineElement`）写，schema 每个字段有 `default` 和中文 `description`，样子从 `useTheme()`（或 `useLook`）取。
- 最后打包一遍，webpack 的报错也写成“文件:行 打包失败：…”。
- adopt 来的老工程：搬来时就有的文件（`project.json` 的 `legacy`）里写死的样式只当“提示”，不算不通过；新写的场景、元件照样守规矩。

## 主题和覆盖

`useTheme()` 返回 `{file, spec, palette}`：`spec` 是 theme.json 按底座风格 schema 合成的完整风格，`palette` 是强调色。元件不认识 theme.json 以外的样子来源。调用处的 `style` 里，元件 schema 里列了的 `style.fontFamily`、`style.fontSize`、`style.color`、`style.backgroundColor` 改的是这个实例自己那一份风格（比如字卡的 `style.fontSize` 改 `cards.titleFontSize`），其余（`translate`、`scale`、`rotate`、`opacity`）交给元件的根节点，Studio 拖动、缩放、旋转写的就是它们。

展开参数时，时间和让位后的位置写成具体值（`from`、`durationInFrames`、`area`、`y`、`hideDuring`、`punches`、自动配的 `<Sfx>`）；样子（颜色、字体、字号、动画、默认位置如 `captions.y`、`cards.y`）都跟主题走，`vc theme set` 改了全片跟着变。

时间单位：元件的 `from`、`durationInFrames` 是帧（30 帧一秒，从合成开头算）；子项的 `atMs`（要点标记、印章、图上标注、进度标签、关系图节点）是毫秒、从这个元件出现算起；`<ARoll>` 的 `layouts`、`<Captions>` 的 `highlights` 是毫秒、按口播时间线。

## 元件

全部属性用 `vc-studio elements` 看。每个元件都有 `name`、`from`、`durationInFrames`、`premountFor`、`style`；场景最外层用 `<Canvas>`（黑底、等字体加载完，不是可点选的元件）。

| 元件 | 中文名 | 做什么 |
| --- | --- | --- |
| `<ARoll>` | 口播画面 | 粗剪片；`layouts` 切头像、上下分屏版式，`punches` 强调大字时推近 |
| `<Captions>` | 字幕 | 逐词字幕 JSON，按主题分页、高亮（`highlights`）、出字；钩子叠排时让强调大字 |
| `<IntroTitle>` | 开头大标题 | 开头大标题和副标题 |
| `<TitleBar>` | 顶部标题条 | 大标题收起后常驻的标题条，`hideDuring` 段里让位 |
| `<Pop>` | 强调大字 | 蹦出来的大字和上方小字；`y` 是让开字卡、画中画后的中线 |
| `<Card>` | 字卡 | 小标签、大号数字、标题、要点（勾叉锁缺项）、印章 |
| `<QuoteCard>` | 原文摘录卡 | 文字或截图摘录，荧光笔、划线、圈重点，出处，印章 |
| `<DataCard>` | 数据卡 | 滚动的大数字、涨跌、对比条 |
| `<Insert>` | 插图 | 图片或视频：全屏切换或画中画，说明、出处、图上标注 |
| `<Mark>` | 标注 | 画面上任意位置框、圈、勾、叉、锁、印章 |
| `<Progress>` | 进度标签 | “01 交付 › 02 权限 › 03 验收”，到点亮起 |
| `<Diagram>` | 关系图 | 人、数字员工、文件节点和连线 |
| `<Headline>` | 顶部大字 | 顶部一两行大字 |
| `<Music>` | 配乐 | 循环、淡入淡出，音量缺省按主题 |
| `<Sfx>` | 音效 | 内置音效或自己的音频 |
| `<Outro>` | 片尾 | 账号头像、@账号名、一句话 |
| `<Cover>` | 封面 | 口播某一帧叠封面大字（`Cover` 合成里用） |

写本片元件：

```tsx
import type React from 'react';
import {forwardRef} from 'react';
import {ElementRoot, defineElement, useLook} from '@vc/kit/elements';

const BadgeInner = forwardRef<HTMLDivElement, {text: string; style?: React.CSSProperties}>(({text, style}, ref) => {
  const {spec, palette, rest} = useLook({fontFamily: 'fonts.title', color: 'cards.titleColor'}, style);
  // 颜色、字体、字号都从 spec、palette 取；ref 挂在自己画的那块上（Studio 的选中框按它）
  return <ElementRoot ref={ref} box={{left: 90, top: 300, width: 900, height: 120}} style={rest}>…</ElementRoot>;
});

export const Badge = defineElement({
  name: 'Badge',
  schema: {text: {type: 'string', default: '徽章', description: '徽章上的字'}},
  Component: BadgeInner,
});
```

（底座的新元件还要在 `elements/catalog.ts` 登记一行。）

## 给 runner：Studio 和桥接

**起**：`vc-studio open <CNT> [--port <端口>]`，cwd 是工作区根目录（或设 `VC_WORKSPACE`），环境变量带上 `REMOTION_VC_BRIDGE_URL`（runner 的地址）、`REMOTION_VC_BRIDGE_TOKEN`（这个 Studio 的一次性令牌）、`REMOTION_VC_PROJECT`（缺省是工程目录的绝对路径，建议传 CNT 编号）。不给 `--port` 时从 3100 起找空端口；给了但被占用就退出码 1。

**起好了**：stdout 第一行 `{"url":"http://127.0.0.1:<端口>","port":<端口>}`——这时页面和第一次打包都好了（实测冷启动约 3.5 秒）。之后 stdout 不再写东西，Studio 的日志都在 stderr。起不来退出码 1、原因在 stderr。

**停**：SIGTERM 或 SIGINT；或者 stdin 是管道时关掉它（EOF、关闭都算，runner 崩了 Studio 也会退）。Studio 跑在 vc-studio 自己的进程里，没有别的子进程，进程退出就全停了。退出码 0。

**桥接**（`studio/bridge.ts`，只在 open 起的 Studio 页面里、设了上面两个环境变量时生效）：请求都带 `X-VC-Bridge: <令牌>`，是跨源请求，runner 要回 `OPTIONS` 预检（允许 `Content-Type, X-VC-Bridge` 两个头）。

- 选中变了（选了别的元件、帧号变了、合成变了）就 `POST {BRIDGE}/api/studio-bridge/selection`，每 500ms 看一次；页面刚打开时发一次 `selection: null`：

  ```json
  {
    "project": "CNT-0001",
    "selection": {
      "frame": 210,
      "composition": "Main",
      "element": "<Card>",
      "name": "字卡：开头定生死",
      "label": "<Card> 字卡：开头定生死",
      "source": "src/scenes/Main.tsx:16",
      "sequenceId": "0.1543180130942574",
      "from": 198,
      "durationInFrames": 63,
      "box": {"x": 120, "y": 516, "width": 840, "height": 608}
    }
  }
  ```

  `element` 是元件名（从源码那一行认出来的），`name` 是调用处的 `name`，`label` 是“元件名 + name”（没写 name 时是“元件名 + 中文名”，如 `<Card> 字卡`），`source` 是工程相对的“文件:行”，`box` 是选中元件在画面里的位置（合成像素）。没选中时 `selection` 是 `null`。runner 的 `frame` 引用标签直接取 `frame`、`composition`、`label`、`source`。

- 取命令：`GET {BRIDGE}/api/studio-bridge/commands`，回 JSON 数组；同时只挂一个请求（可以长轮询），回来后过 1 秒再取。命令两种：`{id, type: "seek", frame, composition?}` 跳到某一帧（给了 composition 先切合成）；`{id, tool, input}` 直接调 Studio 的 WebMCP 工具（`seek_to_frame`、`select_composition`、`get_outlines`……）。
- 执行完：`POST {BRIDGE}/api/studio-bridge/result`，`{project, id, ok: true, result}` 或 `{project, id, ok: false, error}`。seek 的 result 是 `{currentFrame, currentContent}`。

## Studio 界面（studio/ui/）

`open` 起的 Studio 按本项目改过（清入口、界面文字改中文、配色字体），只在 `open` 的打包里生效（`open.ts` 接上；`still`、`render` 的 bundle 和 `vc-render` 不带，出的画面不变；桥接要的 WebMCP 工具、属性面板改值、时间线拖动写回源码、撤销重做都不动）。出片走数字员工和 `vc-studio render`，加东西靠和数字员工对话，所以：

- **清掉的**：顶栏的 Remotion logo、File／View／Composition／Tools／Help 菜单、项目名“studio”和“在 Cursor／编辑器里打开”的下拉、设置齿轮；播放条右边的 Render、左栏合成上悬停出现的渲染按钮和“Search...”（快速切换里能搜 Remotion 文档、跑全部菜单命令）；右栏的 Jobs 标签、合成检查器的 Actions 一节（Add Solid／text／asset／composition、Generate with agent、Browse Elements）；检查器里元件名上去 Remotion 文档的链接、“给 agent 复制上下文”；弹窗和出错浮层里的 Agent Skill 提示、“在 Claude Code／Codex 里打开”、“去 GitHub 提 issue”；问 AI（⌘I）。元件检查器“操作”里的“动态模糊／HTML-in-canvas”包一层（会 npm 装包）、Pre-compose、视频的去背景／拆声音／生成字幕（下载 AI 模型）。右键菜单和下拉统一过一遍，拿掉出片、文档、元件库、编程助手、云服务（Remotion Convert、ChatGPT 标注）、在编辑器／新窗口里打开、新建合成和文件夹、时间线空白处的 Add <Solid>／Add asset、Add effect、Disable interactivity（关了就没法在画面上点选）的项。会打开这些界面的快捷键（R、N、⌘K、?、⌘I）用 Remotion 自己的 `Config.setKeyboardShortcuts` 关掉。
- **留着的**：画面和播放控制（Render 除外）、时间线、选中元件后的属性面板和元件自己的“操作”（在这里切开、定格、复制一份、拆掉外层、删除）、撤销重做、左右栏开关、合成的标签页。
- **界面文字中文**：右栏标题（元件、整个画面……）、分区（属性、位置和变换、文字、背景、裁切、布局、操作、基本信息）、属性名（Remotion 属性定义里的 description：偏移、缩放、旋转、不透明度、变换中心、播放速度、裁切四边、提前加载……，`@remotion/media` 的音量、静音等也改）、播放条和顶栏的提示（适应窗口、循环播放、静音、起点终点、撤销重做、收起左栏……）、时间线和右键菜单（复制一份、在这里切开、定格这一帧、拆掉外层、删除……）、左栏（画面、素材、排序）、空状态和常见提示。元件名（`<Card>`）、源码位置（`Main.tsx:16`）、数值和单位不动；拿来比较的字符串不碰（裁切时提示的原因 Source end、字体来源 Google Fonts、复制画面的菜单项按英文认 id、拿来找元素的 aria-label 等），所以这些地方和不常见的出错提示、确认框、撤销记录、渲染相关的弹窗（已经进不去）还是英文。
- **配色和字体**：照 `apps/web/DESIGN.md`。面板 Shelf、输入框和浮层 Raised、字 Ink → Muted → Faint、分隔线是半透明白的发丝线，画面后面是 Monitor 纯黑；唯一的强调色是信号橙 `#ff7a1a`（画面上的选中框、播放头、时间线上选中的元件条和元件名、数值、开关、拖放提示），时间线上普通元件条、音视频条换成中性灰；标签页选中用 Ink（同网页的标签）；右键菜单和下拉是 Raised 底、发丝线描边、12px 圆角、网页的 `--lift` 投影；界面字是中文黑体栈，等宽只给时间码和代码。

怎么做的：

- **颜色**：Studio 4.0.539 的颜色本来就是 `:where(:root)` 上的 `--remotion-studio-*` 变量（零优先级，特意留给主题盖）。`ui/theme.ts` 作为额外的 webpack 入口（放在 Studio 起界面之前）往 `<head>` 加一段样式，在 `:root` 上重设这些变量，另设 `--vc-studio-*` 给补丁用；只挑 Studio 自己的类名（`.css-reset` 这些界面根节点、分隔条、滚动条），不给 `html`、`body` 设字体——合成画面也渲染在这个页面里，画面里没写字体的字会继承。
- **组件、写死的蓝和字体、界面文字**：`@remotion/studio` 给浏览器的 ESM 是 bun 打成的几个大块（`dist/esm/index-*.mjs`），组件不是单独的模块，`NormalModuleReplacementPlugin`、alias 换不到组件这一级，所以 `ui/patch-loader.cjs` 在打包时给 `ui/patches.cjs` 里列的模块（这几个块、`@remotion/studio-shared`、`remotion` 和 `@remotion/media` 的 ESM）套“文件 + 原文 → 新文”，文件按 `node_modules` 下的相对路径认。去掉组件的做法是把 `var X = …` 换成一个什么都不画的组件（原来的留着不调用）。中文是一张表：每条原文都带键名（`label:`、`children:`、`"aria-label":`、`description:`）或整句上下文，代码里同名的标识符不会被改到。每条都写了为什么改。
- **升级 Remotion**：`test/studio-ui.test.ts` 逐条核对原文在装好的包里刚好出现 `count` 次、依次套完每条也都对得上（补丁之间不互相改到）、套完还是合法的 ES 模块；版本一变这个测试先挂，照新版的 `dist/esm` 改 `find`（块的文件名带哈希，也要跟着改）。运行时某条没对上，loader 跳过它、往 stderr 写一行 `vc-studio：Studio 界面补丁 … 没套上`，Studio 照样能开，那一处保持原样。
- **生效**：补丁的指纹放进 loader 的 options，Remotion 按整个 webpack 配置算缓存版本，改了补丁会重新打包。改动在 Studio 启动时装上，正开着的 Studio 要停了重开（工作台里收起再打开）。

## 测试

- `npm test` 里的 `test/studio-ui.test.ts`：Studio 界面补丁对得上装好的包、套完是合法的模块、界面文字改成了中文（拿来比较的字符串没动）、菜单过滤、只挂在 `open` 的打包上、样式定义了补丁用到的变量、关掉的快捷键 Remotion 认。
- `npm test` 里的 `test/studio.test.ts`：场景代码生成、品牌色并进主题、桥接认选中、规矩检查、版本、老工程主题、元件 schema 都有 default 和中文说明、`--from props` 展开（要 ffmpeg）。
- `node --test --test-timeout=1800000 test/studio.smoke.ts`（几分钟，设 `VC_STUDIO_SMOKE_OUT=<目录>` 留产物）：造假工作区 → `new --from props`（不装依赖）→ `check`（抓出写死的颜色）→ `still` 和 `vc-render --still` 同一时刻比 SSIM → `render` 出片 → 版本 → `open`（计时）+ 无头浏览器点字卡，确认桥接 POST 了选中信息 → c003 老工程复制一份 `adopt` 后出帧。
