# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 这是什么

video-core（网页上的字标叫 VideoMaster）：开源的本机短视频工作台。用户在自己电脑上起 runner、在浏览器里打开本机网页，和数字员工（底层是 Claude Agent SDK 跑的 agent，用本机 Claude Code 的登录或 Anthropic 兼容接口）对话，核心流程是**素材库 → 对话出脚本或方案 → 成片**，也可以对话直接出片。没有账号、登录、订阅、服务端和数据上报（2026-11-23 定：开源、最小化）。各部分接口在 `docs/mvp.md`——**改接口先改 `docs/mvp.md`**，各部分照它对接。

文档、注释、界面文字、工作区里的记录都用中文。时区写死 `+08:00`。

产品里没有“智能体”“agent”的概念：用户能看到的文字（网页、数字员工说的话、命令的输出）一律叫“数字员工”，子代理叫“协作员工”。代码、事件名和开发文档里的 agent 是技术用语，照常用。

## 结构和数据流

```
浏览器 http://127.0.0.1:18787/?token=…（apps/web/dist，由 runner 托管；令牌换成 HttpOnly cookie）
  └─ apps/runner（npm start -- <工作区>：新建或升级工作区，PATH 前面加上仓库的 apps/runner/bin、packages/remotion-kit/bin）
        ├─ Agent SDK 会话（用 ~/.claude 的本机登录，或 VC_MODEL_* 指的接口）
        ├─ 知识库流水线（上传、链接导入、转写、抽文字）
        ├─ vc 命令和工具（vc teardown、vc cut、vc-render、vc-studio、ffmpeg、whisper-cli……）
        └─ 工作区（用户选的目录，由 template/ 生成，客户库 .video-core/vc.db）
```

| 路径 | 内容 |
| --- | --- |
| `apps/runner/` | 本机服务。`src/main.ts` 启动（准备工作区、打印并打开链接），`src/config.ts` 读环境变量和令牌文件，`src/auth.ts` 浏览器令牌和 cookie，`src/sessions.ts` 跑 SDK 会话，`src/model.ts` 把模型设置换成环境变量和能力限制，`src/childenv.ts` 给子进程拼白名单环境变量，`src/events.ts` 把 SDK 消息归一成事件，`src/transcripts.ts` 发现终端里起的会话，`src/db/` 是客户库，`src/knowledge/`、`src/materials.ts` 是素材库，`src/vc/` 是给 agent 用的 `vc` 命令，`src/tools/` 是 `vc` 的工具子命令（原来工作区里的 Python 工具改写过来的） |
| `apps/web/` | React + Vite 前端：对话框，模式按视频（快速模式只看结果；专家模式看过程、决策页、内容面板，有视频工作台），没有全局开关 |
| `packages/remotion-kit/` | Remotion 底座，全局唯一一份（Remotion 4.0.539 锁死，官方 `@remotion/*` 包尽量装全）：`src/`（主题即风格 schema、口播包装和其他片型、图层、`fonts.ts`）、`fonts/`（字体库）、`elements/`（专家工程用的可交互元件）、`studio/`（专家工程的脚手架、展开、检查规则、Studio 桥接）、`bin/vc-render`（快速模式，props 校验很严，见 `src/schema.ts`）、`bin/vc-studio`（专家模式） |
| `template/` | 工作区模板：给工作区里的 agent 看的规则（`AGENTS.md`，`CLAUDE.md` 只 `@AGENTS.md`）、项目 Skill；工具是仓库里的 `vc` 子命令，模板里没有 Python 和 git 依赖 |

几条跨文件才看得出的约定：

- **存储**：业务数据（IP、账号、内容、决策、素材、会话索引、用量）都在工作区 `.video-core/vc.db`（`node:sqlite`，WAL），只由本机的 runner 和 `vc` 命令打开，agent 通过 `vc` 命令读写。没有服务端数据库。
- **决策页就是记录**：`vc decide open` 生成 `operations/contents/<CNT>/decisions/<DEC>.md`（带成果全文快照），回复里放它打印的 decision 代码块；网页点卡时前端带 `decision: {id, optionId}`，runner 先记录再转给 agent 并加 `[决策已记录 DEC-XXXX]`。确认类决策只有一个选项，id 固定为 `confirm`。终端里的会话没有卡片，用带编号的文字选项。没有 Stop hook，也没有每轮检查。
- **输入标记**：runner 给每条网页输入加 `[网页输入][快速模式]`／`[网页输入][专家模式]`，按这条输入所在对话绑定的视频算：视频的 `content.mode` 是 `expert` 写 `[专家模式]`，快速模式的视频和没绑视频的对话写 `[快速模式]`；网页不再发全局模式，以前存下的 `[boss模式]`／`[流程模式]` 照旧能解析，当快速、专家。没有 `[网页输入]` 的是终端里对工作区开的 claude 会话（`transcripts.ts` 从会话文件发现，来源值沿用旧名 `feishu`，数据库 CHECK 约束里也是它），按快速模式。工作区 `AGENTS.md`（“入口和模式”的标记表）和 `apps/runner/src/prompt.ts` 必须一致。
- **动画风格**：内置 `clean`、`knowledge`、`variety`、`business` 定义在 `packages/remotion-kit/src/builtin-styles.ts`，风格 schema 在 `src/style.ts`（README 的字段表由测试保证和 schema 一致）；客户自己的模板是 `operations/styles/STY-XXXX.json`（`{name, base, overrides}`），登记、预览、解析走 `vc style`，`vc` 再调 `vc-render --check-style/--print-style/--preview`。版式（真人缩成头像、上下分屏）、标注和印章、进度标签、关系图、顶部大字、配乐音效、调色也是风格字段加 `props.json` 字段；真人画面在哪、资料放哪一段由 `src/scene.ts` 算，内置音效是 `scripts/make-sfx.ts` 合成的 `src/sfx/*.wav`。
- **视频的模式：快速和专家**（`docs/mvp.md`“视频的模式：快速和专家”“Remotion 底座：快速模式和专家模式”；2026-11-04 起取代 boss／流程，原 boss 并进快速、原流程并进专家）：每条视频各自一个（客户库 `content.mode`：`fast` 缺省、`expert`），没有全局开关。快速模式对话里只给结果，脚本、成片两处拍板，数字员工只写参数、调 `vc-render`（`template`：`talking-head`、`quote-cards`、`data-cards`，字段以 `vc-render --print-props-schema` 为准）和 `vc theme`，不写 Remotion 代码；专家模式看过程、决策页、删词表，选题说明、脚本、录制前准备、成片几处拍板，到剪辑时数字员工先照快速模式写好 props 再 `vc-studio new <CNT> --from props`，之后在工程里改、`vc-studio render` 出片。切换由客户在视频面板里点“切到专家模式”（`POST /api/contents/:cnt/mode`；已有 props 时 runner 当场在后台展开工程，建了工程就不能退回快速），不经过数字员工，没有切模式的动作；快速模式做不到的效果，数字员工请客户去点。专家工程在 `data/media/<CNT>/studio/`，三层：`theme.json`（同 STY 文件）、`src/scenes/`（只摆元件，写具体值）、`src/elements/`（`Interactive.withSchema`，样式从 `useTheme()` 取），规矩由 `vc-studio check` 查。网页的视频工作台嵌 runner 起的 Studio（`vc-studio open`，桥接用一次性令牌 `X-VC-Bridge`，不用 runner 的 Bearer）；点选画面成引用行 `引用：画面 CNT-XXXX 第 N 帧 · <元件> · <文件:行>`，改完 runner 发 `compare` 事件。每条视频不装依赖、不跑 npm／npx。
- **主题和字体库**：`vc theme fonts|show|set|reset|save` 统一改字体、配色、字号：快速模式改的是风格（目标没有专属主题就新建一个 STY 指过去），专家模式改 `studio/theme.json`；runner API `GET/PATCH /api/themes/:target`、`GET /api/fonts`。字体库在 `packages/remotion-kit/fonts/`：`fonts.json` 登记 8 款 OFL 字体（`sans`、`serif`、`wenkai`、`smiley`、`kuaile`、`huangyou`、`xiaowei`、`mashan`，另有只能用在 `fonts.label` 的 `mono`），字体文件由 `npm run fonts` 按 sha256 下载到 `fonts/files/`（不进 Git），授权在 `fonts/licenses/`；渲染只从字体文件加载，不用系统字体、不联网。
- **`vc fetch`**（`apps/runner/src/fetch/`）支持抖音、小红书、B 站、YouTube，一个平台一个 provider（`providers/`），共用模块各一处，加平台照 `apps/runner/README.md` 的清单做；YouTube 走 yt-dlp 后端。只走匿名访客能看的公开网页：不登录、不用 cookie、不自己算签名、不换 UA 或 IP 重试，遇到登录或验证码就返回 2 请客户上传。边界和理由见 `docs/fetch-research.md`，改这块代码前先读；`npm run canary` 联网跑各平台的用例。
- **网页**（`apps/web/`）：和数字员工的对话是主体，左栏按视频分组的对话，右侧按需打开的参考面板；设计规则在 `apps/web/DESIGN.md`（第四版暗色“夜场放映室”，对话区底下有光尘层 `Particles.tsx`）。
- **工作区模板改了**：升根目录 `package.json` 的 `version`（模板版本取它），已有工作区用 `vc workspace upgrade` 更新（runner 每次启动会自动跑）。`apps/runner/test/tools-template.test.ts` 会因模板里出现断链、旧档案说法（`approvals.md`、`APR-`、`ops.py` 等）、`python3`、git 提交、装依赖或跑 npm／npx、boss／流程模式的说法，以及桌面 App、飞书、自带程序的说法而失败。上游 Skill（`remotion-best-practices`、`humanizer-zh`）原样复制，不改，见 `template/.agents/skills/UPSTREAM.md`；Remotion 只带 `remotion-best-practices` 一个目录（11 个子 Skill 以 `REFERENCE.md` 嵌在里面，项目文件指它们时写嵌套路径）。HyperFrames、media-use、趋势雷达，AI 实测类的 `video-ai-test-design`、`video-production-plan`、`video-storyboard`、飞书交付的 `feishu-delivery` 都不带；`video-brief` 并进了 `video-topic`。
- **模型和能力**：`VC_MODEL_BASE_URL`、`VC_MODEL_API_KEY`、`VC_MODEL_NAME` 三项（都不设就用本机 Claude Code 的登录）；runner 按 `docs/mvp.md`“本机运行”把它们换成 `ANTHROPIC_*` 环境变量。`VC_MODEL_VISION`、`VC_MODEL_WEB_SEARCH` 设成 0 时，runner 拦住读图片、去掉 WebSearch，并在系统提示里加一段“[模型能力]”；工作区 `AGENTS.md` 的“模型能力”一节和 `src/model.ts` 的 `capabilityNote` 必须一致。
- **工具和 Python 原版对拍**：`vc teardown`、`vc cut` 等是照 Python 原版逐行改写的，`apps/runner/test/parity/` 里有 golden 和对拍测试（Python 原版留在 `test/parity/reference/` 当基准）；改这些工具的行为要连 golden 一起更新。

## 命令

Node 代码直接用原生类型剥离运行（Node ≥ 23.6，建议 24）：只写可擦除 TS 语法（不用 enum、namespace、参数属性），相对导入带 `.ts`。每个 `apps/*`、`packages/*` 各自 `npm install`，没有 npm workspaces（根目录 `npm run setup` 一次装好）。

```bash
# 测试（各在自己目录下）
cd apps/runner && npm test && npx tsc --noEmit        # node --test；npm run smoke 会真跑一轮 agent（花额度）
cd apps/web && npm test && npm run build              # vitest；npm run mock + npm run dev 用假数据开发
cd packages/remotion-kit && npm test                 # npm run test:render 真渲染，较慢；npm run fonts 下载字体库到 fonts/files/

# 只跑一部分
node --test --test-name-pattern='决策' test/*.test.ts  # node --test 的包（runner、remotion-kit）
npx vitest run -t '决策卡'                              # web

# 本机起一套
(cd apps/web && npm run build)
export TEARDOWN_WHISPER_MODEL=<ggml-large-v3-turbo-q5_0.bin 的路径>
npm start -- var/workspace                            # 打印 http://127.0.0.1:18787/?token=… 并打开浏览器
```

本机开发数据放 `var/`（不进 Git）。

## 环境注意

- **不用测口播**：转写和粗剪工具（`vc teardown`、whisper、`vc cut`，和验证过的 Python 原版逐项对拍一致）已经验证过。新代码用夹具测，要视频就用 ffmpeg 生成（testsrc 加正弦音）。
- **性能先不管**：重活排队、转写减负这些都排在后面（`docs/mvp.md`“MVP 不做”）。
- **开源仓库**：代码、文档、测试夹具里不放密钥、内部地址、个人路径和账号；本机的代理、镜像、模型文件位置这类只对自己有用的设置不写进仓库。
