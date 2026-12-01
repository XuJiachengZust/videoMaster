# remotion-kit

全局唯一的 Remotion 底座（Remotion 4.0.539 锁死）：主题（风格）、字体库、片型、图层；快速模式的渲染命令 `vc-render`，专家模式的工程命令 `vc-studio`（`studio/`、`elements/`，另见那边的说明）。

`vc-render` 把 `props.json` 按选定的**动画风格**做成 1080×1920、30fps、H.264 + AAC 的成片，可选再出一张 1080×1920 的封面；也能出某一刻的一帧、风格预览图、字体样张，校验和打印风格、打印 props 的 JSON Schema。片型（`template`）有三种：

- `talking-head`（缺省）口播包装：粗剪片加字幕、标题、强调大字、字卡、插入素材、**原文摘录卡**，还能换版式（真人缩成头像或放进下半屏框，露出网格等背景）、在截图和字卡上做标注和盖章、进度标签、关系图、顶部大字、配乐和音效、口播画面调色；
- `quote-cards` 原文摘录卡：风格背景上一张张原文摘录（文字或截图），圈、划线、荧光笔标重点，标出处；
- `data-cards` 数据卡片：大数字滚动、涨跌、对比条。

新片型没有口播画面，可以带配音或配乐和字幕。所有文字都用**字体库**里的 8 款开源中文字体（见“字体库”），风格里写编号。接口见 [docs/mvp.md](../../docs/mvp.md)“包装参数”“动画风格和模板”“Remotion 底座：快速模式和专家模式”。

## 命令

```
vc-render --props <props.json> --assets <目录> --out <成片.mp4> [--cover <封面.jpg>]   渲染成片（和封面），三种片型都是这一条
vc-render --still --props <props.json> --assets <目录> --at-ms <毫秒> --out <帧.jpg|png>  出这份参数在某一刻的一帧
vc-render --preview --style <编号> --out <预览.jpg> [--frame <图片或视频> --at-ms <毫秒>] [--layout avatar|split] 风格预览图
vc-render --check-style <风格.json>      校验客户模板文件
vc-render --print-style <编号>           打印完整风格（内置，或 STY-XXXX 合并到 base 后的结果）
vc-render --print-style-schema           打印风格的 JSON Schema（每个字段的说明、取值范围）
vc-render --print-props-schema [--template <片型>]  打印 props.json 的 JSON Schema（带中文说明；片型缺省 talking-head）
vc-render --list-fonts                   字体库：每款字体的编号、名字、用途、授权、文件在不在
vc-render --font-sheet --out <样张.jpg|png>  出一张字体样张（每款字体的名字和两句样例）
vc-render --prepare                      打 bundle、准备浏览器、生成内置风格预览图 previews/<编号>.jpg
```

- 风格编号：内置 `clean`、`knowledge`、`variety`、`business`；客户模板 `STY-XXXX`，从 `$VC_WORKSPACE/operations/styles/<编号>.json` 读（`VC_WORKSPACE` 缺省当前目录）。`--preview` 的 `--style` 也可以直接给一个 `.json` 路径，预览还没登记的模板。`--layout avatar` 出头像版式的样子（背景、头像、进度标签、带标记和印章的字卡、两种高亮色的字幕），`--layout split` 出上下分屏版式（下半屏框、顶部大字、关系图）。
- 成功：退出码 0，stdout 最后一行是一行 JSON（路径都是绝对路径），进度和提示写 stderr：

  | 命令 | stdout 的 JSON |
  | --- | --- |
  | 渲染 | `{"out", "durationMs", "frames", "cover"?}` |
  | `--still` | `{"out", "atMs", "frame"}`：`frame` 是 `--at-ms` 对应的帧（30fps，超过片长取最后一帧），`atMs` 是这一帧的实际时间 |
  | `--preview` | `{"out", "style", "name", "layout"?}` |
  | `--check-style` | `{"ok": true, "name", "base"}` |
  | `--print-style` | `{"id", "kind": "builtin"\|"custom", "name", "base"?, "file"?, "style": {完整风格}}` |
  | `--print-style-schema` | JSON Schema |
  | `--print-props-schema` | JSON Schema（这个片型 props.json 的每个字段、取值范围和中文说明；工作区 Skill 照它写 props） |
  | `--list-fonts` | `[{"id", "name", "use", "license", "available"}]`（`available`：字体文件在不在） |
  | `--font-sheet` | `{"out", "missing": [缺文件的字体编号]}` |
  | `--prepare` | `{"bundle", "browser", "chromeMode", "previews": {"<编号>": "<路径>"}}` |

- 失败：退出码 2（参数不对）或 1（其余），原因写 stderr，stdout 不输出 JSON。风格文件不对时 stderr 一行一个字段，写明哪个字段、为什么、现在的值，如：

  ```
  vc-render：失败：风格文件 …/STY-0003.json 不对：
    overrides.captions.color：不是颜色，要写成 #RRGGBB，或 accent、accent2、auto、transparent（现在是 "red-ish"）
    overrides.captions.y：数值过大：期望 number <=1480（现在是 1700）
    overrides：没有这个字段 "caption"（能写的字段见 vc-render --print-style-schema）
  ```

- 渲染前先在 Node 里查一遍：片型、props 结构、路径、文件在不在、字幕是不是 `Caption[]`、风格能不能读到，出错直接指出字段（如 `inserts[0].src：找不到文件 …`、`style：找不到风格文件 …`、`cards[0].marks[0].text：原文里找不到“…”`）。字卡和插入素材时间重叠、用到的字体文件缺失等只提示，不中断。
- 成片、封面、预览图先写到同目录的 `.<名字>.rendering-<pid>.<扩展名>`，成功才改名，失败会删掉。
- `--verbose` 多打印 bundle、浏览器路径和浏览器日志。

| 环境变量 | 说明 |
| --- | --- |
| `VC_WORKSPACE` | 工作区根目录，缺省当前目录。`STY-XXXX` 从它下面的 `operations/styles/` 读；有 `.video-core/` 时每次渲染成片往 `.video-core/usage.jsonl` 追加一行 `{"ts", "kind": "render", "seconds", "durationMs"}`（`seconds` 成片时长，`durationMs` 这次渲染用的时间，`ts` 带 `+08:00`）；预览图不记 |
| `VC_BROWSER_EXECUTABLE` | Chrome／Chromium 路径（容器里是 Debian 的 chromium）。不给就把本平台的 Chrome Headless Shell 157.0.8080.0 从 npmmirror 下到缓存目录 |
| `VC_CHROME_MODE` | `headless-shell` 或 `chrome-for-testing`。缺省按文件名判断：名字里有 headless-shell 的按 headless-shell，其余（完整版 Chrome／Chromium）按 chrome-for-testing |
| `VC_RENDER_CACHE` | 缓存目录（bundle 和浏览器）。缺省依次试 `<包目录>/.cache`、`~/.cache/vc-render`。做好的缓存在只读目录里也能用 |
| `VC_RENDER_CACHE_READONLY` | 只读缓存目录（桌面 App 里是 `Resources/render-cache`，构建时 `--prepare` 备好）。最先查它，命中就用，从不往里写；设了它就当包装在只读安装里：不往 `<包目录>/.cache`、`<包目录>/node_modules/.cache`（webpack 缓存）和 `previews/` 写，要新建缓存只写 `VC_RENDER_CACHE` 或 `~/.cache/vc-render` |
| `VC_RENDER_CONCURRENCY` | 同时渲染几帧，缺省由 Remotion 按 CPU 决定 |

## props.json

路径都相对 `--assets` 目录（一般是 `data/media/CNT-XXXX/edit/`），不能是绝对路径，也不能用 `..` 跑出这个目录。多写、拼错的字段会报错，不会悄悄忽略。字数都是英文字母、数字算半个。每个字段的完整说明和取值范围以 `vc-render --print-props-schema [--template <片型>]` 为准，下面是口播包装（`talking-head`）的；新片型见后面“新片型”。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `template` | | 片型：`talking-head`（缺省，可以不写）、`quote-cards`、`data-cards` |
| `aRoll` | 是 | 粗剪片（mp4、mov、m4v、webm、mkv），竖屏横屏都行 |
| `captions` | 是 | `Caption[]` 的 JSON（`talking_cut.py captions` 的输出）：`{text, startMs, endMs, timestampMs, confidence}`，可带 `pageBreakAfter` |
| `title` | 是 | 开头大标题，最多 16 个字。想指定两行在哪断，就在断开处写一个空格 |
| `style` | | 动画风格：`clean`（缺省）、`knowledge`、`variety`、`business` 或 `STY-XXXX`，见下面“动画风格” |
| `subtitle` | | 副标题，最多 24 个字，和开头大标题一起出现（知识卡片、商务稳重放在大标题上面，像栏目名） |
| `highlights` | | `[{text, startMs, endMs, pop?, tone?, kicker?}]`：字幕里这段时间内的这个词（最多 12 个字）用高亮色；`tone` 是 `key`（缺省，关键词，`captions.highlightColor`）或 `alert`（要害词，`captions.alertColor`）；`pop: true` 时弹出强调大字，`kicker` 是强调大字上方的小字（最多 12 个字，只配 `pop`） |
| `inserts` | | `[{src, startMs, endMs, mode?, caption?, source?, annotations?}]`：插入图片（jpg、png、webp、avif、gif、bmp、svg）或视频。`mode` 是 `full`（缺省，全屏切换）或 `pip`（画中画）；`caption` 最多 20 个字；`source` 是出处小字（来源、日期、网址，最多 30 个字，用标签字体，画中画写在卡片下面）；`annotations` 是图上的标注，见下表 |
| `quotes` | | 原文摘录卡 `[{startMs, endMs, lines \| image, source, label?, org?, heading?, footnote?, marks?, stamp?}]`，见下面“原文摘录卡”。放在资料区；配 `layouts` 的 `avatar` 版式就是“真人缩到角上讲原文”（CNT-0005 那种） |
| `cards` | | 字卡 `[{startMs, endMs, label?, title?, items, number?, stamp?}]`，见下表 |
| `layouts` | | 版式段 `[{startMs, endMs, mode}]`：`avatar` 真人缩成小头像、主画面换成风格背景放资料，`split` 真人放进下半屏的框、上半屏放关系图和大字；段外是真人全屏。段不能重叠，每段至少 1000ms，切换按风格 `stage.transitionMs` 平滑变过去 |
| `progress` | | 进度标签 `{startMs, endMs?, items: [{text, atMs}]}`：一行“01 交付／02 权限／03 验收”，各自到 `atMs` 点亮（2–5 个，每个最多 6 个字，`atMs` 从小到大）；`endMs` 不写停到口播结束 |
| `diagrams` | | 关系图 `[{startMs, endMs, title?, nodes, links}]`，见下表 |
| `headlines` | | 顶部大字 `[{startMs, endMs?, lines}]`：`lines` 一两行，每行最多 12 个字，最后一行用 `headline.lastLineColor`（白字一行＋红字一行）；`endMs` 不写停到口播结束；出现时顶部标题条收起 |
| `music` | | 配乐 `{src, volume?}`：客户提供的音频（mp3、m4a、aac、wav、ogg、flac），循环、开头淡入结尾淡出；`volume`（0–1）不写按风格 `audio.musicVolume` |
| `sounds` | | 单个音效 `[{atMs, sound? \| src?, volume?}]`：`sound` 是内置音效 `pop`、`whoosh`、`swish`、`ding`、`click`、`stamp`，`src` 是客户的音频文件，二选一；`volume` 不写按 `audio.sfxVolume`。按事件自动配的音效在风格 `audio.sfx` 里 |
| `outro` | | `{text, durationMs?}`：口播结束后接片尾卡，`text` 最多 30 个字，`durationMs` 缺省 2000，范围 500–10000 |
| `brand` | | `{name?, color?}`：账号名（片尾显示，最多 20 个字）和品牌色 `#RRGGBB`。给了品牌色就代替风格的强调色（`accent`） |
| `cover` | | `{title?, atMs?}`：封面大字（缺省用 `title`，最多 16 个字）和取哪一帧当底图（缺省 1000ms） |

字卡 `cards[]`：

| 字段 | 必填 | 上限 | 说明 |
| --- | --- | --- | --- |
| `startMs`、`endMs` | 是 | | 出现的时间段（按粗剪片时间线） |
| `items` | 是 | 最多 4 条，每条 16 个字 | 要点，一条一行；只放数字或标题时写 `[]`。每条可以写成 `{text, mark?, atMs?}`：`mark` 是 `check` 打钩、`cross` 打叉、`lock` 锁、`missing` 缺项（虚线框加问号），代替这条的符号；`atMs` 到点才画上（勾、叉先是一个空圈），不写跟着这条出来 |
| `label` | | 10 个字 | 标题上方的小标签，如 `"01 交付"`、`"方法 02"`，用标签字体（可设等宽） |
| `title` | | 14 个字 | 卡片标题，一行 |
| `number` | | 8 个字 | **大号关键数字**，放在卡片最上面最显眼的位置，如 `"37%"`、`"3 步"`、`"¥1200 万"`、`"45 天"`。不是序号，要点的序号由风格自动加 |
| `stamp` | | 8 个字 | 盖在卡片右半边的印章 `{text, atMs?, tone?}`，如 `"拍板"`、`"草稿 待审核"`（有空格时分两行：前一段大字，后面一行小字）；`tone: "alert"` 用警示色；`atMs` 不写等要点都出来后再盖 |

`title`、`number`、`items` 至少有一样；要点和印章的 `atMs` 要落在这张卡的时间里。字卡放在顶部标题条和字幕之间，整张卡太高时自动缩小；头像、分屏版式里放在资料区正中（让开头像或下半屏框、进度标签、顶部大字，见“实现要点”）。同一时间最好只有一张字卡，也别和画中画、全屏插入、关系图撞在一起（会提示）；强调大字和字卡同时出现时会挪到卡片上方。

图上的标注 `inserts[].annotations[]`（只有图片能加，最多 8 个）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `type` | 是 | `box` 框选、`circle` 圈出、`dashed` 虚线缺项框（框里写 `text`，缺省问号）、`check` 打钩、`cross` 打叉、`lock` 锁、`stamp` 印章（要写 `text`）、`highlight` 荧光笔涂一道（`quote.highlight` 的颜色）、`underline` 底下划一道线、`strike` 删除线（缺省警示色） |
| `x`、`y`、`w`、`h` | 是 | 区域：左上角和宽高，都按占图片宽高的比例（0–1）。框、圈、虚线框画在区域上；勾、叉、锁画在区域中间，大小按短边；印章盖在区域中间 |
| `atMs` | | 什么时候画上（按粗剪片时间线，要落在这条素材的时间里）；不写的从素材出现半秒后一个接一个，间隔 400ms |
| `text` | | 8 个字，只有 `stamp`、`dashed` 能写 |
| `tone` | | `alert` 用 `marks.alertColor`；不写时打叉、虚线框用警示色，其余用 `marks.color`，印章用 `marks.stamp.color` |

关系图 `diagrams[]`：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `startMs`、`endMs` | 是 | 出现的时间段 |
| `title` | | 图标题，14 个字 |
| `nodes` | 是 | 2–8 个节点 `{id, label, kind?, x?, y?, atMs?}`：`id` 用英文字母、数字、`-`、`_`；`label` 8 个字；`kind` 是 `person` 人、`ai` 数字员工（发光）、`doc` 文件、`plain`（缺省，只有字的圆角块）；`x`、`y` 是节点中心在图区里的位置（0–1），要么都写要么都不写——都不写就按连线自动分层（没有箭头指向的在第一层），上下排还是左右排看哪种节点更大 |
| `links` | 是 | 最多 12 条连线 `{from, to, label?, dashed?, atMs?}`：从 `from` 指向 `to`，带箭头，线从起点画到终点；`label` 8 个字写在线中间；`dashed` 虚线 |

节点不写 `atMs` 的从图出现 200ms 后按 `diagram.staggerMs` 一个接一个，连线等两头的节点都出来后再一条条画。关系图放在资料区：真人全屏时垫一块底（`diagram.panel`），分屏版式时在上半屏。

时间都按粗剪片时间线算，超出粗剪片的部分裁掉。总时长 = 粗剪片时长 + 片尾，由 `calculateMetadata` 读粗剪片算出。

### 原文摘录卡

口播包装的 `quotes[]` 和 `quote-cards` 的 `cards[]` 是同一种卡：像一张纸，顶上一道色条，小标签、发文机构、文件名、分隔线，下面是摘录的原文（文字或截图）和页脚小字，纸下面标出处。说到哪句标哪句：荧光笔从左往右涂，划线、删除线一笔画过去，圈和框沿着字绕一圈；最后可以盖章。样子按风格 `quote`（标注的线宽、颜色、印章按 `marks`）。

| 字段 | 必填 | 上限 | 说明 |
| --- | --- | --- | --- |
| `startMs`、`endMs` | 是 | | 出现的时间段 |
| `lines` | 二选一 | 6 段，每段 60 个字 | 文字摘录：原文一段一项，自动换行（放不下先缩正文字号，最多缩到 65%，再整张缩小） |
| `image` | 二选一 | | 截图摘录：原文截图（图片），按纸的宽度铺；太长的截图先自己裁短 |
| `source` | 是 | 40 个字 | 出处，写在纸下面；没以“来源”“出处”“据”开头的自动加“出处：” |
| `label` | | 8 个字 | 纸顶上的小标签，如 `"原文摘录"`、`"官方原文"` |
| `org` | | 20 个字 | 发文机构，如 `"中国营养学会"` |
| `heading` | | 24 个字 | 文件名或标题，如 `"《中国居民膳食指南（2022）》"` |
| `footnote` | | 30 个字 | 纸底部的小字，如 `"据新华网转引（2026-03-10）"` |
| `marks` | | 8 个 | 重点标注。文字摘录写 `{text, type?, atMs?, tone?}`：`text` 是要标的原文片段，要和 `lines` 里的字一字不差（标第一处，不能跨段），`type` 是 `highlight`（缺省）荧光笔、`underline` 划线、`circle` 圈、`box` 框、`strike` 删除线（`circle`、`box` 最多 16 个字）；截图写和 `inserts[].annotations` 一样的 `{type, x, y, w, h, atMs?, text?, tone?}` |
| `stamp` | | 8 个字 | 盖在纸右下角的印章 `{text, atMs?, tone?}`，如 `"官方原文"` |

标注不写 `atMs` 的，从卡片出现 700ms 后一个接一个（间隔 600ms）；印章不写的等标注画完再盖。口播包装里摘录卡放在资料区（和字卡一样让开头像、进度标签、顶部大字），真人全屏时先盖一层 `quote.backdrop` 把人压下去；和字卡、插入素材、强调大字同时出现会提示。

### 新片型：quote-cards、data-cards

没有口播画面：画面是风格背景（`stage.background`）上一张张卡片，开头大标题停到第一张卡出现（最长 `title.durationMs`，不到 0.8 秒就不出大标题），之后收成顶部标题条；卡片放在标题条和字幕之间（没有字幕时到底部遮挡线上面）。字幕、配乐、音效、片尾、封面都和口播包装一样按风格来；`--cover` 出的封面是风格背景加封面大字。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `template` | 是 | `quote-cards` 或 `data-cards` |
| `title` | 是 | 开头大标题，最多 16 个字 |
| `cards` | 是 | 1–12 张卡，时间不能重叠：`quote-cards` 每张是一张原文摘录卡（见上），`data-cards` 见下表 |
| `style`、`subtitle`、`music`、`sounds`、`outro`、`brand`、`cover` | | 同口播包装 |
| `voice` | | 配音 `{src, volume?}`：整条旁白，从第 0 毫秒开始放 |
| `captions` | | 配音的字幕：`Caption[]` 的 JSON（时间按成片时间线） |
| `durationMs` | | 正片时长（不含片尾），1000–600000；不写按配音时长，没有配音按最后一张卡的 `endMs` 再加 500 |

数据卡片 `cards[]`（`value`、`change`、`compare` 至少一样；卡片的底、边框、圆角、标题和小标签的字色、数字颜色、入场按风格 `cards`，涨跌色、对比条、滚动时长按 `data`）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `startMs`、`endMs` | 是 | 出现的时间段 |
| `label` | | 小标签，10 个字，如 `"2025 年报"`（标签字体） |
| `title` | | 指标名，16 个字，如 `"全年营收"` |
| `value` | | 大数字 `{number, from?, decimals?, prefix?, suffix?}`：从 `from`（缺省 0）滚到 `number`，用 `data.countMs`；千分位，小数位不写按 `number` 自己的；前后缀（`"¥"`、`"万"`、`"%"`）按大数字的一半大 |
| `change` | | 涨跌 `{value, suffix?, label?}`：`37` 是涨 37、`-12` 是跌 12、`0` 是持平；`suffix` 缺省 `%`；`label` 如 `"同比"`；箭头加幅度，涨用 `data.upColor`、跌用 `data.downColor`，大数字滚完弹出来 |
| `compare` | | 对比条 2–5 项 `[{label, value, display?, highlight?}]`：条的长短按 `value`（不小于 0），后面写 `display`（缺省 `value` 加 `unit`），`highlight` 那一条用 `data.barHighlight`；一条一条长出来，间隔 `cards.itemStaggerMs` |
| `unit` | | 对比条数值的单位 |
| `note` | | 一句说明，30 个字 |
| `source` | | 出处，40 个字，写在卡片底部 |

## 动画风格

四种内置风格。预览图在 `previews/<编号>.jpg`（`--prepare` 生成，底图是包里自带的示意图 `assets/sample-frame.svg`，不是真人），一张图里有开头大标题、一个强调大字、一张字卡和一页字幕。

| 编号 | 名字 | 适合 | 一眼看出的特点 |
| --- | --- | --- | --- |
| `clean` | 简洁口播 | 什么题材都能用 | 白字黑描边的大字幕、逐词点亮；顶部压暗加白色大标题，副标题是黄色块；强调大字是倾斜的黄色块，弹跳出现；字卡是半透明黑卡、黄色大数字；片尾深色底加黄光 |
| `knowledge` | 知识卡片 | 财税、法律、咨询，信息密度高 | 字幕放在深蓝半透明圆角底上，只高亮关键词（琥珀色），不逐词跳；大标题是白底深字的栏目板，副标题像栏目名放在上面，之后收成从左边伸出的蓝色栏目条；字卡最突出：白卡、蓝色表头条、蓝色大数字、圆圈序号逐条出现；插入素材从右滑入；片尾浅色底 |
| `variety` | 综艺花字 | 轻松、带货 | 粉色描边加深紫外描边的花字、硬投影；字幕每页字少、换得快，弹跳出现，正在说的词变黄放大；大标题倾斜、黄字粉边；强调大字是大号花字，出现时抖动、画面推近；字卡是倾斜的黄色贴纸、对勾；插入素材白闪切入；片尾粉紫渐变 |
| `business` | 商务稳重 | 企业老板讲行业和管理 | 深色调、宋体标题、细字；字幕是横贯画面的下三分之一深色条，上沿一道金线，字靠左；大标题靠左、淡入上移，副标题是金色小字；强调大字是白色宋体加金色细线，慢慢淡入；字卡深色、金色细边框、金色宋体数字；插入素材淡入并轻微推近；动作都很克制；封面是深色底板上的宋体大字 |

四种都不加任何“AI 生成”字样或角标；文字都放在抖音界面遮挡之外（顶部约 220px、底部约 380px、右侧按钮栏，见仓库的 `template/platforms/douyin.md`）。四种都给了版式、标注、进度标签、关系图、顶部大字的样子（`--preview --layout avatar|split` 能看），自动音效都关着（`audio.sfx` 全是 `none`），调色都是原样（`grade` 全是 1、0），不写这些 props 的成片和以前一样。

### 客户模板（STY-XXXX）

拆解对标视频得到的包装风格存成 `operations/styles/STY-XXXX.json`：

```json
{
  "name": "财税干货（仿某对标号）",
  "base": "knowledge",
  "overrides": {
    "colors": {"accent": "#0F766E"},
    "captions": {"fontSize": 64, "background": {"opacity": 0.9}},
    "cards": {"bullet": "check"}
  }
}
```

- `base` 选最接近对标视频的内置风格，`overrides` 只写和它不一样的字段，按下面的风格 schema 逐层合并到 `base` 上（对象逐层合并，其余直接替换）。没写的字段沿用 `base`。
- 先 `vc-render --print-style <base>` 看 base 的完整取值，照着改；写完 `vc-render --check-style <文件>` 校验，`vc-render --preview --style <文件或编号> --out <jpg> [--frame <客户的画面>]` 看效果。
- `name` 可以是任意名字（1–60 个字），登记时会被换成登记的名字。
- 对标视频的这些都能还原：换背景和真人画面的位置（`stage` + props 的 `layouts`）、截图和字卡上的框选、圈、勾、叉、锁、缺项框、印章（`marks` + `annotations`、`items[].mark`、`stamp`）、逐个点亮的进度标签（`progress`）、人和数字员工的关系图（`diagram`）、两种高亮色（`captions.alertColor` + `highlights[].tone`）、钩子的叠排（`pop.placement: "belowCaptions"` + `kicker`）、等宽的编号日期网址（`fonts.label: "mono"`）、截图卡四角括角（`inserts.pip.frame: "corners"`）、开头逐词出字（`captions.reveal`）、结尾顶部两行大字（`headline` + `headlines`）、配乐和音效（`audio` + `music`、`sounds`）、暗调（`grade`）。
- 字体从字体库里挑最接近的（`fonts.title` 写 `kuaile`、`huangyou`、`smiley` 这类艺术字，`mashan` 毛笔字，`wenkai` 楷体，`xiaowei` 标题宋）。
- 还做不到的（照实写进模板说明 `STY-XXXX.md`，不硬凑）：字体库以外的字体（对标视频用的商用字体只能找最像的替）；贴纸、手绘、逐帧插画动画；3D 转场；版式只有全屏、头像、上下分屏三种；配乐要客户自己提供（不搬对标视频的）。

## 风格 schema

完整风格就是下面这些字段；`--print-style <编号>` 打印某个风格的全部取值，`--print-style-schema` 打印带说明和取值范围的 JSON Schema。坐标都按 1080×1920 竖屏、单位像素；y 是从画面顶端往下数。取值范围已经把抖音遮挡挡在外面，超出会报错。

### 通用写法

- **颜色**：`#RRGGBB`（也可以 `#RGB`）；或 `accent`（强调色，props 给了 `brand.color` 就用品牌色）、`accent2`（第二强调色）、`auto`（按它所在的底色自动取黑或白，用在色块上的字）、`transparent`（不要）。强调色太深或太浅、当字色看不清时，字会退回风格自己的强调色，色块仍用品牌色。
- **描边**（`stroke`、`outline`、`border`）：`{"color": 颜色, "width": 0–24}`，`width` 是像素，0 表示没有。文字的描边按最大字号给，字号自动缩小时等比缩。`outline` 是外描边，在描边外面再包一圈（花字常用）。
- **阴影**（`shadow`）：`none` 无，`soft` 柔和投影，`hard` 硬投影（卡通感），`glow` 强调色发光。
- **入场动画**（各处的 `enter`）：`{"type", "durationMs", "bounce", "exitMs"}`
  - `type`：`none` 直接出现，`fade` 淡入，`rise` 从下往上淡入，`slide` 从左滑入，`pop` 缩放弹出，`bounce` 弹跳放大，`wipe` 从左往右擦出；
  - `durationMs`：入场时长，0–2000 毫秒；
  - `bounce`：弹性，0（不回弹）–1（很弹），对 rise、slide、pop、bounce 有效；
  - `exitMs`：结束时淡出的时长，0–1000 毫秒，0 直接消失。
  - 动作幅度还受 `motion.intensity` 影响。
- **字重**：100–900 的整百数，400 常规、500 中等、700 粗、900 最粗。思源黑体、思源宋体是可变字体（250–900 都是真字重）；其余字体只有一个字重，写多粗都按它本身显示（不假加粗）。
- **字体**：写字体库编号（`sans` `serif` `wenkai` `smiley` `kuaile` `huangyou` `xiaowei` `mashan`，见“字体库”）；`fonts.label` 还能写 `mono`（系统等宽字体：SF Mono／Menlo／DejaVu Sans Mono，中文落到思源等宽）。
- **字号**都是上限：一行字多时自动缩小到放得下。

### 名字、字体、配色、动效

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `name` | 文字 | 风格名字 |
| **`fonts`** | | 字体：字体库里的开源中文字体，渲染时从字体文件加载；`smiley`、`huangyou`、`mashan` 只适合大字，给 `title` 用 |
| `fonts.title` | 字体库编号 | 标题、强调大字、字卡标题和数字、印章、封面的字体 |
| `fonts.body` | 字体库编号 | 字幕、标题条、字卡要点、片尾的字体 |
| `fonts.label` | 字体库编号或 `mono` | 编号、日期、出处、网址这类标签（字卡小标签和 index 编号、进度标签的编号、插入素材和原文摘录的出处）的字体：mono 等宽（系统字体） |
| **`colors`** | | 配色：其余颜色字段写 accent、accent2 就引用这里 |
| `colors.accent` | #RRGGBB | 强调色 #RRGGBB；props 给了 brand.color 时用品牌色代替 |
| `colors.accent2` | #RRGGBB | 第二强调色 #RRGGBB |
| **`motion`** | | 动效强度 |
| `motion.intensity` | 0–2 | 动作幅度倍数：0 几乎不动，1 默认，2 很夸张（影响位移、缩放的幅度） |
| `motion.shake` | 0–1 | 强调大字出现时的抖动，0 不抖 |
| `motion.punchZoom` | 0–0.3 | 强调大字出现时口播画面推近多少，0.1 = 放大 10%，0 不推近 |

### 字幕

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`captions`** | | 字幕 |
| `captions.fontWeight` | 100–900 整百 | 字重（400 常规、700 粗、900 最粗） |
| `captions.color` | 颜色 | 字幕字色 |
| `captions.stroke` | 描边 | 描边 |
| `captions.outline` | 描边 | 外描边（描边外面再包一圈，花字常用） |
| `captions.shadow` | `none` `soft` `hard` `glow` | 文字阴影：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光 |
| `captions.y` | 1100–1480 | 字幕行的垂直中线，像素（抖音建议 1300–1500） |
| `captions.align` | `left` `center` | 对齐：left 靠左，center 居中 |
| `captions.fontSize` | 40–96 | 最大字号，像素（一页字多时自动缩小） |
| `captions.maxChars` | 6–16 | 每页最多几个字（英文字母算半个），越小换页越快 |
| `captions.highlightColor` | 颜色 | 正在说的词、highlights 里的词（关键词）的字色 |
| `captions.alertColor` | 颜色 | 要害词（highlights 里 `tone` 是 `alert` 的词）的字色，第二种高亮色 |
| `captions.highlightCurrentWord` | true／false | 是否逐词点亮正在说的词（false 时只高亮 highlights 里的词） |
| `captions.highlightScale` | 1–1.4 | 高亮的字放大倍数，1 不放大 |
| **`captions.background`** | | 字幕底 |
| `captions.background.type` | `none` `box` `bar` | 字幕底：none 无，box 贴着字的圆角底，bar 横贯画面的条（下三分之一字幕条） |
| `captions.background.color` | 颜色 | 底色 |
| `captions.background.opacity` | 0–1 | 底的不透明度，0 全透明，1 不透明 |
| `captions.background.radius` | 0–60 | 圆角，像素（box 有效） |
| `captions.background.edge` | true／false | 是否在底的左边（box）或上沿（bar）加一道强调色 |
| `captions.enter` | 入场动画 | 每页字幕的入场 |
| **`captions.reveal`** | | 字幕出字方式 |
| `captions.reveal.type` | `page` `word` | page 整页一起出（按 enter），word 逐词往外蹦（说到哪个词哪个词出来，词在整行里的位置不动） |
| `captions.reveal.untilMs` | 0–600000 | 逐词出字只用到第几毫秒（开头几秒逐词、之后整页出），0 表示全片都逐词 |

### 开头大标题和顶部标题条

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`title`** | | 开头大标题和顶部标题条 |
| `title.fontWeight` | 100–900 整百 | 字重（400 常规、700 粗、900 最粗） |
| `title.color` | 颜色 | 大标题字色 |
| `title.stroke` | 描边 | 描边 |
| `title.outline` | 描边 | 外描边（描边外面再包一圈，花字常用） |
| `title.shadow` | `none` `soft` `hard` `glow` | 文字阴影：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光 |
| `title.y` | 240–700 | 开头大标题块的上沿，像素 |
| `title.align` | `left` `center` | 对齐：left 靠左，center 居中 |
| `title.fontSize` | 60–140 | 大标题最大字号，像素（字多时自动缩小，超过 10 个字分两行） |
| `title.rotate` | -10–10 | 倾斜角度，度，负数往左倾 |
| `title.durationMs` | 1500–6000 | 开头大标题停多久，毫秒，之后收成顶部标题条 |
| **`title.background`** | | 大标题的底 |
| `title.background.type` | `none` `shade` `box` `band` | 标题底：none 无，shade 顶部压暗渐变，box 字后面一块底板，band 横贯画面的横幅 |
| `title.background.color` | 颜色 | 底色 |
| `title.background.opacity` | 0–1 | 底的不透明度，0 全透明，1 不透明 |
| `title.background.radius` | 0–60 | 底板圆角，像素（box 有效） |
| `title.enter` | 入场动画 | 大标题入场 |
| **`title.subtitle`** | | 副标题（props.subtitle） |
| `title.subtitle.position` | `above` `below` | 副标题在大标题上面（像栏目名）还是下面 |
| `title.subtitle.fontSize` | 28–64 | 字号，像素 |
| `title.subtitle.fontWeight` | 100–900 整百 | 字重（400 常规、700 粗、900 最粗） |
| `title.subtitle.color` | 颜色 | 字色 |
| `title.subtitle.background` | 颜色 | 副标题的底色，transparent 只有字 |
| `title.subtitle.radius` | 0–60 | 底的圆角，像素 |
| **`title.bar`** | | 顶部标题条 |
| `title.bar.show` | true／false | 开头大标题之后要不要顶部标题条 |
| `title.bar.style` | `pill` `tab` `line` | 样子：pill 半透明圆角条，tab 栏目条（从屏幕左边伸出的色条），line 只有字和一道强调色细线 |
| `title.bar.y` | 236–420 | 上沿，像素（抖音顶部约 220px 被遮挡） |
| `title.bar.fontSize` | 28–60 | 字号，像素 |
| `title.bar.fontWeight` | 100–900 整百 | 字重（400 常规、700 粗、900 最粗） |
| `title.bar.color` | 颜色 | 字色 |
| `title.bar.background` | 颜色 | 底色 |
| `title.bar.opacity` | 0–1 | 底的不透明度，0 全透明，1 不透明 |
| `title.bar.accentColor` | 颜色 | 色点、色条、细线的颜色 |

### 强调大字

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`pop`** | | 强调大字（highlights 里 pop: true 的词） |
| `pop.fontWeight` | 100–900 整百 | 字重（400 常规、700 粗、900 最粗） |
| `pop.color` | 颜色 | 强调大字字色 |
| `pop.stroke` | 描边 | 描边 |
| `pop.outline` | 描边 | 外描边（描边外面再包一圈，花字常用） |
| `pop.shadow` | `none` `soft` `hard` `glow` | 文字阴影：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光 |
| `pop.look` | `box` `flower` `line` | 样子：box 色块底，flower 花字（描边、外描边、硬投影，不要底），line 只有字、下面一道强调色线 |
| `pop.placement` | `free` `belowCaptions` | 放哪：free 按 `pop.y`（和画中画、字卡同时出现时挪到卡片上方）；belowCaptions 压在字幕下方（钩子的叠排：小字、字幕、大字自上而下），整摞的下沿进了抖音底部遮挡（y 1540）时字幕和大字一起往上挪。这时别让强调大字和字卡、画中画、关系图、进度标签同时出现（会提示） |
| `pop.y` | 480–1240 | 垂直中线，像素（placement 是 free 时用；和画中画、字卡同时出现时自动挪到卡片上方） |
| `pop.fontSize` | 80–200 | 最大字号，像素（字多时自动缩小） |
| `pop.background` | 颜色 | 色块底色（look 是 box 时有效） |
| `pop.rotate` | -15–15 | 倾斜角度，度 |
| `pop.minDurationMs` | 500–3000 | 至少停留多久，毫秒 |
| `pop.enter` | 入场动画 | 强调大字入场 |
| **`pop.kicker`** | | 强调大字上方的小字（`highlights[].kicker`）；belowCaptions 时在字幕上方 |
| `pop.kicker.fontSize` | 28–64 | 字号，像素 |
| `pop.kicker.fontWeight` | 100–900 整百 | 字重 |
| `pop.kicker.color` | 颜色 | 字色 |
| `pop.kicker.background` | 颜色 | 底色，transparent 只有字（带投影） |

### 字卡

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`cards`** | | 字卡（props.cards） |
| `cards.y` | 560–1200 | 卡片垂直中线，像素（卡片太高时自动缩小，不压到字幕和顶部标题条） |
| `cards.width` | 600–864 | 卡片宽度，像素 |
| `cards.align` | `left` `center` | 对齐：left 靠左，center 居中 |
| `cards.padding` | 24–72 | 内边距，像素 |
| `cards.radius` | 0–60 | 圆角，像素 |
| `cards.rotate` | -6–6 | 倾斜角度，度 |
| `cards.background` | 颜色 | 卡片底色 |
| `cards.opacity` | 0–1 | 卡片底的不透明度，0 全透明，1 不透明 |
| `cards.border` | 描边 | 边框 |
| `cards.shadow` | `none` `soft` `hard` `glow` | 卡片阴影：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光 |
| `cards.header` | `none` `band` | 标题放哪：none 和要点在同一块底上，band 放在卡片顶上的强调色横条里 |
| `cards.titleFontSize` | 36–72 | 标题字号，像素 |
| `cards.titleColor` | 颜色 | 标题字色 |
| `cards.itemFontSize` | 30–60 | 要点字号，像素 |
| `cards.itemWeight` | 100–900 整百 | 要点字重（400 常规、700 粗、900 最粗） |
| `cards.itemColor` | 颜色 | 要点字色 |
| `cards.bullet` | `number` `index` `dot` `check` `none` | 要点前的符号：number 圆圈数字，index “01”式编号（标签字体），dot 圆点，check 对勾，none 不要（要点自己带 `mark` 时用 mark） |
| `cards.bulletColor` | 颜色 | 符号颜色 |
| `cards.numberFontSize` | 80–220 | 关键数字（cards[].number）的字号，像素 |
| `cards.numberColor` | 颜色 | 关键数字的颜色 |
| `cards.enter` | 入场动画 | 卡片入场 |
| `cards.itemStaggerMs` | 0–600 | 要点一条一条出来的间隔，毫秒，0 表示一起出现 |
| `cards.labelColor` | 颜色 | 小标签（`cards[].label`）的字色；在强调色横条（header 是 band）里时自动取黑或白 |

### 插入的客户材料

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`inserts`** | | 插入的客户材料 |
| **`inserts.transition`** | | 全屏插入的转场 |
| `inserts.transition.type` | `cut` `fade` `zoom` `slide` `flash` | 全屏插入的转场：cut 硬切，fade 淡入淡出，zoom 放大进入，slide 从右滑入，flash 白闪 |
| `inserts.transition.durationMs` | 0–1000 | 转场时长，毫秒 |
| `inserts.imageZoom` | 0–0.2 | 插入图片缓慢推近的幅度，0.08 = 放大 8% |
| **`inserts.caption`** | | 插入素材的说明文字（inserts[].caption） |
| `inserts.caption.color` | 颜色 | 字色 |
| `inserts.caption.background` | 颜色 | 底色 |
| `inserts.caption.fontSize` | 30–56 | 字号，像素 |
| **`inserts.pip`** | | 画中画卡片 |
| `inserts.pip.borderColor` | 颜色 | 边框颜色 |
| `inserts.pip.borderWidth` | 0–16 | 边框粗细，像素 |
| `inserts.pip.radius` | 0–60 | 圆角，像素 |
| `inserts.pip.rotate` | -6–6 | 倾斜角度，度 |
| `inserts.pip.shadow` | `none` `soft` `hard` `glow` | 卡片阴影：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光 |
| `inserts.pip.frame` | `border` `corners` | 边框样子：border 整圈边框，corners 四角括角（截图卡常用），颜色和粗细取 borderColor、borderWidth |
| **`inserts.source`** | | 出处小字（`inserts[].source`），用标签字体；画中画在卡片下面，全屏在说明文字上面 |
| `inserts.source.color` | 颜色 | 字色 |
| `inserts.source.background` | 颜色 | 底色（画成半透明），transparent 只有字 |
| `inserts.source.fontSize` | 20–40 | 字号，像素 |

### 标注和印章

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`marks`** | | 图上的标注（`inserts[].annotations`）、字卡要点的标记、印章 |
| `marks.color` | 颜色 | 框选、圈、打钩、锁的颜色（字卡要点的勾和锁用 `cards.bulletColor`，和卡片底色配好的） |
| `marks.alertColor` | 颜色 | 打叉、虚线缺项框和问号、`tone` 是 `alert` 的标注和印章的颜色 |
| `marks.width` | 2–16 | 线宽，像素 |
| `marks.drawMs` | 0–1500 | 框、圈、勾、叉一笔画出来用多久，毫秒，0 直接出现（虚线框、锁是弹出来的） |
| **`marks.stamp`** | | 印章：双线框加字（有空格时分两行，前一段大字、后面小字），从 1.8 倍大砸下来 |
| `marks.stamp.color` | 颜色 | 印章颜色（`tone` 是 `alert` 时用 `marks.alertColor`） |
| `marks.stamp.fontSize` | 32–120 | 最大字号，像素（按区域大小自动缩小） |
| `marks.stamp.fontWeight` | 100–900 整百 | 字重 |
| `marks.stamp.rotate` | -30–30 | 倾斜角度，度 |

### 原文摘录卡和数据卡片

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`quote`** | | 原文摘录卡（口播包装的 `quotes`、`quote-cards` 片型）；标注的线宽、颜色和印章按 `marks` |
| `quote.font` | 字体库编号 | 摘录正文、机构、文件名的字体（要像正式文件就用 `sans` 或 `serif`，不用艺术字） |
| `quote.width` | 600–960 | 纸的宽度，像素（放不下时整张等比缩小） |
| `quote.paper` | 颜色 | 纸的底色 |
| `quote.ink` | 颜色 | 摘录正文和文件名的字色 |
| `quote.muted` | 颜色 | 机构、页脚小字的字色 |
| `quote.accent` | 颜色 | 纸顶上的色条、小标签底色 |
| `quote.fontSize` | 32–72 | 摘录正文的最大字号，像素 |
| `quote.radius` | 0–40 | 纸的圆角，像素 |
| `quote.rotate` | -4–4 | 倾斜角度，度 |
| `quote.shadow` | `none` `soft` `hard` `glow` | 纸的阴影 |
| `quote.highlight` | 颜色 | 荧光笔（`highlight`）的颜色，画成半透明 |
| `quote.backdrop` | 颜色 | 口播包装里摘录卡出现时盖在真人画面上的一层底色，transparent 不盖（头像、分屏版式下不盖） |
| `quote.backdropOpacity` | 0–1 | 那层底色的不透明度 |
| `quote.enter` | 入场动画 | 纸的入场 |
| **`data`** | | 数据卡片（`data-cards` 片型）；卡片的底、边框、圆角、标题、小标签、数字颜色和入场按 `cards`，卡片宽度至少 900 |
| `data.valueFontSize` | 120–320 | 大数字的最大字号，像素（按卡片宽度自动缩小） |
| `data.countMs` | 0–3000 | 大数字从起始值滚到目标值用多久，毫秒，0 直接出现 |
| `data.upColor` | 颜色 | 涨的颜色（四种内置风格都是红涨绿跌） |
| `data.downColor` | 颜色 | 跌的颜色 |
| `data.barColor` | 颜色 | 对比条的颜色 |
| `data.barHighlight` | 颜色 | 重点那一条（`compare[].highlight`）的颜色 |
| `data.barTrack` | 颜色 | 对比条底槽的颜色（画成淡色），transparent 不要 |
| `data.textColor` | 颜色 | 对比项的名字和数值的字色 |

### 版式

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`stage`** | | 版式段（props 的 `layouts`）：背景、头像、下半屏框 |
| **`stage.background`** | | 真人不再铺满时露出的背景 |
| `stage.background.type` | `solid` `gradient` `grid` `dots` | solid 纯色，gradient 上下渐变，grid 网格，dots 点阵 |
| `stage.background.color` | 颜色 | 底色（渐变的上端） |
| `stage.background.color2` | 颜色 | 渐变到的颜色（下端），transparent 就是纯色；grid、dots 也能叠渐变 |
| `stage.background.lineColor` | 颜色 | 网格线、点的颜色 |
| `stage.background.lineOpacity` | 0–1 | 网格线、点的不透明度 |
| `stage.background.size` | 24–200 | 网格、点阵的间距，像素 |
| `stage.background.glow` | 颜色 | 画面中间偏上的一团光，transparent 不要 |
| `stage.focusX` | 0–1 | 人在口播画面里的水平位置，0 最左，0.5 居中，1 最右（头像和下半屏框按它取景） |
| `stage.focusY` | 0–1 | 人脸在口播画面里的垂直位置，0 最上，1 最下（一般 0.3–0.4） |
| **`stage.avatar`** | | 头像版式（`mode: "avatar"`）：真人缩成一个小头像 |
| `stage.avatar.x` | 120–960 | 头像中心的 x，像素 |
| `stage.avatar.y` | 330–1300 | 头像中心的 y，像素（在画面上半部时，资料放在它下面；下半部时放在它上面） |
| `stage.avatar.size` | 140–480 | 头像直径（圆角方形的边长），像素 |
| `stage.avatar.shape` | `circle` `rounded` | 圆形或圆角方形 |
| `stage.avatar.zoom` | 1–4 | 取景放大倍数：1 是口播画面整个宽度塞进头像，越大脸越大 |
| `stage.avatar.border` | 描边 | 边框 |
| `stage.avatar.shadow` | `none` `soft` `hard` `glow` | 阴影 |
| **`stage.split`** | | 上下分屏版式（`mode: "split"`）：真人放进下半屏的圆角框 |
| `stage.split.top` | 700–1300 | 框的上沿，像素（上面是放关系图、大字、资料的地方） |
| `stage.split.bottom` | 1300–1920 | 框的下沿，像素（抖音底部约 380px 有遮挡，人在框里偏上就行） |
| `stage.split.side` | 0–240 | 框离左右边的距离，像素（大了框就窄，两边露出背景） |
| `stage.split.radius` | 0–80 | 圆角，像素 |
| `stage.split.zoom` | 1–3 | 取景放大倍数：1 是口播画面整个宽度塞进框，越大人越大 |
| `stage.split.border` | 描边 | 边框 |
| `stage.split.shadow` | `none` `soft` `hard` `glow` | 阴影 |
| `stage.transitionMs` | 0–1500 | 真人画面在全屏、头像、下半屏框之间变换用多久，毫秒 |

### 进度标签、关系图、顶部大字

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`progress`** | | 进度标签（props 的 `progress`）：编号用标签字体，逐个点亮，字多时整行缩小 |
| `progress.y` | 236–1300 | 这一行的上沿，像素（压到字幕时自动挪到字幕上方；在画面上半部时资料放在它下面，下半部时放在它上面） |
| `progress.align` | `left` `center` | 对齐 |
| `progress.fontSize` | 24–56 | 字号，像素 |
| `progress.fontWeight` | 100–900 整百 | 字重 |
| `progress.color` | 颜色 | 没点亮时的字色 |
| `progress.background` | 颜色 | 没点亮时的底色 |
| `progress.opacity` | 0–1 | 没点亮时整个标签的不透明度 |
| `progress.activeColor` | 颜色 | 点亮后的字色 |
| `progress.activeBackground` | 颜色 | 点亮后的底色 |
| `progress.radius` | 0–40 | 圆角，像素 |
| `progress.enter` | 入场动画 | 整行入场 |
| **`diagram`** | | 关系图（props 的 `diagrams`） |
| `diagram.nodeSize` | 80–200 | 节点图标的直径，像素（节点多、地方小时自动缩小） |
| `diagram.fontSize` | 28–56 | 节点名字的字号，像素 |
| `diagram.textColor` | 颜色 | 节点名字和图标题的字色 |
| `diagram.nodeColor` | 颜色 | 人、文件、普通节点的图标底色 |
| `diagram.aiColor` | 颜色 | 数字员工节点的图标底色（带一圈光） |
| `diagram.lineColor` | 颜色 | 连线颜色 |
| `diagram.lineWidth` | 2–12 | 连线粗细，像素 |
| `diagram.labelColor` | 颜色 | 连线上说明文字的字色 |
| `diagram.labelBackground` | 颜色 | 连线上说明文字的底色 |
| `diagram.panel` | 颜色 | 真人全屏时图区的底色，transparent 不要（头像、分屏版式下不画，底就是 `stage.background`） |
| `diagram.panelOpacity` | 0–1 | 图区底的不透明度 |
| `diagram.enter` | 入场动画 | 节点入场 |
| `diagram.drawMs` | 0–1500 | 连线画出来用多久，毫秒 |
| `diagram.staggerMs` | 0–1000 | 没写 `atMs` 的节点、连线一个接一个出来的间隔，毫秒 |
| **`headline`** | | 顶部大字（props 的 `headlines`）：一两行，出现时顶部标题条收起 |
| `headline.fontWeight` | 100–900 整百 | 字重 |
| `headline.color` | 颜色 | 第一行字色 |
| `headline.lastLineColor` | 颜色 | 最后一行的字色（两行时） |
| `headline.stroke` | 描边 | 描边 |
| `headline.outline` | 描边 | 外描边 |
| `headline.shadow` | `none` `soft` `hard` `glow` | 文字阴影 |
| `headline.y` | 236–900 | 大字块的上沿，像素 |
| `headline.align` | `left` `center` | 对齐 |
| `headline.fontSize` | 56–140 | 最大字号，像素（字多时自动缩小） |
| **`headline.background`** | | 顶部大字的底 |
| `headline.background.type` | `none` `shade` `box` | none 无，shade 顶部压暗渐变，box 字后面一块底板 |
| `headline.background.color` | 颜色 | 底色 |
| `headline.background.opacity` | 0–1 | 底的不透明度 |
| `headline.enter` | 入场动画 | 入场（两行时第二行晚 5 帧） |

### 声音和调色

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`audio`** | | 配乐音量和自动音效 |
| `audio.musicVolume` | 0–1 | 配乐（props 的 `music`）音量，口播是 1；配乐一般 0.08–0.2 |
| `audio.sfxVolume` | 0–1 | 音效音量（自动配的和 props 的 `sounds` 里没写 `volume` 的） |
| **`audio.sfx`** | | 按事件自动配的音效，每项写 `pop` 啵、`whoosh` 呼、`swish` 短促的唰、`ding` 叮、`click` 咔哒、`stamp` 盖章的闷响，或 `none` 不配。同一个音效 120ms 内只响一次 |
| `audio.sfx.pop` | 音效 | 强调大字出现时 |
| `audio.sfx.card` | 音效 | 字卡、关系图、顶部大字出现时 |
| `audio.sfx.insert` | 音效 | 插入素材出现时 |
| `audio.sfx.mark` | 音效 | 标注、要点标记、关系图连线画上时 |
| `audio.sfx.stamp` | 音效 | 印章盖上时 |
| `audio.sfx.step` | 音效 | 进度标签点亮时 |
| `audio.sfx.layout` | 音效 | 切换版式时 |
| **`grade`** | | 口播画面的调色（只调真人画面和封面底图，不调插入素材和文字）：想要暗调就压亮度、加暗角、往深蓝偏 |
| `grade.brightness` | 0.5–1.3 | 亮度，1 原样，小于 1 压暗 |
| `grade.contrast` | 0.7–1.5 | 对比度，1 原样 |
| `grade.saturation` | 0–1.5 | 饱和度，1 原样，0 黑白 |
| `grade.vignette` | 0–1 | 暗角：四周压暗多少，0 不要 |
| `grade.tint` | 颜色 | 色调：往这个颜色偏（柔光叠加），transparent 不偏 |
| `grade.tintOpacity` | 0–0.6 | 色调的强度，0 不偏 |

### 片尾卡

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`outro`** | | 片尾卡 |
| `outro.background` | 颜色 | 底色 |
| `outro.background2` | 颜色 | 渐变到的颜色，transparent 就是纯色 |
| `outro.glow` | 颜色 | 画面中间的光，transparent 不要 |
| `outro.nameColor` | 颜色 | @账号名的字色 |
| `outro.avatarColor` | 颜色 | 头像圆的底色（头像里的字自动取黑或白） |
| `outro.textColor` | 颜色 | 片尾那句话的字色 |
| `outro.avatar` | true／false | 是否显示账号名首字的圆形头像 |
| `outro.enter` | 入场动画 | 片尾文字入场 |

### 封面

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| **`cover`** | | 封面 |
| `cover.fontWeight` | 100–900 整百 | 字重（400 常规、700 粗、900 最粗） |
| `cover.color` | 颜色 | 封面大字字色 |
| `cover.stroke` | 描边 | 描边 |
| `cover.outline` | 描边 | 外描边（描边外面再包一圈，花字常用） |
| `cover.shadow` | `none` `soft` `hard` `glow` | 文字阴影：none 无，soft 柔和投影，hard 硬投影（卡通感），glow 强调色发光 |
| `cover.y` | 700–1450 | 封面大字块的垂直中线，像素（要在抖音裁 3:4 的范围 y 240–1680 里） |
| `cover.align` | `left` `center` | 对齐：left 靠左，center 居中 |
| `cover.fontSize` | 100–180 | 最大字号，像素（字多时自动缩小，最多三行） |
| `cover.lastLineColor` | 颜色 | 最后一行的字色（只有一行时不用） |
| `cover.rotate` | -10–10 | 倾斜角度，度 |
| `cover.shade` | 0–1 | 底图压暗多少，0 不压暗 |
| **`cover.background`** | | 封面大字的底 |
| `cover.background.type` | `none` `box` | 字后面的底：none 无，box 一块底板 |
| `cover.background.color` | 颜色 | 底色 |
| `cover.background.opacity` | 0–1 | 底的不透明度，0 全透明，1 不透明 |
| `cover.background.radius` | 0–60 | 圆角，像素 |
## 字体库

8 款开源中文字体，都是 SIL OFL 1.1（可商用；授权文本在 `fonts/licenses/<编号>.txt`，进 Git）。登记在 `fonts/fonts.json`（`{id, name, family, file, license, source, sha256, bytes, use}`），字体文件由 `npm run fonts` 下到 `fonts/files/`（不进 Git，App 打包时要带上），共 79.3 MB。`vc-render --list-fonts` 列出来，`--font-sheet` 出样张。

| 编号 | 名字 | 文件（大小） | 适合 |
| --- | --- | --- | --- |
| `sans` | 思源黑体 | `SourceHanSansSC-VF.ttf.woff2`（13.5 MB，可变字重 250–900） | 什么都能用：字幕、要点、正文、原文摘录 |
| `serif` | 思源宋体 | `SourceHanSerifSC-VF.ttf.woff2`（20.6 MB，可变字重 250–900） | 商务、文化类标题，正式文件的原文摘录 |
| `wenkai` | 霞鹜文楷 | `LXGWWenKai-Medium.ttf`（23.2 MB，中等字重，视频里比常规字重清楚） | 讲故事、生活、情感、知识分享 |
| `smiley` | 得意黑 | `SmileySans-Oblique.ttf.woff2`（1.1 MB） | 窄长斜体：大标题、强调大字、封面（只适合大字） |
| `kuaile` | 站酷快乐体 | `ZCOOLKuaiLe_400Regular.ttf`（1.4 MB） | 圆润活泼的艺术字：标题、强调大字、字幕 |
| `huangyou` | 站酷庆科黄油体 | `ZCOOLQingKeHuangYou_400Regular.ttf`（7.9 MB） | 粗壮醒目：大标题、封面、带货（只适合大字） |
| `xiaowei` | 站酷小薇 | `ZCOOLXiaoWei_400Regular.ttf`（6.0 MB） | 清秀的标题宋：文艺、美食、生活方式 |
| `mashan` | 马善政毛笔楷书 | `MaShanZheng_400Regular.ttf`（5.6 MB） | 毛笔书法：国风、传统文化、节日（只适合大字） |

另有 `mono`（系统等宽字体），只能用在 `fonts.label`。站酷的三款和马善政约 7000 常用字，生僻字退回系统字体。

- **下载**：`npm run fonts`（`scripts/fetch-fonts.ts`）按 `source` 下载，sha256 和大小都对上才放进 `fonts/files/`，已经有的跳过；`npm run fonts -- --check` 只核对（缺了或对不上退出码 1），`--only kuaile,huangyou` 只下几款。来源都是 npmmirror 上带完整字库的 npm 包（`@fontpkg/source-han-sans-sc-vf`、`@fontpkg/source-han-serif-sc-vf`、`@fontpkg/lxgw-wen-kai`、`@fontpkg/smiley-sans`、`@expo-google-fonts/zcool-kuaile`、`…/zcool-qingke-huangyou`、`…/zcool-xiaowei`、`…/ma-shan-zheng`），`source` 写成 `<tgz 地址>#<包里的路径>`，直连不走代理；以后换成 GitHub 地址时，设了 `VC_GITHUB_PROXY` 就经这个代理用 curl 下（没设直连）。都是完整字库，不是按 unicode-range 切片的 webfont。
- **渲染**：只从字体文件加载（`FontFace`，加载完才出帧），不用系统同名字体、不联网。文件缺失时（只会出现在没跑 `npm run fonts` 的开发机上）按 `fontFamilyOf` 里的系统字体出，`vc-render` 在 stderr 提示“字体文件缺失……跑 npm run fonts 下载”，不报错；`--font-sheet` 的 `missing` 列出缺的。
- **给元件和片型用的接口**（`src/fonts.ts`）：

  ```tsx
  import {fontFamilyOf, useKitFonts} from '<底座>/src/fonts.ts';

  const Title: React.FC<{text: string}> = ({text}) => {
    useKitFonts(['kuaile', 'sans']);           // 只写实际用到的编号；mono、undefined 会被忽略；没加载完就 delayRender
    return <div style={{fontFamily: fontFamilyOf('kuaile')}}>{text}</div>;   // "ZCOOL KuaiLe", "PingFang SC", …, sans-serif
  };
  ```

  - `fontFamilyOf(id)`：CSS `font-family`，字体库的字体在前，后面是退回的系统字体；`mono` 是系统等宽字体，认不出的编号按黑体。纯函数，Node 里也能用（也在 `src/font-catalog.ts`）。
  - `useKitFonts(ids)`：组件里调用（Hook），这几款字体没加载完不出帧；同一页面每款只加载一次。风格对象用 `styleFontIds(style)`（`src/look.ts`）拿到 title、body、label 三个编号。
  - 另有 `isKitFontAvailable(id)`（文件在不在）、`loadKitFont(id)`（不在组件里时手动加载，返回 Promise<boolean>）、`FONT_CATALOG`、`FONT_IDS`。
  - 字体文件地址：先看环境变量 `VC_KIT_FONTS`（`{文件名: 地址}` 的 JSON；vc-render 的 bundle 不打字体文件，渲染时由本地服务提供，见 `cli/fonts.ts` 的 `startFontServer()`，env 当 `envVariables` 传给 `selectComposition`／`renderMedia`／`renderStill`）；没有就用 webpack 的目录模块（`import.meta.webpackContext('../fonts/files')`）把现有的字体文件打进包——所以任何把底座源码打进去的 Remotion 工程（Studio、专家工程）不用配置就能用。

## 依赖

`remotion` 和官方 `@remotion/*` 包都锁在 4.0.539，`@remotion/cli`、`@remotion/studio`、`@remotion/bundler`、`@remotion/renderer` 都在 `dependencies` 里（App 里要起 Studio，打包用 `npm ci --omit=dev`）。带了：bundler、renderer、cli、studio、player、media、media-utils、captions、transitions、motion-blur、light-leaks、noise、starburst、effects、animated-emoji、shapes、paths、layout-utils、rounded-text-box、svg-3d-engine、animation-utils、preload、gif、lottie（加 `lottie-web` 5.13.0）、three（加 `three` 0.187.0、`@react-three/fiber` 9.8.2）、rive、fonts、google-fonts、tailwind-v4、zod-types、sfx、web-renderer，另有 `mediabunny` 1.62.0、`zod` 4.5.4、React 19.3.1。

`npm ci --omit=dev` 后 `node_modules` 从 204 MB 涨到 393 MB（+189 MB；大头是 google-fonts 64 MB、lottie-web 26 MB、three 23 MB、cli 带的 babel 约 38 MB）。

没带的：

| 包 | 为什么 |
| --- | --- |
| `@remotion/skia` | 要 `@shopify/react-native-skia`，它连带四个平台的原生库（安卓、iOS、tvOS、macOS 各 90–225 MB），装上 700 MB 以上 |
| `@remotion/video-matting`、`@remotion/whisper-webgpu` | Studio 的可选依赖，各带 `onnxruntime-node`（220 MB）；抠像和浏览器里转写用不上 |
| `@remotion/tailwind` | Tailwind 3 的旧版，已经带了 `@remotion/tailwind-v4` |
| `@remotion/media-parser`、`@remotion/webcodecs` | 读取和转码媒体用 `mediabunny`，这两个是它之前的旧方案 |
| `@remotion/lambda`、`cloudrun`、`vercel`、`lambda-client`、`install-whisper-cpp`、`openai-whisper`、`elevenlabs`、`enable-scss`、`mcp`、`promo-pages` | 云端渲染、转写、配音服务、SCSS、站点用的，客户电脑上的底座用不上（studio 自己依赖的几个照样随它装） |

注意：`@remotion/google-fonts` 和 `@remotion/sfx` 渲染时要联网（取 Google 字体和 remotion.media 上的音效），成片里不要用，中文字体用字体库、音效用 `src/sfx/` 的内置音效。

## 实现要点

- **风格怎么生效**：`vc-render` 在 Node 里解析风格（内置的直接取，`STY-XXXX` 读文件、校验、合并），把完整风格对象作为 `styleSpec` 传进组合；各图层（`src/layers/`）只从风格对象取样式，`src/look.ts` 负责把颜色引用、描边阴影、入场动画落成 CSS。`props.json` 里不能写 `styleSpec`。Studio 里没有 `styleSpec` 时按 `style` 取内置风格。
- **素材怎么给到 Remotion**：渲染时起一个只监听 127.0.0.1 的本地文件服务，只读 `--assets` 目录（预览时是底图所在目录），支持 Range 和 CORS。素材不复制进 bundle，大视频由浏览器里的 Mediabunny 按 Range 分段读。
- **bundle 缓存**：按 `src/`、`package-lock.json`、`tsconfig.json` 的指纹缓存在 `<缓存目录>/bundle/<指纹>/`，模板不改就一直复用；所有客户、所有风格共用一份。改了模板第一次渲染会重打（约 10–30 秒），旧版本自动清掉。字体文件不进这份 bundle（`ContextReplacementPlugin` 把 `src/fonts.ts` 里的字体目录模块换成空的），渲染时会话起一个本地服务给字体，地址经 `envVariables` 的 `VC_KIT_FONTS` 交给页面。
- **片型**：`schema.ts` 的 `COMPOSITIONS` 是片型到组合的表（`TalkingHead`/`Cover`、`QuoteCards`/`QuoteCardsCover`、`DataCards`/`DataCardsCover`）；`vc-render` 先读 `template` 再按对应的 schema 校验。新片型的组件在 `src/Templates.tsx`，摘录卡在 `src/layers/Quote.tsx`（排版估算、标注落点和时间在 `src/lib/quote.ts`），数据卡片在 `src/layers/DataCard.tsx`（数字和排版在 `src/lib/data.ts`）。
- **文字标注**：荧光笔、划线、删除线是行内元素的背景色条（跨行也连着涂），圈和框是包着那几个字的描边加锥形遮罩，从起笔处“画”一圈；截图上的标注和 `inserts[].annotations` 共用 `layers/Marks.tsx`。
- **预览图**：`StylePreview` 组合用和成片一样的组件，冻结在动画走完的帧上，标题、强调大字、字卡、字幕自上而下排开、互不遮挡（钩子叠排的风格按叠排摆）；`layout` 是 avatar、split 时摆成头像、上下分屏版式的样子。
- **版式和资料区**（`src/scene.ts`，纯函数）：真人画面是一个矩形（全屏、头像、下半屏框），切换时位置、圆角、取景（`stage.focusX/focusY`、`zoom`）一起插值，视频始终是同一个 `<Video>`，按 cover 铺进矩形；矩形缩小时露出 `stage.background`。字卡、画中画、关系图放在“资料区”里：缺省是顶部标题条下面到字幕上面，头像（按它在上半还是下半）、下半屏框、进度标签、这段时间里出现的顶部大字都会让出地方；真人全屏且没有让位时和以前完全一样。
- **时间**（`src/lib/timing.ts`）：标注、要点标记、印章、关系图节点和连线没写 `atMs` 时的缺省出现时间；画动画和自动配音效都按它，两边对得上。
- **声音**：配乐和音效用 `@remotion/media` 的 `<Audio>` 叠在口播原声上。内置音效是 `scripts/make-sfx.ts` 合成的 wav（正弦和噪声加滤波，没有采样、没有版权问题），放在 `src/sfx/`，由 webpack 打进 bundle；改了合成脚本重新跑 `node scripts/make-sfx.ts` 再提交。
- **调色**：亮度、对比度、饱和度是 `<Video>` 上的 CSS filter，暗角和色调是叠在真人画面上的两层；都是原样时不加。
- **模糊铺底**：横屏口播、横图、横屏视频插入都用同一画面模糊放大铺底；模糊在 108×192 的小画布上做再放大，同一段视频只解码一次。直接对全屏元素加 CSS blur 在无头浏览器里是软件渲染，慢 3–4 倍。
- **颜色**：输出标成 BT.709、tv range、yuv420p。
- Remotion 会把组合的 `defaultProps` 和传入的 props 浅合并，所以 `Root.tsx` 的 `defaultProps` 只放必填项。
- stdout 接管道时 Node 的写入是异步的，退出前先等 stdout、stderr 写完，不然大的 JSON（`--print-style-schema`）会被截断。

## 开发和测试

```bash
cd packages/remotion-kit
env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy npm install   # registry 是 npmmirror
npm run typecheck        # tsc --noEmit，组件的 TSX 一起查
npm run fonts            # 下载字体库到 fonts/files/（约 80 MB，npmmirror 直连）
npm test                 # node --test：props 和风格 schema 校验、风格文件读取和合并、--check-style 等命令、路径解析、素材服务、字幕分页和高亮、配色、用量、版式和资料区、关系图排布、音效时间、字体库登记和 --list-fonts、新片型和摘录卡的校验和排版、README 覆盖了风格的每个字段
npm run test:render      # 冒烟：造素材，四种风格各渲一段竖屏小样，再渲横屏、showcase、仿 CNT-0005、两种新片型、--still、字体样张和预览图，用 ffprobe 核对（约 6 分钟）
bin/vc-render --prepare  # 预热 bundle 和浏览器，重新生成 previews/
```

要 Node ≥ 23.6（原生类型剥离），测试要 ffmpeg、ffprobe。

- 造测试素材：`npm run fixtures -- <目录>` 在 `<目录>/portrait`、`landscape`、`showcase`、`templates`、`cnt0005` 下生成粗剪片（ffmpeg 测试图案加正弦音，左上角有时间码和帧号，方便核对同步）、插入图和视频、手写字幕和 `props.json`；`portrait/props-<风格>.json` 是同一套素材换四种风格（不带品牌色，看各风格自己的配色）：

  ```bash
  bin/vc-render --props <目录>/portrait/props-knowledge.json --assets <目录>/portrait --out /tmp/成片.mp4 --cover /tmp/封面.jpg
  ffmpeg -ss 7.8 -i /tmp/成片.mp4 -frames:v 1 /tmp/帧.png    # 抽帧看：7.8 秒有字卡，10.5 秒有强调大字和画中画
  ```

  `showcase/` 把新能力都用上：仿对标视频的模板 `showcase/ws/operations/styles/STY-0001.json`（暗调、青红两种高亮、钩子叠排、开头逐词出字、等宽标签、四角括角、自动音效），3.6–9 秒头像版式（带标注和出处的截图、带标记和印章的字卡、进度标签），9–14.2 秒上下分屏（关系图、12 秒起顶部大字），配乐和一个点名的音效：

  ```bash
  VC_WORKSPACE=<目录>/showcase/ws bin/vc-render --props <目录>/showcase/props.json --assets <目录>/showcase --out /tmp/showcase.mp4
  ```

  `templates/` 是两种新片型（配音是正弦音，`quote-<风格>.json`、`data-<风格>.json` 四种内置风格各一份）；`cnt0005/` 仿 CNT-0005：客户模板 `cnt0005/ws/operations/styles/STY-0004.json`（站酷快乐体的标题和字幕、薄荷配色），4.2–10.2 秒头像版式里一张原文摘录卡（框、荧光笔、盖章）：

  ```bash
  bin/vc-render --props <目录>/templates/quote-knowledge.json --assets <目录>/templates --out /tmp/摘录.mp4 --cover /tmp/摘录封面.jpg
  VC_WORKSPACE=<目录>/cnt0005/ws bin/vc-render --still --props <目录>/cnt0005/props.json --assets <目录>/cnt0005 --at-ms 9300 --out /tmp/帧.jpg
  ```

- Studio 预览：`npm run studio -- --public-dir <素材目录>`，右侧改 props（`style` 写内置编号）；`StylePreview` 组合也能直接看。

## 安装注意

- 在本目录 `npm install`（不要跨平台拷 `node_modules`，`@remotion/compositor-*` 按平台装）。
- 第一次出片前可以跑一次 `bin/vc-render --prepare` 先备好 bundle 和渲染用的浏览器（缓存在 `VC_RENDER_CACHE`，缺省 `~/.cache/vc-render`）；Linux 上可以设 `VC_BROWSER_EXECUTABLE=/usr/bin/chromium` 用系统的浏览器。
- 字体：跑 `npm run fonts` 下载到 `fonts/files/`（约 80 MB，不进 Git）；`--prepare` 备的 bundle 里没有字体文件，不会重复占一份。系统里的 fonts-noto-cjk 只在字体文件缺失时兜底；没给 `VC_BROWSER_EXECUTABLE` 要下载浏览器时还要 `unzip`。

## 目录

| 路径 | 内容 |
| --- | --- |
| `bin/vc-render` | sh 包装，检查 Node 版本后跑 `cli/vc-render.ts` |
| `cli/` | 命令（Node）：参数、props 校验和路径解析（`job.ts`）、风格解析（`styles.ts`）、字体文件检查和字体服务（`fonts.ts`）、渲染会话、预览图、素材服务、bundle 缓存、浏览器、用量 |
| `fonts/` | 字体库：`fonts.json` 登记、`licenses/` 授权文本、`files/` 字体文件（`npm run fonts` 下载，不进 Git） |
| `src/style.ts` | 风格 schema（zod）、风格文件校验和合并；`src/builtin-styles.ts` 四种内置风格 |
| `src/` | Remotion 模板：`Root.tsx`（各组合）、`TalkingHead.tsx`、`Templates.tsx`（新片型和它们的封面）、`FontSheet.tsx`、`metadata.ts`（calculateMetadata）、`schema.ts`（props 的 zod 和片型表，Node 也用）、`fonts.ts`／`font-catalog.ts`（字体库接入）、`look.ts`（风格落成 CSS）、`layout.ts`（画布和安全区）、`scene.ts`（版式和资料区）、`layers/`（各图层）、`lib/`（字幕分页、文字、颜色、路径、标注时间、关系图排布、音效时间、摘录卡和数据卡片的排版，纯函数）、`sfx/`（内置音效） |
| `scripts/make-sfx.ts` | 合成内置音效 `src/sfx/*.wav` |
| `scripts/fetch-fonts.ts` | 下载字体库（`npm run fonts`） |
| `assets/sample-frame.svg` | 预览图的示意底图（中性室内背景加不带五官的人形剪影） |
| `previews/` | 四种内置风格的预览图（`--prepare` 生成） |
| `test/` | 单元测试、渲染冒烟测试、测试素材生成 |
