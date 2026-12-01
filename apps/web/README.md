# apps/web：知识到视频的生产工作台

本机工作台的网页（React + Vite + TypeScript），由 runner 托管。组织方式见 [`docs/mvp.md`](../../docs/mvp.md)“网页工作台的组织”：**对话是主体，主线是“资料 → 视频”**。中间永远是和数字员工的对话；左栏是视频列表和知识库；右侧参考面板按需打开（标签只有这条视频、知识库；风格与模板、决策记录、视频看板、IP 与用量从左栏底部的“更多”菜单或 ⌘K 打开，也在这个面板里），看资料不离开对话。数字员工交出来的东西在对话里做成能直接操作的卡：点选题、点一句稿子、点风格、在成片上点“这里要改”。

面板里的每样东西都能**一键加入对话**（变成输入框里的引用标签，随消息的 `refs` 发出）；动作按钮只在输入框里加一个**动作标签**（随消息的 `intent: {type}` 发出），**前端不带任何给数字员工的提示词**（docs/mvp.md“内置提示词不对外”，构建后 `scripts/check-prompts.ts` 会查 `dist/`）。

前端只和同源的 `/api/*` 打交道，请求直接到 runner（接口见 mvp.md 的“runner API”）；令牌在 runner 打开链接时写的 cookie 里，前端不管。界面规则按 [`DESIGN.md`](DESIGN.md)（第四版“夜场放映室”：暗底分层、半透明发丝线、对话区底下一层光尘，橙色只表示要你动手和正在跑）。客户能看到的地方一律叫“数字员工”，子代理叫“协作员工”。

## 地址

| 地址 | 内容 |
| --- | --- |
| `/` | 新视频（还不归属视频的新对话）：大输入框 + 快捷开始（上传资料、贴对标链接、继续最近的视频） |
| `/chat/<会话>` | 某个对话；绑了视频时顶部是这条视频的编号、标题和阶段条 |
| `/videos/<CNT>` | 这条视频最近的对话（还没有就是绑这条视频的空白页，第一句话发出时建会话），桌面上缺省展开“这条视频”面板 |
| `/videos/<CNT>?new=1` | 这条视频的新对话 |

查询参数：`panel=video|board|knowledge|styles|decisions|account|doc|decision|kb|none`（`doc` 带 `path=<工作区路径>`，媒体可带起播位置 `at=<毫秒>`；`decision` 带 `id=<DEC>`；`kb` 是知识库条目详情，带 `id=<编号>`；`video` 可带 `tab=选题|脚本|录制|剪辑|成片|决策|文件`，点对话里别的视频的引用时带 `cid=<CNT>`）；`mode=process`；`debug=1` 显示原始报错。旧地址（`/knowledge`、`/styles`、`/decisions`、`/account`、`/videos`、`/sessions/<id>`、`/videos/<CNT>?tab=`、`#session=`）都会换成对应的对话加面板。

> 对话地址用 `/chat/<会话>`。任何页面地址都可以带 `?token=<令牌>`（runner 写 cookie 后跳回去掉令牌的地址）。

## 交互

- **左栏**：新视频、⌘K；“视频”每条一行（标题 + 一个状态词：正在做／等你拍板／新回复／阶段），点了进它最近的对话；已交付的收成“已交付 N 条”，没绑视频的对话（终端里起的、工作台闲聊）收成“其他对话 N 个”；底部是知识库、boss／流程模式、“更多”菜单（风格与模板、决策记录、视频看板、IP 与用量）。窄屏上是抽屉。在别处做完、还没回来看的对话标“新回复”（`src/lib/seen.ts`：`localStorage['vc-seen']` 记每个会话看过时的 `updatedAt`，第一次见到的当作看过）。
- **对话头**：视频对话显示“标题 + 状态 + 阶段条（选题 → 已交付）”，点一下开关“这条视频”面板；同一条视频有几个对话时多一个“这条视频的 N 个对话”菜单（列出标题和时间，最后一项开新对话）；跳转在 ⌘K 里。编号只在悬停提示里。对话标题显示前去掉路径和链接（`sessionName`，旧标题是 runner 改规则之前起的），什么都不剩叫“新对话”。哪些对话归到视频由 runner 定（docs/mvp.md：带视频开始的，或者数字员工真的动过那条视频），新视频页开始的对话在数字员工建了视频之后会自己挪到那条视频下面。
- **交付物卡**（`src/lib/artifacts.ts` 从回复里认路径）：
  - 口播稿 `operations/contents/<CNT>/script.md`：稿纸，点任意一句 → 输入框加“把这句改成”动作标签和这句的引用
  - 录制指引 `recording-guide.md`：分段列表，“进入提词器”一键全屏
  - 成片 `data/media/<CNT>/final/成片-vNNN.mp4`：监视器 + 时间码，“确认成片”，“这里要改 00:12”加动作标签和带当前秒数的成片引用
  - 紧跟的只有一个确认选项的拍板并进卡里，确认直接带 `decision: {id, optionId}` 发出；并进来的卡带 `data-pending`，样子和待拍板卡一样（橙描边、外圈、“等你拍板”）
  - 卡片右上角放大：稿子、指引在右侧面板看全文，成片打开“这条视频”的成片页
- **拍板卡**：选题等多选项是选项块，点一下就发；选风格是横排预览图；只有确认的是主按钮 + “这里要改”。
- **一键加入对话**：知识库条目、视频（整条，看板卡片上也有）、成果文件、某一版成片（带当前播放位置 `atMs`）或封面、粗剪片、决策页、风格或模板、IP 旁边都有“加入对话”（列表里是一个加号），点了在当前对话的输入框上方加一个引用标签，同一样东西不重复加（成片再加一次只更新秒数），已加的显示“已加入”。面板里的长文（脚本、字幕、转写、正文、决策页、成果文件）选中一段，浮出“引用这段”，加一个 `quote` 标签。手机上面板是全屏页，加完自动回到对话。
- **动作标签**：新建 IP、补充定位、开新视频、找选题、拆成模板、写稿参考、换风格、设为默认风格、生成预览图、归到视频、继续下一步、这里要改、口播稿里点一句……点了只在输入框第一行开头加一个动作标签（显示名以 `GET /api/intents` 为准，拉一次缓存；拉不到用本地的短名字兜底）（一条消息最多一个，再点别的就替换），相关对象作为引用一起加上（资料、视频、风格、成片和秒数、选中的那句话），输入框里不出现任何提示词，占位提示跟着动作变；光标在最前面退格或点叉号删掉。只有标签没写字也能发。
- **输入框**：工具行只有“资料”（上传）、“引用”（等于打 `@`）两个带字的按钮和发送；`@` 引用视频、资料、当前视频的成果文件和成片、决策、风格、IP（候选只显示名字和类型，不显示路径）；选中后输入框里留一个「名字」（保留在句子里的位置，背后高亮），引用进标签行，发出的文字里就是「名字」、引用本身放 `refs`；退格紧挨着名字时整个删掉（连同引用）。名字是普通文字，输入法、撤销、粘贴都照常。行首 `/` 快捷指令（继续下一步、开新视频、找选题、拆模板、换风格、新建 IP 是动作标签；提词器、上传、知识库、这条视频、看板、决策是界面动作；支持拼音首字母）。粘贴平台视频或网页链接时提示“加入知识库”（直接 `POST /api/knowledge`，不经过对话；只贴了链接的输入框会清空）和“拆成模板？”（加动作标签）；视频号链接提示上传。文件拖到窗口任意位置上传，随下一条消息发出。
- **知识库面板**：顶上“贴链接”（平台视频或网页文章，后台导入，不经过数字员工）、上传文件（也可以拖进面板）；按来源筛（上传、抖音、小红书、B 站、YouTube、网页、其他）和关键词搜（`?q=`，搜得到字幕和正文）；要你处理的（需要上传、导入中）排前面，导入中显示正在跑的步骤，需要上传的显示原因和上传入口（视频链接导不进来的“上传视频”带 `replaces=<编号>` 挂回这一条，那条回到处理中、不新增条目，详情里显示“你补传的”；文章导不进来的照旧单独上传）；每条显示封面、标题、作者或来源、时长或字数（文章、文档用 `chars`）、归属视频、用在了哪些视频和模板。条目详情在面板里打开（带返回）：元数据、互动数、封面、画面截图（联系表）、字幕（按时间）／转写／正文（Markdown）／分析笔记全文、原链接；链接导入的视频标明“原视频已删除，只保留文字和画面截图”。“这条视频”面板的选题页下面列出这条视频的参考资料。
- **回复里的文件**：工作区路径（裸路径、行内代码里的路径、Markdown 链接）显示成引用标签（`pathTag`：“文件 口播稿”“成片 v001”），点开在右侧面板（`Markdown` 组件接管 `a[data-path]` 的点击，按住 ⌘／Ctrl 照旧新标签页开）；外面的网页链接才开新标签页。
- **⌘K**：跳到视频、对话、面板，或开新对话。
- **运行中**：boss 模式一行（在做什么、几个协作员工、用了多久），上面最多三条这一轮做完的步骤（`doneSteps`：之前的 status 去掉“正在”）；刚发出还没进度时写“收到，在想怎么做…”。流程模式显示每段话、操作组（工具写中文动词，`toolLine`）和协作员工时间线，桌面上缺省展开“这条视频”面板；“这一轮做完了”只写用时。
- **排队和停止**：一轮在跑时发送键写“排队”，说的话先留在前端（runner 正在跑时收消息返回 409），以虚线气泡排在运行行下面，这一轮结束（本地的 running 变成 false）自动发出；再说就并进去（`src/lib/queue.ts`）。气泡上可以“撤回”（放回输入框）或“停下，先说这个”（停止这一轮，停了就发）。排着的话只在当前页面里，刷新就没了。终端里起的一轮（会话列表的 `stoppable: false`）网页停不了，不给停止按钮，写“终端里在跑，做完就能接着说”。“停止”点了写“正在停…”；停下的一轮（runner 先出 system“已停止”再出 `turn_end ok:false`）说“已停下，接着说要怎么改”，不算没做完。
- **等你拍板**：最后一条客户消息之后有没回复的拍板卡（`pendingDecision`）时，输入框占位写“选上面的，或者直接说你的想法”；往上翻、卡不在视野里时，底部浮的按钮先写“等你拍板 ↓”，点了滚到那张卡。
- **标签页标题**：`src/lib/title.ts`，“视频标题 · video-core”前面挂对话状态：“● 等你拍板”＞“✓ 做完了”（切走时做完的，切回来去掉）＞“正在做…”。
- **出错不展示**：中间的失败（某个操作出错、协作员工出错、被拦下的操作）不标红、不计数、不显示报错摘要；整轮没做完（`error` 事件或 `turn_end.ok === false`，客户自己停下的除外）只说一句“这一轮没做完，可以再说一次或换个说法”，每轮一次。原始报错进浏览器控制台；地址带 `?debug=1` 或 `localStorage['vc-debug']='1'` 时照旧显示。
- **滚动不抢**：只有停在最底部时新内容才跟着到底；往上翻就停止跟随，底部浮“有新内容 ↓”（没有新内容时是“回到最新”），点了平滑滚到底并恢复跟随；上方卡片、图片撑高时交给浏览器的滚动锚定，不把正在看的内容顶走；自己发出消息时滚到底一次；每个会话记住上次看的位置，切回来时回到原处；打开面板、加标签不动滚动位置。
- **提词器**：全屏宋体大字，空格开始／暂停、↑↓调速、+／- 字号、M 镜像、Esc 退出。
- **窄屏**：<760px 左栏是抽屉、面板全屏、对话占满；760–1180px 面板盖在对话上；加标签和选文件时先收起盖住输入框的面板。
- **快速／专家模式**（docs/mvp.md“Remotion 底座：快速模式和专家模式”，和 boss／流程模式是两回事）：“这条视频”面板标题下写“快速模式”或“专家模式”（`content.mode`，没给当快速）。流程模式下快速模式的视频有“切到专家模式”，点了只加动作标签 `to_expert`（看别的视频时带上那条视频的引用），由数字员工展开工程；boss 模式不给。
- **主题一栏**（`ThemeBlock`，两种模式、boss／流程都有）：平时一行摘要（标题字体、正文字体、两个强调色色块），点开改：字体从 `GET /api/fonts` 的字体库里挑（不列等宽；每款有预览图就显示图，所有字体共用一张字体表时放在下拉顶上），“随风格”去掉覆盖；颜色用取色器（停半秒再改）或直接写 #RRGGBB，改过的有“还原”。改了直接 `PATCH /api/themes/<CNT>`（`{set}` 或 `{reset}`），不经过对话；400 的逐项原因换成中文字段名，安静地写在这一栏底下，值退回原来的。主题接口还没有时整栏不显示。没覆盖的项显示 show 结果里的 `resolved`（合并后的值，mvp 没写，runner 没给就写“随风格”）。
- **视频工作台**（`Workbench.tsx`，专家模式的视频、当前对话的视频才有，手机上不给）：对话头的“工作台”或面板里的“打开视频工作台”打开。打开时左边是对话（约三分之一宽，360–560px，分隔条可拖，宽度记在 `localStorage['vc-bench-chat']`），右边一大块嵌 `POST /api/studio/<CNT>/open` 给的 Studio 地址（iframe）；左栏收成抽屉，参考面板盖在 Studio 上。开着时每秒 `GET /api/studio/<CNT>`，`selection.seq` 变了就把选中加成 `frame` 引用标签（“画面 第 361 帧 · 字卡标题”，元件名和源码位置在悬停提示里；一条视频只留一个，新选的替换旧的），输入框只亮一下、不抢焦点，不自动发送；刚打开时查到的旧选中不加。对话里点画面引用：打开工作台并 `POST seek` 跳到那一帧。顶上“版本 v003”点开是只读的版本列表（`GET versions`）。收起时 `POST close`；切到别的对话不关（runner 同时最多留两个）。起不来、被关掉时只说一句并给“再试一次／重新打开”，原因进控制台。刷新后还开着（`sessionStorage['vc-bench']`）。
- **改前／改后**：`compare` 事件在对话里是一张卡（boss 模式也显示），两张图并排，点开全屏大图（Esc 收起）；是当前对话的专家视频时有“在工作台里看”，跳到那一帧。

**两种模式**（左栏底部切换，记在 `localStorage`，地址栏带 `?mode=process`，随每条消息发给 runner）：boss 模式只显示结果（客户的话、拍板卡、每轮最后那条回复和交付物、错误，运行中一行）；流程模式显示过程。

## 命令

```bash
cd apps/web
env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy npm install

npm run dev         # Vite 开发服务器 :5173，/api 转发到 VC_API（缺省 http://127.0.0.1:8080，即 mock）
npm run mock        # 假 runner（见下），缺省监听 8080
npm run build       # tsc --noEmit + vite build + scripts/check-prompts.ts（dist/ 里不能有提示词句子），产物在 dist/（runner 托管它）
npm run preview     # 预览 dist/，转发同上
npm test            # vitest（见下）
npm run typecheck   # tsc --noEmit（含 mock/、scripts/、test/）
npm run screenshot -- <网址> <输出.png> [--width 1440] [--height 900] [--wait 2500] [--eval "<js>"]... [--print]
```

要求 Node ≥ 23.6（mock 和截图脚本直接跑 TS）。

- 连 mock：一个终端 `npm run mock`，另一个 `npm run dev`，打开 http://localhost:5173 。
- 连一个真的 runner：`VC_API=http://127.0.0.1:18787 VC_RUNNER_TOKEN=<令牌> npm run dev`，转发时带上 Bearer 令牌（令牌在工作区的 `.video-core/web-token`）。

测试覆盖：停下、做完的步骤、等你拍板、排队、标签页标题、新回复、工具中文名（`interaction`），路由和面板状态（`route`）、窄屏布局推导和左栏分组（`layout`）、输入框的 `@`／`/`／链接识别（`compose`）、交付物识别和稿子解析（`artifacts`）、卡片动作的动作标签和请求体（`cards`）、知识库的规整、筛选、详情推导、粘贴提示和接口（`knowledge`、`knowledge-ui`）、引用标签增删去重、`refs`／`intent` 请求体、选中引用、滚动跟随推导（`refs`）、输入框里的标签和 `user.refs` 显示（`composer-refs`）、出错不展示（`derive`）、前端没有内置提示词（`no-prompts`）、拍板卡、路径识别、Markdown、事件流重连；专家模式：`content.mode`、主题和字体库的规整、改主题失败的原因、画面引用、工作台的选中推导和宽度、版本、对比图（`expert`），视频面板的模式和“切到专家模式”、主题一栏、工作台轮询选中和跳帧、对比图大图（`expert-ui`）；App 的首次设置（两步的推导、浏览器登录和登录码兜底、挡住的整页、工作区一行）、模型表单（厂商预设、停 0.8 秒自动测试和自动保存、测不通的原因）、设置面板、“已经登录了”的提示（`setup`）。

## mock

`mock/server.ts`（`npm run mock`）实现前端用到的接口：会话（含 `?content=`、建会话带 `{content}`、发消息带 `contentId` 绑视频）、事件和 SSE、上传、素材、内容列表和详情（`/api/contents/<CNT>`）、决策、IP、账号、风格、用量、文件（含 Range）。返回值和错误码对齐 runner（发消息 202 `{ok, userSeq}`，上传 201，停止 `{ok, stopping}`，不存在的视频 400/404，错误 `{error: "<中文说明>"}`）。

- 环境变量：`MOCK_PORT`（缺省 8080）、`MOCK_SPEED`（剧本节奏倍数，缺省 1）、`MOCK_WORKSPACE`（缺省 `var/mock-workspace`，每次启动重建档案）。
- 预置（`mock/seed-data.ts`）：两个 IP、三个平台账号、几条视频分在各个阶段并带成果文件、粗剪片、成片、上传素材、知识库资料、十几个决策、两个自定义模板；风格预览图用 `packages/remotion-kit/previews/*.jpg`，视频用 ffmpeg 现生成。
- 会话：`demo-web`（绑 CNT-0001，主线走到成片待确认）、`demo-lawyer`（绑 CNT-0003，口播稿待确认）、`demo-old`（绑 CNT-0002）、`demo-desk`（闲聊）、`demo-terminal`（终端里起的会话，慢慢跑约 5 分钟，显示运行中）、`demo-studio`（绑 CNT-0007，专家模式：切过去的一轮、带画面引用改字卡的一轮和一组改前改后）。
- 专家模式（`mock/expert.ts`）：CNT-0007 是专家模式，别的是快速模式。`GET/PATCH /api/themes/<CNT 或 IP>`（show 多给 `resolved`；PATCH 校验字体编号和颜色，两个强调色一样时 400，`error` 一行一个“字段：原因”）；`GET /api/fonts`（每款一张 SVG 预览，`mashan` 当作文件不在）；`/api/studio/<CNT>/open|close|seek|versions` 和状态（open 等一秒多，看得到“正在打开”；只有专家视频能开）。Studio 地址指向 mock 自己的假页面 `/studio-mock/<CNT>/`：点画面里的元件就算选中，网页一秒内加成画面引用；也可以从别处 `POST /studio-mock/<CNT>/select {element, frame}`（截图脚本用）。动作 `to_expert` 真的把视频切成专家；专家视频的对话里带画面引用发话，回一句并在 `turn_end` 之后发 `compare`（SVG 画的改前改后）。
- 剧本（`mock/scenario.ts`）：新对话第一句走主线（开新视频 → 选题卡 → 口播稿 + 确认 → 录制指引 → 上传口播 → 剪辑交付成片 + 确认）；回复里的路径和真实 runner 的格式一致，所以交付物卡在 mock 和真实环境里一样出现。旧版预填的几句话（设为默认风格、生成预览图、拆成模板、换风格）也还认。
- `GET /api/intents`：动作类型和显示名（mock 自己的表）。补传 `PUT /api/uploads?replaces=<编号>` 和 runner 规则一样（只接导不进来的视频链接条目 + 视频文件，挂成 `customerUpload`）。
- 知识库（`mock/knowledge.ts`）：预置处理完的抖音、小红书、公众号文章，在转写的 B 站，要客户上传的 YouTube，排队的网页；`POST /api/knowledge` 走一条假的后台流水线（返回整条记录，新建 201、去重 200），`GET /api/knowledge?q=` 也搜字幕和正文，`GET /api/knowledge/<编号>` 带全文。链接里带 `fail`／`login` 的导不进来，带 `limit` 的返回 429。
- 引用和动作：发消息的 `refs`、`intent` 记进 `user` 事件（动作名按 mock 自己的表），回复里复述；`set_default_style`、`preview_style`、`make_template`、`change_style` 按引用里的风格和 IP 真的改 mock 数据；只有动作没有话时问一句。
- 小机关：消息正文是 `#401`、`#402` 时返回对应状态码；`#slow` 跑半分钟、不停出操作和回复（看滚动跟随）；一轮在跑时再发得到 409。

## 截图自检

页面一直连着 SSE，`chrome --headless --screenshot` 会一直等网络空闲而卡住，`scripts/screenshot.ts` 改用 DevTools 协议：打开、等几秒、按顺序执行 `--eval` 的脚本（点按钮、填输入框、滚动）、截图。用本机 Chrome；没有时用 `CHROME=<Chrome Headless Shell 路径>`。

```bash
MOCK_PORT=8790 npm run mock &
npm run build && VC_API=http://127.0.0.1:8790 npx vite preview --host 127.0.0.1 --port 4173 &
npm run screenshot -- "http://127.0.0.1:4173/chat/demo-web" var/screenshots/v3/video-final-boss.png
npm run screenshot -- "http://127.0.0.1:4173/chat/demo-web?mode=process" var/screenshots/v3/video-process.png
npm run screenshot -- "http://127.0.0.1:4173/" var/screenshots/v3/m-new.png --width 390 --height 844
```

第三版的截图在 `var/screenshots/v3/`，知识库、加入对话、动作标签、滚动跟随在 `var/screenshots/v3-kb/`（`real-*.png` 是真实环境只读打开的）。

## 目录

```
apps/web/
├── index.html
├── vite.config.ts              # /api 转发（可带 runner 令牌），vitest 配置（jsdom）
├── src/
│   ├── main.tsx
│   ├── App.tsx                 # 外壳：左栏、对话、参考面板、⌘K、提词器、整页拖放；地址 → 当前对话和面板
│   ├── styles.css              # 按 DESIGN.md
│   ├── api/                    # types、client（请求和中文错误）、normalize、stream（历史 + SSE 重连）、upload（XHR 进度）
│   ├── state/
│   │   ├── data.tsx            # 全应用数据：各列表定时拉、“是否在跑”的本地修正、上传
│   │   └── ui.tsx              # 当前对话／视频／面板、草稿（文字、引用标签、动作标签）、抽屉、提词器
│   ├── lib/
│   │   ├── route.ts            # 地址 ↔ 对话和面板
│   │   ├── layout.ts           # 宽度 → 桌面／平板／手机；左栏分组
│   │   ├── compose.ts          # @ 引用（变成 refs 和「名字」）、/ 命令、视频链接识别
│   │   ├── refs.ts             # 引用标签：构造、去重、标签文字、点开到哪、发消息的请求体
│   │   ├── intents.ts          # 动作标签：类型、显示名、占位提示、各按钮对应的动作（没有提示词）
│   │   ├── knowledge.ts        # 知识库：来源、筛选排序、详情推导、字幕解析、粘贴链接
│   │   ├── theme.ts            # 主题一栏：字段名、字体选项和预览图、颜色写法、出错原因
│   │   ├── studio.ts           # 视频工作台：选中 → 画面引用、能不能开、版本写法、对话栏宽度
│   │   ├── quote.ts            # 面板里选中一段 → quote 引用
│   │   ├── scroll.ts           # 对话的滚动跟随
│   │   ├── artifacts.ts        # 回复里的交付物、稿子和提词稿解析
│   │   ├── palette.ts          # ⌘K 的条目
│   │   ├── queue.ts            # 跑着时接着说的话：排队、并进、这一轮结束发出
│   │   ├── seen.ts、title.ts    # 左栏“新回复”、标签页标题前的状态
│   │   ├── stages.ts、derive.ts、markdown.ts、paths.ts、decision.ts、events.ts、attachments.ts、format.ts
│   ├── hooks/                  # useSessionEvents、useContentDetail、usePoll、useUploads
│   └── components/
│       ├── Rail.tsx、ChatHeader.tsx、Conversation.tsx、ChatView.tsx、Composer.tsx、LiveLine.tsx
│       ├── ArtifactCards.tsx、DecisionCard.tsx、Teleprompter.tsx、Palette.tsx、PanelHost.tsx
│       ├── AddRef.tsx          # “加入对话”按钮
│       ├── Particles.tsx       # 光尘层（画布，在所有内容之下）
│       ├── Workbench.tsx       # 视频工作台：嵌 Studio、每秒查选中、版本、分隔条
│       ├── CompareCard.tsx     # 对话里的改前／改后和大图
│       ├── panels/             # VideoPanel（这条视频）、ThemeBlock（主题一栏）、Knowledge（知识库和条目详情）、Panels（看板、风格、决策、账号、IP、文件）、DecisionDoc
│       └── Lists.tsx、StageBar.tsx、FileDoc.tsx、OpsGroup.tsx、Markdown.tsx、Icon.tsx 等
├── test/                       # vitest
├── mock/                       # server.ts、scenario.ts（剧本）、seed-data.ts（预置档案）、decisions.ts（决策页）、workspace.ts（文件和 ffmpeg）、expert.ts（主题、字体库、Studio 和假 Studio 页面）
├── scripts/                    # screenshot.ts（截图自检）、check-prompts.ts + prompt-patterns.ts（前端不带提示词）
└── var/                        # mock 工作区、截图（不进 Git）
```
