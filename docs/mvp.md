# 开发说明

video-core 是开源的本机短视频工作台：和数字员工对话，从素材库到脚本、方案，再到成片（或者对话直接出片）。这份写主线、目录、各部分之间的接口。各部分并行开发，**接口以本文为准**；要改接口先改这里。

## 主线（快速模式）

用户在本机工作台的网页里，从素材库或一个想法开始，一路走到拿到成片：

1. **找主题**：联网搜索（行业动态、热点、客户常问的问题；用 Claude Code 自带的 WebSearch、WebFetch，不接第三方搜索 API；客户端版换了第三方模型时用接口本身支持的搜索，不支持就只用知识库和客户给的链接），或读客户上传的资料（PDF、Word、PPT、图片）、已有素材（旧视频、录音先转写）。给 2–3 个选题，客户选一个（方向选择，用 decision 卡，不是阶段确认）。
2. **写稿**：口播稿，客户确认（快速模式确认点一：脚本）。
3. **录制指引**：分段提词稿、拍摄要求（竖屏、距离、光线、收音、背景）、要准备的材料清单。网页里直接贴出来，另存 md 文件。
4. **收素材**：客户上传口播和材料；转写，对照脚本查漏段。
5. **剪辑**：对照脚本删口误、重复、录废的段落（agent 判断，不经人工复核）→ 粗剪片和字幕 → 写包装 props → `vc-render` 渲染成片和封面。口播粗剪只用自己的 `vc cut`（2026-11-03 去掉成峰剪辑）：专家模式把删词表贴在对话里，客户在对话里说恢复或补删，改完再出粗剪片。
6. **交付**：成片、封面、标题文案，客户确认（快速模式确认点二：成片）。

客户可以从任何一步进来：有现成稿子从 3 开始，已经录好从 4 开始。

## 技术约定

- **界面用词**：用户能看到的地方（网页、数字员工说的话）一律叫“数字员工”，子代理叫“协作员工”，不出现“智能体”“agent”“子代理”。本文和代码里的 agent、事件名 `agent`／`agent_activity` 是技术用语，不改。

- 新代码用 Node 和 TypeScript。Node 代码直接用原生类型剥离运行（`node src/main.ts`，要求 Node ≥ 23.6，建议 24）：只写可擦除的 TS 语法（不用 enum、namespace、参数属性），相对导入带 `.ts` 后缀；`tsc --noEmit` 做类型检查；测试用 `node --test`。前端用 React + Vite。
- 每个 `apps/*`、`packages/*` 各有自己的 `package.json` 和 lockfile，不用 npm workspaces（并行开发时互不影响安装）。
- 工作区模板里原来的 Python 工具（`teardown.py`、`talking_cut.py`、`doctor.py` 等）已改写成 Node，收进 `vc` 子命令（见“本机运行”的“工具”）；Python 原版只留在 `apps/runner/test/parity/reference/` 当对拍基准。
- 下载依赖：npm 包按各目录的 lockfile 装；中国大陆网络可以用 `registry.npmmirror.com` 这类镜像。Chrome Headless Shell 由 `vc-render --prepare` 下载。
- 本机开发数据放 `var/`（不进 Git）。转写模型用 `TEARDOWN_WHISPER_MODEL` 指向 `ggml-large-v3-turbo-q5_0.bin`，或放进工作区的 `data/media/whisper-models/`。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/runner/` | 跑在用户电脑上的服务（`npm start` 起，托管网页）：Agent SDK 会话、事件、素材处理、文件、用量；工作区工具 `vc` |
| `apps/web/` | 前端：对话框、按视频的快速／专家模式、会话列表、上传、决策卡、成片预览、视频工作台 |
| `packages/remotion-kit/` | 全局唯一的 Remotion 底座：主题（风格）、字体库、片型、元件；快速模式的 `vc-render`，专家模式的 `vc-studio`（见“Remotion 底座：快速模式和专家模式”） |
| `template/` | 工作区模板：规则、Skill；工具是 `vc` 子命令，模板里没有 Python 和 git 依赖；版本是仓库根目录 `package.json` 的 `version` |

## 本机运行（2026-11-23 起开源、没有登录和服务端）

一条命令起 runner：`npm start -- <工作区目录>`（即 `node apps/runner/src/main.ts <工作区目录>`）。runner 托管 `apps/web/dist`，打印带令牌的本机链接并用系统浏览器打开。没有桌面 App、账号、登录、订阅和会话数据上报；数字员工用本机 Claude Code 的登录（或 `VC_MODEL_*` 指的 Anthropic 兼容接口）。

- **工作区**：目录不存在或是空的就从 `template/` 新建，已经是工作区就按模板升级（改过的文件跳过）。
- **只在本机**：HOST 缺省 `127.0.0.1`，端口缺省 18787；只认 Host 头是 `127.0.0.1:<端口>` 或 `localhost:<端口>` 的请求（防 DNS rebinding），否则 403。
- **令牌**：`RUNNER_TOKEN`；没设就用工作区里的 `.video-core/web-token`（第一次启动生成，权限 600）。`/api/*` 要 `Authorization: Bearer <令牌>` 或 cookie `vc_token_<端口>`；打开 `/?token=<令牌>` 时写这个 HttpOnly、SameSite=Strict 的 cookie 并 302 到去掉令牌的地址。静态页面不鉴权（页面里没有数据）。
- **PATH**：启动时把仓库的 `apps/runner/bin`、`packages/remotion-kit/bin` 加到 PATH 前面，数字员工直接用 `vc`、`vc-render`、`vc-studio`。ffmpeg、ffprobe、whisper-cli 和转写模型由用户自己装（`vc doctor` 检查）。
- **会话隔离**：`settingSources: ['project', 'local']`（不加载客户自己的 `~/.claude`）；`CLAUDE_CONFIG_DIR` 显式写进 claude 进程的环境变量；启动时把工作区写进 `<configDir>/.claude.json` 的信任列表；`settings` 合并工作区放行清单和 `skipWebFetchPreflight: true`。
- **环境变量白名单**：传给 claude 和各个工具的环境变量按白名单拼（PATH、HOME、LANG、LC_*、TMPDIR、TZ、`VC_*`、`TEARDOWN_WHISPER_MODEL`、`npm_config_registry`、`XDG_CACHE_HOME`），不含 runner 令牌、设备令牌和模型密钥以外的任何密钥；抖音令牌也不给。
- **模型环境变量**（`src/model.ts` 的 `modelEnv`）：

  | 情况 | 设什么 |
  | --- | --- |
  | 接口地址为空或是 `https://api.anthropic.com` | 不设 `ANTHROPIC_BASE_URL`；`ANTHROPIC_API_KEY=<密钥>` |
  | 其他地址 | `ANTHROPIC_BASE_URL=<规整后：去掉结尾的 / 和 /v1>`、`ANTHROPIC_AUTH_TOKEN=<密钥>`，不设 `ANTHROPIC_API_KEY`；`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`、`API_TIMEOUT_MS=600000`；有输出上限时 `CLAUDE_CODE_MAX_OUTPUT_TOKENS` |
  | 模型名不空 | `ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_OPUS_MODEL`、`ANTHROPIC_DEFAULT_SONNET_MODEL`、`ANTHROPIC_DEFAULT_HAIKU_MODEL`、`CLAUDE_CODE_SUBAGENT_MODEL` 都设成它，SDK 的 `options.model` 也是它 |
  | 都设 | `DISABLE_AUTOUPDATER=1`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_TELEMETRY=1` |
  | 有代理 | 走现有 `VC_CLAUDE_PROXY` 的逻辑（只给 claude 进程，数字员工跑的命令照旧直连） |

- **模型能力**：`caps.webSearch=false` 时 `disallowedTools: ['WebSearch']`；`caps.vision=false` 时用 PreToolUse hook 拦住 Read 读 `.jpg .jpeg .png .webp .gif`，回“当前模型看不了图片，改用 ffprobe 和文字核对”。两条都写进 `systemPrompt.append` 的一段“[模型能力]”说明，工作区 `AGENTS.md`“模型能力”一节和它一致。接口不是 Anthropic 时，压缩阈值缺省降到 100000。
- **模型设置**来自环境变量：`VC_MODEL_BASE_URL`、`VC_MODEL_API_KEY`、`VC_MODEL_NAME`、`VC_MODEL_VISION`、`VC_MODEL_WEB_SEARCH`（0／1，缺省官方接口都开、别的接口都关）、`VC_MODEL_MAX_OUTPUT_TOKENS`；都没设时用本机 Claude Code 的登录（照旧带上 shell 里的 `ANTHROPIC_*`、`CLAUDE_CODE_OAUTH_TOKEN`）。改模型要重启 runner。
- **用量**：`GET /api/usage` 是本机统计（花费、轮数、渲染），多一个 `thirdParty`（接的不是官方接口时为 true，网页改看 token 数）。不计费、不限额。

### 工具（Node 写的 `vc` 子命令）

代码在 `apps/runner/src/tools/`，都是 `vc` 的子命令；参数、产物、给人看的输出和原来一样，最后多一行 JSON：

| 原来 | 改成 |
| --- | --- |
| `python3 .agents/skills/video-teardown/scripts/teardown.py …` | `vc teardown …`（退出码不变：缺 whisper 返回 3） |
| `python3 .agents/skills/video-edit/scripts/talking_cut.py plan\|render\|captions …` | `vc cut plan\|render\|captions …` |
| `python3 scripts/doctor.py [teardown\|edit] [CNT]` | `vc doctor [teardown\|edit] [CNT]`（查要用的程序和转写模型，不查 git、Python） |
| `python3 .agents/skills/short-video-sop/scripts/voiceover.py count\|compare …` | `vc voiceover count\|compare …` |
| `python3 .agents/skills/video-topic/scripts/extract_text.py <文件>` | `vc extract-text <文件>` |
| `python3 <插件>/vc.py init\|upgrade` | `vc workspace init <目录>`、`vc workspace upgrade [目录] [--force]`（不建 git 仓库；模板目录取 `VC_TEMPLATE_DIR`，缺省是仓库里的 `plugins/video-core/template`） |
| `python3 <插件>/vc.py cutter install` | 不要了（2026-11-03 去掉成峰剪辑） |
| `scripts/radar.py`、`social-trend-radar` Skill | 首版拿掉；HyperFrames、media-use 也不挂进工作区 |
| AI 实测类三个 Skill、`video-brief`、独立的 `remotion-*` 子 Skill | 2026-11-03 拿掉（真实会话里 Skill 工具一次没调用过，列表说明白占上下文）；`video-brief` 并进 `video-topic` 的“专家模式写选题说明”；Remotion 只带 `remotion-best-practices`；剩下的项目 Skill 的 description 都只写一句 |

工作区不再依赖 git 和 Python：规则里不要求本地提交，确认过的版本以决策页快照为准。


## 工作区约定（客户端版的工作区在客户选的目录里）

- 上传素材：`data/media/<CNT-XXXX 或 _inbox>/uploads/<时间>-<文件名>`，处理产物在旁边的 `<文件名>.work/`（沿用现有约定：`evidence.md`、`words.json`、`transcript.srt`、缩略图）。
- 剪辑目录 `data/media/CNT-XXXX/edit/`：
  - `cut/`：粗剪任务目录（`project.json`、`edit-list.json`、`cut-selection.json`、`transcript.json`，格式同 `talking_cut.py` 现有约定），`cut/a-roll.mp4` 粗剪片，`cut/captions.json` 字幕；
  - `assets/`：要插入的客户材料；
  - `props.json`：包装参数，见下节。
- 成片输出 `data/media/CNT-XXXX/final/`：`成片-vNNN.mp4`、`封面-vNNN.jpg`。
- 记录（IP、账号、内容、决策）见下面“存储与档案”。原来的主卡 front matter、`approvals.md`、APR、blob、`confirm_policy`、`ops.py` 的 sync/check 和 Stop hook 都不再用。
- 用量：`vc-render` 每次渲染往 `.video-core/usage.jsonl` 追加一行 `{"ts", "kind": "render", "seconds", "durationMs"}`（工作区根目录由环境变量 `VC_WORKSPACE` 给出，缺省取当前目录）；runner 把它导入数据库的 `usage` 表，自己每轮结束直接写库。

## 存储与档案

每个工作区一个 SQLite，放在工作区里；没有服务端数据库。

### 客户库 `.video-core/vc.db`

- 只由本机的 runner 和 `vc` 命令打开。用 Node 自带的 `node:sqlite`；每个连接都设 `journal_mode=WAL`、`busy_timeout=5000`；写事务要短，分配编号用 `BEGIN IMMEDIATE`。表结构带版本号，runner 和 `vc` 打开时自动升级。
- 表：`ip`、`account`、`content`、`decision`、`material`、`session`、`usage`（以及版本、编号计数这类内部表；`post`、`post_stat` 是为没做成的抖音发布留的空表）。编号格式 `IP-0001`、`ACC-0001`、`CNT-0001`、`DEC-0001`，由库分配，全工作区唯一，不复用。
- 内容的阶段：`选题 → 脚本 → 录制 → 剪辑 → 成片 → 已交付 → 已发布`（`已发布` 只有发到抖音的才有，由 runner 改；复盘不单独成阶段）；状态：`进行中`、`待确认`、`已确认`、`暂停`、`取消`；另有标题、所属 IP 和账号、平台、下一步。
- 长文仍是文件，库里只存路径：
  - `operations/ips/IP-0001.md`：IP 定位说明；
  - `operations/contents/CNT-0001/`：这条视频的成果文件（brief、脚本、录制指引、成片说明等，可以原地改）；
  - `operations/contents/CNT-0001/decisions/DEC-0001.md`：决策页（不挂在某条视频上的放 `operations/decisions/`）。

### 决策页

一次需要客户拍板的事（选题、确认脚本、确认成片、挑版本……）一页，它就是记录，写完结果后不再改：

- 头部：编号、类型（`选题`、`脚本`、`成片`、`发布`、`其他`；`发布` 留着没用）、所属视频、发起时间、状态（`待决定`、`已决定`、`作废`）。
- 问题和选项。
- 快照：发起时把要客户看的成果**全文**抄进页面（文本文件抄全文并记 sha256；视频、图片记路径、大小、sha256，能取到就记时长和尺寸）。成果文件之后可以随便改，确认过的版本留在这里。
- 结果：时间、来源（`网页`；`飞书` 只出现在以前的记录里）、谁、选了哪个、客户原话。

### `vc` 命令（工作区里的 agent 用，不直接写 SQL）

在 `apps/runner/bin/vc`，runner 启动时加进 PATH；工作区取 `VC_WORKSPACE`，缺省往上找含 `.video-core/` 的目录。成功时 stdout 最后一行输出 JSON，失败退出码非 0、stderr 说明原因。

```
vc ip add --name <名字> [--doc <路径>]                    → {"id":"IP-0001"}；doc 缺省记为 operations/ips/<IP>.md
vc ip set <IP> [--name] [--doc]
vc ip list | vc ip show <IP>
vc account add --ip <IP> --platform douyin|xiaohongshu|shipinhao --handle <账号名> [--url <链接>]
vc account list [--ip <IP>]
vc content add --title <标题> [--ip <IP>] [--account <ACC>] [--platform <平台>]   → 同时建 operations/contents/<CNT>/
vc content set <CNT> [--title] [--stage] [--status] [--next <下一步>] [--account] [--platform]
vc content list | vc content show <CNT>
vc decide open --kind 选题|脚本|成片|其他 [--content <CNT>] --title <标题> --question <问题>
               [--snapshot <文件>]... [--option <id>=<文字>[:<说明>]]... [--allow-text]
               → 建决策（待决定）和决策页；stdout 打印给网页用的 decision 代码块（带 decision_id），最后一行 JSON
vc decide close <DEC> --words <客户原话> [--option <id>] --source 网页 [--actor <谁>] [--session <会话>]
               → 写结果进库和决策页；带 --option confirm 即确认，脚本、成片类此时把内容状态改为“已确认”
vc decide cancel <DEC> [--reason <原因>]
vc decide list [--content <CNT>] [--status 待决定|已决定|作废]
vc usage
vc check                                                   → 只查不拦：库里登记的文件都在、链接不断；打印问题，退出码 0
vc history [--content <CNT>] [--session <会话>] [--q <关键词>] [--limit <条数，缺省 20>]
                                                           → 以前对话里客户原话和数字员工的回复（按时间，最近的 N 条，每条截到 300 字）；
                                                             --content 查涉及这条视频的所有对话，--q 只要含这些词的（空格分开都要有）
vc context [--session <会话>] [--hook]                     → 现在的状态：会话绑的视频（阶段、状态、下一步、待决定的决策、成果文件、成片版本），
                                                             没绑就列在做的视频；--hook 从 stdin 读 hook 输入里的 session_id，只打印给数字员工看的几行（不带 JSON）
```

### 决策卡和记录的衔接

- 确认类决策（脚本、成片，以及专家模式下的确认）只给一个选项，id 固定为 `confirm`；要改的意见不带选项、原话照记。`vc decide open` 对带视频的脚本、成片类决策会把内容状态改为“待确认”。

- agent 先 `vc decide open`，网页会话里把它打印的 decision 代码块原样放进回复（`decision_id` 字段带编号）；终端里的会话用带编号的文字选项问。
- 网页上点卡片：前端发消息时带 `decision: {id, optionId}`；runner 先替 agent 记录（`close`，来源网页，原话就是发出的文字），再把输入转给 agent，并在标记后加一行 `[决策已记录 DEC-0001]`，agent 不用再记。
- 客户用文字回复（网页里没点卡片，或在终端里），由 agent 判断是对哪个决策的回答，用 `vc decide close` 记录。

### 素材登记

runner 定时扫 `data/media/*/uploads/`，发现没登记的文件（agent 或用户复制进来的）就登记进 `material` 表并照常处理；原来的 `.video-core/materials.json` 迁进库里。

开了后台下载（见上）而转写模型还在下载时，素材处理和链接导入里要转写的那一步记“等转写模型下载完”，条目停在 processing，让出队列给别的条目，下好后接着做（前面的步骤不重做）；不用转写的（图片、无声视频、有平台字幕的链接）照常。确实没有模型（没有下载在进行）时照旧跳过转写。数字员工自己跑 `vc teardown` 时不等，退出码 3。

## 视频的模式：快速和专家（2026-11-04 定，取代 boss／流程）

客户看到的模式只有一组：**快速模式**和**专家模式**，而且是**每条视频各自的**（客户库 `content.mode`：`fast`／`expert`），没有全局开关。原来的 boss 模式并进快速模式，流程模式并进专家模式。

| | 快速模式（缺省） | 专家模式 |
| --- | --- | --- |
| 对话里给客户看什么 | 只看结果；脚本、成片两处拍板（原 boss） | 看过程、决策页、删词表、协作员工；选题、脚本、录制前准备、成片几处拍板（原流程） |
| 怎么出片 | 数字员工只写参数、调工具（`vc-render`、`vc theme`），不写代码 | 到剪辑时展开成专家工程（`vc-studio`），在视频工作台里逐帧精修 |
| 入口 | 网页、终端 | 只有网页 |

- **新视频缺省快速**；不属于哪条视频的对话（建 IP、找选题、拆模板、闲聊）和终端里来的输入都按快速。
- **在哪切**：绑了视频的对话，顶栏常驻一个“快速｜专家”开关（不打开面板也能看到、能切）；视频面板里也有同样的标签和按钮；左栏给专家模式的视频标一个“专家”。
- **切到专家**：点“专家”／“切到专家模式”→ `POST /api/contents/:cnt/mode` `{mode: "expert"}` → runner 改 `content.mode`；`edit/props.json` 已有、还没有工程时，runner 接着在后台跑 `vc-studio new <CNT> --from props`（失败只记日志，数字员工下一轮会自己建）。返回 `{id, mode, studio: "ready"|"preparing"|"none"}`。还没到剪辑（没有 props）也能切：之后这条视频的对话按专家模式走，到剪辑时数字员工直接建专家工程，不再用 `vc-render` 出片。
- **切回快速**：`{mode: "fast"}`，只有这条视频还没有专家工程时可以切；已经有工程的回 409 `{error: "这条视频已经在视频工作台里精修过，不能退回快速模式"}`。
- 动作 `to_expert`（“切到专家模式”）去掉，切换不经过数字员工。数字员工发现快速模式做不到客户要的效果时，告诉客户在视频面板里点“切到专家模式”。
- `user` 事件的 `mode` 记成 `fast`／`expert`（老会话里的 `boss`／`process` 照旧能读，网页当快速／专家显示）。

## 输入标记

runner 转给 agent 的每条输入前面加标记，agent 按标记调整说话方式：

```
[网页输入][快速模式]
[网页输入][专家模式]
```

模式按这条输入所在对话绑定的视频算（见“视频的模式：快速和专家”）：视频是专家模式就写 `[专家模式]`，其余（快速模式的视频、不属于哪条视频的对话）写 `[快速模式]`。网页不再发全局模式。以前存下的 `[boss模式]`／`[流程模式]` 照旧能解析，分别当快速、专家。

后面跟附件行（`附件：data/media/_inbox/uploads/...`，每个一行），再空一行接用户原文。**没有 `[网页输入]` 标记的输入是终端里对工作区开的会话，按快速模式**（来源值沿用以前的 `feishu`）。

## 包装参数（`props.json`，工作区 Skill 写，`vc-render` 读）

路径都相对 `--assets` 目录（一般就是 `data/media/CNT-XXXX/edit/`）。

```jsonc
{
  "aRoll": "cut/a-roll.mp4",            // 必填：粗剪片，竖屏或横屏都要能处理
  "captions": "cut/captions.json",      // 必填：Remotion Caption[]（talking_cut.py captions 的输出）
  "title": "开头大标题，≤16 字",          // 必填
  "subtitle": "副标题",                   // 可选
  "highlights": [                        // 可选：要强调的词（字幕里高亮，可选大字弹出）
    { "text": "关键词", "startMs": 1200, "endMs": 2600, "pop": true }
  ],
  "inserts": [                           // 可选：插入客户材料（图片或视频片段）
    { "src": "assets/product.jpg", "startMs": 5000, "endMs": 8000, "mode": "full", "caption": "可选说明" }
  ],                                     // mode：full 全屏切换 | pip 画中画
  "outro": { "text": "关注我，下期讲……", "durationMs": 2000 },  // 可选：片尾卡，接在口播后面
  "brand": { "name": "账号名", "color": "#FF7A1A" },            // 可选
  "cover": { "title": "封面大字", "atMs": 1500 }                // 可选：封面文字和取哪一帧当底图
}
```

校验很严（实现见 `packages/remotion-kit/src/schema.ts`）：不认识的字段直接报错；路径必须相对 `--assets` 且不能用 `..` 跳出；字数上限（英文字母算半个）：`title` 16、`subtitle` 24、`highlights[].text` 12、`inserts[].caption` 20、`outro.text` 30、`brand.name` 20；`inserts[].mode` 缺省 `full`；`outro.durationMs` 缺省 2000，范围 500–10000；`cover.atMs` 缺省 1000。封面输出 1080×1920，文字放在抖音裁成 3:4 的范围内。

**版式、标注、配乐**（2026-10-30 加，都是可选；时间都按粗剪片时间线）：

```jsonc
{
  "highlights": [{ "text": "要害词", "startMs": 0, "endMs": 900, "tone": "alert", "kicker": "钩子上方的小字" }],
                                         // tone：key（缺省，captions.highlightColor）| alert（captions.alertColor）
  "layouts": [                           // 版式段，段外是真人全屏；段不能重叠，每段至少 1000ms
    { "startMs": 4000, "endMs": 50000, "mode": "avatar" },   // 真人缩成小头像，主画面换成风格背景放资料
    { "startMs": 50000, "endMs": 64000, "mode": "split" }    // 真人进下半屏的框，上半屏放关系图和大字
  ],
  "inserts": [{ "src": "assets/截图.png", "startMs": 5000, "endMs": 9000, "mode": "pip",
                "source": "来源：某官网 2026-10-21",          // 出处小字，≤30 字，用标签字体（可设等宽）
                "annotations": [                              // 图上的标注，x/y/w/h 是占图宽高的比例（区域左上角和大小）
                  { "type": "box", "x": 0.1, "y": 0.2, "w": 0.5, "h": 0.1, "atMs": 5600 },
                  { "type": "stamp", "x": 0.55, "y": 0.6, "w": 0.4, "h": 0.2, "text": "拍板", "atMs": 7000 }
                ] }],                    // type：box 框选 | circle 圈出 | dashed 虚线缺项框（text 缺省“?”）| check 打钩 | cross 打叉 | lock 锁 | stamp 印章（要 text）
  "cards": [{ "startMs": 9000, "endMs": 14000, "label": "01 交付", "title": "交付清单",
              "items": ["需求说明", { "text": "权限开通", "mark": "lock" }, { "text": "验收标准", "mark": "missing", "atMs": 12000 }],
              "stamp": { "text": "草稿 待审核", "atMs": 13000 } }],   // mark：check | cross | lock | missing（虚线框加问号）
  "progress": { "startMs": 9000, "items": [{ "text": "交付", "atMs": 9000 }, { "text": "权限", "atMs": 20000 }, { "text": "验收", "atMs": 32000 }] },
                                         // 进度标签“01 交付／02 权限／03 验收”逐个点亮；endMs 不写停到口播结束
  "diagrams": [{ "startMs": 50000, "endMs": 60000, "title": "谁管谁",
                 "nodes": [{ "id": "boss", "label": "老板", "kind": "person" }, { "id": "ai1", "label": "写稿员工", "kind": "ai" }],
                 "links": [{ "from": "boss", "to": "ai1", "label": "派活" }] }],
                                         // 关系图：kind person | ai | doc | plain；节点 x/y（0–1）不写就自动分层排
  "headlines": [{ "startMs": 60000, "lines": ["白字一行", "红字一行"] }],   // 顶部大字，1–2 行；endMs 不写停到口播结束
  "music": { "src": "assets/配乐.mp3", "volume": 0.12 },                    // 配乐，客户提供；volume 不写按风格 audio.musicVolume
  "sounds": [{ "atMs": 300, "sound": "whoosh" }, { "atMs": 900, "src": "assets/叮.wav" }]
                                         // 单个音效：内置 pop | whoosh | swish | ding | click | stamp，或客户的音频文件
}
```

字数上限：`highlights[].kicker` 12、`inserts[].source` 30、标注 `text` 8、`cards[].label` 10、`cards[].stamp.text` 8、`progress.items[].text` 6（2–5 项）、`diagrams[].title` 14、节点 `label` 8（2–8 个）、连线 `label` 8（最多 12 条）、`headlines[].lines` 每行 12。标注最多 8 个、`atMs` 要落在那条插入素材的时间里；音频文件是 mp3、m4a、aac、wav、ogg、flac。这些元素的样子（背景、头像位置、标注颜色、印章、进度标签、关系图、顶部大字、配乐音量和自动音效、调色）都在风格里（见下文“动画风格和模板”）。

命令（`packages/remotion-kit/bin/vc-render`，runner 启动时加进 PATH）：

```
vc-render --props <props.json> --assets <目录> --out <成片.mp4> [--cover <封面.jpg>]
```

成功时 stdout 最后一行输出 JSON：`{"out", "durationMs", "frames", "cover"?}`；失败退出码非 0，stderr 说明原因。输出 1080×1920、30fps、H.264 + AAC。环境变量 `VC_BROWSER_EXECUTABLE` 给出 Chrome／Chromium 路径时用它（容器里用 Debian 的 chromium，Linux arm64 没有 Chrome for Testing）；没给时自己准备 Chrome Headless Shell（从 npmmirror 下）。

## runner API（用户电脑上，缺省端口 18787）

启动：`node apps/runner/src/main.ts <工作区>`（见“本机运行”）。环境变量：`RUNNER_TOKEN`（可选，缺省用工作区里的 `.video-core/web-token`）、`VC_WORKSPACE`（命令行没给工作区时用）、`PORT`（缺省 18787）、`HOST`（缺省 `127.0.0.1`）、`VC_PERMISSION_MODE`、`VC_COMPACT_TOKENS`（可选，见“会话压缩”）、`VC_CLAUDE_PROXY`（可选，只给 SDK 起的 claude 连 Anthropic 用，数字员工跑的命令不带）。

`/api/*` 都要令牌：`Authorization: Bearer <令牌>` 或浏览器 cookie（见“本机运行”）。会话 id 是不透明字符串。

| 方法和路径 | 说明 |
| --- | --- |
| `GET /health` | `{ok, version}` |
| `GET /api/sessions` | `[{id, title, source: "web"\|"feishu", createdAt, updatedAt, running, stoppable, content, videos}]`（`content`、`videos` 见“网页工作台的组织”）。终端里对工作区起的 Claude Code 会话也列出来（从 `~/.claude/projects/` 下该工作区的会话文件发现，`source` 记 `feishu`，沿用旧名），两边互通。`stoppable`：正在跑的这一轮是 runner 自己起的、网页能停（飞书 bridge 起的那一轮 `running` 为真但停不了，网页上不给停止按钮） |
| `POST /api/sessions` | 新建网页会话，返回 `{id}` |
| `GET /api/sessions/:id/events?after=<seq>` | 历史事件（纯数组）；终端会话从 Claude Code 会话文件转成同样的事件 |
| `GET /api/sessions/:id/stream` | SSE，实时事件，每条 `id: <seq>` 加 `data: <事件 JSON>`，支持 `?after=` 和 `Last-Event-ID` 补发 |
| `POST /api/sessions/:id/messages` | `{text, attachments: [materialId], decision?: {id, optionId}}`（`mode` 不再看，模式按对话绑定的视频算） → 202 `{ok, userSeq}`。带 `decision` 时先记录决策再转给 agent（见“决策卡和记录的衔接”）。正在跑返回 409 |
| `POST /api/sessions/:id/stop` | 停止当前一轮 |
| `PUT /api/uploads?name=<文件名>&scope=<CNT-XXXX 或 _inbox>` | 请求体是文件原始字节（流式写盘，单个上限 8 GB），返回素材记录 |
| `GET /api/materials` | `[{id, name, scope, kind, path, size, status, steps, thumbnail?}]` |
| `GET /api/files/<相对路径>` | 读工作区文件，只放行 `data/media/`、`operations/`、`reports/`；支持 Range（视频拖动） |
| `GET /api/contents` | `[{id, title, stage, status, next, ip, account, platform, createdAt, updatedAt}]`，`ip`、`account` 是编号（可为 null），`mode` 是 `fast`／`expert`，读客户库 |
| `GET /api/decisions?content=<CNT>&status=<状态>` | `[{id, kind, title, status, content, createdAt, decidedAt, page}]`：`kind` 为 选题／脚本／成片／其他，`content` 是视频编号（可为 null），`page` 是决策页相对路径 |
| `GET /api/ips`、`GET /api/accounts` | IP：`[{id, name, doc}]`；账号：`[{id, ip, platform, handle, url}]`（`ip` 是编号） |
| `GET /api/usage` | `{totalCostUsd, renderSeconds, renderWallSeconds, renders, turns}`：`renderSeconds` 是成片时长合计，`renderWallSeconds` 是渲染实际耗时合计 |

事件（每个会话存成 `/workspace/.video-core/sessions/<id>.jsonl`，网页会话由 runner 写；所有事件都有 `seq`、`ts`、`kind`）：

| kind | 字段 | 说明 |
| --- | --- | --- |
| `user` | `text, mode, source, attachments: [{id, name, path}]` | 用户原文（不含标记）；从终端会话还原的附件 `id` 可能为 null |
| `assistant` | `text` | agent 的话（已去掉 decision 代码块） |
| `tool` | `toolUseId, name, summary` | 主 agent 的操作摘要 |
| `tool_result` | `toolUseId, isError, summary` | |
| `agent` | `id, parentId?, status: running\|done\|error, name, summary?` | 子代理开始和结束；`parentId` 是嵌套时上一层子代理 |
| `agent_activity` | `agentId, text` | 子代理的话和操作 |
| `decision` | `id, decisionId?, title, question, options: [{id, label, detail}], allowText` | agent 回复里 ```` ```decision ```` 代码块（JSON）解析成的卡；`decisionId` 来自代码块的 `decision_id`（`vc decide open` 生成） |
| `status` | `text` | 一句话进度，给快速模式显示 |
| `system` | `text` | 系统提示，如检查未通过 |
| `error` | `text` | |
| `turn_end` | `ok, costUsd, durationMs, lastAssistantSeq, denials` | 一轮结束（进程或查询结束才算）；快速模式只显示 `lastAssistantSeq` 那条 agent 回复 |
| `compare` | `content, frame, before, after` | 专家模式点选画面改完后的改前改后对比图（工作区相对路径），见“视频工作台” |

decision 代码块格式沿用现有工作台（`web.py` 的 `split_decisions`）：`{"title", "question", "options": [{"id", "label", "detail"}], "allow_text"}`，最多 8 个选项。卡上的按钮和输入框发出的文字就是用户原话。

Agent SDK 用法：`cwd` 是工作区，`settingSources` 包含 `project`（加载工作区 `.claude/settings.json` 和项目 Skill；工作区不再配 Stop hook），续接用 `resume`。权限模式由 `VC_PERMISSION_MODE` 决定，缺省 `acceptEdits` 加工作区放行清单。登录方式：没设 `VC_MODEL_*` 时用本机 Claude Code 的登录（或 shell 里的 `ANTHROPIC_API_KEY`、`CLAUDE_CODE_OAUTH_TOKEN`）。

### 会话压缩（2026-11-02 定）

一条视频常在同一个对话里从选题做到交付，上下文越拉越长（实测到 44 万 token），每次调用都要整段重读。不开新会话，压缩上下文接着用；完整信息由数字员工按需取。

- **什么时候压**：一轮正常结束后，下面任一条成立，runner 就在后台对这个会话发 `/compact <压缩说明>`（`resume` 同一个会话）：
  - 这一轮里会话绑的视频换了阶段（轮初和轮末比，同一条视频）；
  - 这一轮最后一次调用的上下文（`input_tokens + cache_read + cache_creation`）达到 `VC_COMPACT_TOKENS`（缺省 150000，设 0 不按大小压）。

  停止的、出错的轮次不压。压缩不出事件，网页上看不到；压缩没完时客户发的消息照常收下（202），等压缩完再开跑。压缩失败只记日志，下一轮照常续接。
- **兜底**：工作区 `.claude/settings.json` 设 `autoCompactWindow: 200000`，一轮里涨得太快时由 Claude Code 自己压（网页和终端都生效）；轮中自动压缩时进度显示“正在整理前面的对话”。
- **压缩时留什么**：runner 的压缩说明和工作区 `AGENTS.md`“压缩时保留”一节写同样的要求（自动压缩照 `AGENTS.md`）：客户说过、还没写进记录的偏好、禁忌、要求照原话留；在做哪条视频、做到哪、在等客户什么；试过没成的做法和原因。文件内容、逐词稿、搜索结果、规则原文都不留，只留路径、决策编号、知识库条目编号。
- **压完补状态**：工作区 `.claude/settings.json` 的 `SessionStart` hook（matcher `compact`）跑 `vc context --hook`，把这个会话绑的视频的最新状态（阶段、状态、下一步、待决定的决策、成果文件、成片版本）补进上下文。状态以它为准，不以摘要为准。
- **按需取完整信息**：记录用 `vc content show`、`vc decide list` 和成果文件；以前对话的原话用 `vc history`（读 `.video-core/sessions/<id>.jsonl`）；规则在压缩后由 Claude Code 重新载入，Skill 用到时再读。
- **用量**：压缩那次调用的花费记进 `usage` 表，`kind = 'compact'`，计入花费统计，不算对话轮数（不计费、不限额）。

## 动画风格和模板


- **风格编号**：内置 `clean`（简洁口播）、`knowledge`（知识卡片）、`variety`（综艺花字）、`business`（商务稳重）；客户自己的模板从 `STY-0001` 起，由客户库分配。
- **风格文件**：`operations/styles/STY-XXXX.json`（`{"name", "base": "<内置编号>", "overrides": {…}}`，`overrides` 能改哪些由 `packages/remotion-kit` 的风格 schema 定，见它的 README），旁边 `STY-XXXX.md` 是模板说明：来源视频、包装要点（哪些还原了、哪些做不到）、内容结构（开头钩子、段落和时长、结尾引导）。写稿时按 IP 默认风格的模板说明里的内容结构写。
- **包装参数新增**（`props.json`）：`style`（内置编号或 `STY-XXXX`，缺省 `clean`；`vc-render` 从 `$VC_WORKSPACE/operations/styles/` 读自定义风格）；`cards`（字卡：`[{startMs, endMs, title?, items: [最多 4 条], number?}]`，`number` 是大号关键数字（如“14 倍”），不是序号；字数上限 `title` 14、`items` 最多 4 条每条 16、`number` 8，`items` 必填（没有写 `[]`），一张卡至少有标题、数字、要点之一；知识卡片风格最常用，其他风格也要能显示）。自定义风格编号格式 `STY-\d{4,}`。`brand.color` 会替换风格里的 `accent` 色：客户自己的模板要保留原配色时不写 `brand.color`。
- **`vc-render` 新增**：`--print-style <编号>`（输出 `{id, kind, name, base?, file?, style}`，`style` 是合并后的完整风格，`vc style show` 调它，拆模板时照着填 overrides）；`--print-style-schema`（风格的 JSON Schema，含每个字段的说明和取值范围）；`--check-style <json>`（通过输出 `{ok, name, base}`；失败退出码 1，stderr 每行一个字段、原因和现值）；`--preview --style <编号> --out <jpg> [--frame <图片或视频> --at-ms <毫秒>] [--layout avatar|split]`（出一张风格预览静帧：标题、一页字幕、一个强调、一张字卡；给了 `--frame` 就用它当底图，否则用包里自带的示意底图；`--layout` 出头像版式或上下分屏版式的样子：背景、头像或下半屏框、带标注和印章的字卡、进度标签、关系图、顶部大字）。
- **风格里的版式、标注和声音**（2026-10-30 加）：`stage`（版式段的背景：纯色、渐变、网格、点阵；头像的位置、大小、形状、边框；下半屏框；人脸在画面里的位置；切换时长）、`marks`（标注和印章的颜色、线宽、画出来的时长）、`progress`（进度标签）、`diagram`（关系图）、`headline`（顶部大字）、`audio`（配乐音量、音效音量、各事件自动配的内置音效）、`grade`（口播画面调色：亮度、对比度、饱和度、暗角、色调）；`fonts.label` 可选等宽字体 `mono`（编号、日期、出处、网址）；`captions.alertColor` 第二种高亮色、`captions.reveal` 逐词出字；`pop.placement` 可把强调大字压在字幕下方（钩子的叠排）；`cards.bullet` 加 `index`（“01”式编号）；`inserts.pip.frame` 加 `corners`（四角括角）。内置四种的自动音效都关着，调色都是原样，不改变已有成片。
- **客户库新增**：`style` 表（编号、名字、base、文件、说明文件、来源、时间）；`ip.style`、`content.style`（内置编号或 `STY-XXXX`，可为空）。实际用哪个：内容上的 → IP 的 → `clean`。
- **`vc` 新增**：

  ```
  vc style list                                       # 内置四种 + 本工作区的模板，标出各 IP 的默认
  vc style show <编号>
  vc style add --name <名字> --file <json> [--doc <md>] [--source <来源>]   # 先 vc-render --check-style，再存成 operations/styles/<STY>.json/.md
  vc style preview <编号> [--frame <图片或视频> --at-ms <毫秒>] [--layout avatar|split]
                                                      # 生成 data/media/_styles/<编号>.jpg（给了 --layout 是 <编号>-<版式>.jpg），网页能直接显示
  vc style resolve <CNT>                              # {"style","from":"content|ip|default","file"?}
  vc ip set <IP> --style <编号>
  vc content set <CNT> --style <编号>
  ```

- **runner API 新增**：`GET /api/styles` → `[{id, name, kind: "builtin"|"custom", base?, preview?, doc?}]`。
- **选风格**：IP 还没有默认风格时，快速模式在给录制指引的那一轮请他挑（`vc decide open --kind 其他 --title "选动画风格"`，每种风格一个选项，选项 id 就是风格编号，快照放各风格的预览图），回复里贴预览图；他挑了就 `vc ip set <IP> --style <编号>`。
- **风格类决策不挂视频**：“选动画风格”“新模板当默认”都不带 `--content`，决策页在 `operations/decisions/`；客户挑了以后由数字员工 `vc ip set <IP> --style <编号>`，runner 记录决策时不改风格。
- **拆解成模板**：对标视频（上传或链接导入）→ `teardown.py` 出抽帧、联系表、转写（放 `data/media/_styles/<日期>-<名字>/`，风格 JSON 和模板说明的草稿也先写在这里，`vc style add` 再复制进 `operations/styles/`） → 写风格 JSON 和模板说明 → `vc style add` → `vc style preview`（有客户自己的画面就用它当底图）→ 给客户看预览和说明，问要不要设为默认。

## Remotion 底座：快速模式和专家模式（2026-11-03 定）

模式规则见本文“视频的模式：快速和专家”。两种模式都在用户电脑上渲染，原方案里浏览器渲染器的写法限制、服务器和浏览器两边一致的测试、esbuild-wasm 都不做；专家工作台就是 runner 起的 Remotion Studio，嵌在网页里。

### 底座 `packages/remotion-kit`

- 全局唯一一份 Remotion（4.0.539 锁死），就是仓库里这个目录。**每条视频不装依赖**：数字员工不跑 `npm install`、`npx remotion`，快速模式用 `vc-render`，专家模式用 `vc-studio`。
- 目录：`src/`（主题即风格 schema、口播包装和其他片型、图层）、`fonts/`（字体库，见下）、`elements/`（专家工程用的可交互元件：`Interactive.withSchema` 写，每个字段有 default 和中文 description，样式一律从主题取）、`studio/`（专家工程的脚手架、展开、检查规则、Studio 桥接）、`bin/vc-render`（快速模式）、`bin/vc-studio`（专家模式）。
- 依赖：`remotion` 和官方 `@remotion/*` 包尽量装全（转场、光效、形状、路径、布局、媒体、字幕、GIF、Lottie、Three、Rive、Skia、动画表情、音效、字体……），`@remotion/cli`、`@remotion/studio` 放进 `dependencies`（起 Studio 用）。体积过大或装不上的包不带，README 写明哪几个、为什么。

### 字体库

- 编号：`sans` 思源黑体、`serif` 思源宋体、`wenkai` 霞鹜文楷、`smiley` 得意黑、`kuaile` 站酷快乐体、`huangyou` 站酷庆科黄油体、`xiaowei` 站酷小薇、`mashan` 马善政毛笔楷书，都是 OFL；另有 `mono`（等宽，系统字体，只能用在 `fonts.label`）。
- `fonts/fonts.json` 登记每款：`{id, name, family, file, license, source, sha256, bytes, use}`；字体文件由 `npm run fonts`（`scripts/fetch-fonts.ts`）按 sha256 下载到 `fonts/files/`（不进 Git，授权文本在 `fonts/licenses/`）。下载先走国内镜像，GitHub 上的走本机 clash。
- 渲染时只从字体文件加载（@font-face，等字体加载完再出帧），不用系统字体、不联网（`vc-render` 渲染时起本地服务给字体，bundle 里不重复带；Studio 和专家工程由打包工具把字体打进去）；站酷三款和马善政只有约 7000 个常用字，生僻字退回系统字体；文件缺失时（只会出现在没跑 `npm run fonts` 的开发机上）退回系统字体，`vc-render` 在 stderr 提示。
- 风格 schema 的 `fonts.title`、`fonts.body` 取值从 `sans|serif` 扩成字体库编号，`fonts.label` 是字体库编号或 `mono`；老的风格文件不用改。
- `vc-render --list-fonts` → `[{id, name, use, license, available}]`（只列字体库 8 款，不含 `mono`）；`vc-render --font-sheet --out <jpg>` 出一张图，列出每款字体的名字和一句样例，stdout `{out, missing}`。
- 给元件和片型用的接口（`src/fonts.ts`）：`fontFamilyOf(id)` 返回 CSS `font-family`（含退回的系统字体）；`useKitFonts(ids)` 在组件里调用，字体没加载完就 `delayRender`。任何把底座源码打进去的 Remotion 工程（`vc-render` 的包、专家工程、Studio）都能用。

### 快速模式：`vc-render` 补能力

- `props.json` 新增 `template`：`talking-head`（缺省，口播包装）、`quote-cards`（原文摘录卡：截图或文字，圈、划线、高亮重点，标出处）、`data-cards`（数据卡片：大数字、对比、涨跌）。新片型的字段以 `vc-render --print-props-schema [--template <片型>]` 输出的 JSON Schema（带中文说明）为准，工作区 Skill 照它写，本文不重复。新片型没有口播画面，可以带配音或配乐和字幕。
- 口播包装里也能放原文摘录卡：独立字段 `quotes[]`（文字或截图，荧光笔、划线、圈、框、删除线标重点，带出处和印章），一条口播视频里直接用；截图标注 `annotations` 新增 `highlight`、`underline`、`strike`。风格新增 `quote`、`data` 两节（摘录卡和数据卡的样子），四种内置风格都配好了，`vc theme set` 也能改。
- `vc-render --still --props <json> --assets <目录> --at-ms <毫秒> --out <jpg|png>`：出这份参数在某一时刻的一帧（自查、给客户看、挑封面），stdout `{out, atMs, frame}`。
- 快速模式下数字员工只写参数、调命令，**不写 Remotion 代码，不建工程**；工具做不到就告诉客户这需要专家模式。验收：CNT-0005 那样“艺术字标题 + 原文摘录配图”的口播视频，只靠 `vc theme set` 和 `vc-render` 做出来。

### 统一改主题：`vc theme`

```
vc theme fonts                          # 字体库，同时出预览图 data/media/_styles/fonts.jpg
vc theme show <CNT|IP>                  # {target, mode, style, from, file?, base, overrides}
vc theme set <CNT|IP> <字段>=<值> ...   # 字段是风格 schema 的路径：fonts.title=wenkai colors.accent=#FF7A1A captions.fontSize=72
vc theme reset <CNT|IP> [<字段> ...]    # 去掉这些字段的覆盖；不给字段就全去掉
vc theme save <CNT|IP> --name <名字>    # 把现在的主题存成新的客户模板（STY），别的视频和 IP 可以直接用
```

- 值按 schema 解析（数字、布尔、颜色、枚举，也可以写 JSON）；合并后先 `vc-render --check-style` 校验，不通过就不写，输出每个字段的原因。
- **快速模式的视频和 IP**：主题就是风格。目标已经有自己的专属主题（`style.source` 为 `theme:<目标编号>`、只有它在用的 STY）就直接改；没有就新建一个 STY（名字“<目标名>的主题”，`base` 和已有 overrides 取自当前实际用的风格），再让 `content.style`／`ip.style` 指向它；`edit/props.json` 里的 `style` 还写着原来的编号（没写算 `clean`）时一起改成新编号，输出里带 `updatedProps`（`vc-render` 按 props 的 `style` 出片，不改看不出变化）。改 IP 的主题，影响它所有没单独设风格的视频（这些视频的 props 也一起改）。专属主题只给这一个目标用，选风格的列表里不显示；要给别的视频用，先 `vc theme save` 存成正式的模板。
- **专家模式的视频**（`content.mode = expert`）：改 `data/media/<CNT>/studio/theme.json`（格式和 STY 文件一样：`{name, base, overrides}`），工程里所有元件跟着变。
- runner API：`GET /api/themes/:target` → 同 `vc theme show`：`{target, mode, style, from: "content"|"ip"|"default"|"studio", file?, name, base, overrides, resolved, resolvedError?}`，`resolved` 是合并后的完整风格（网页显示没改过的项用），专家模式 `style` 为 null；`PATCH /api/themes/:target` `{set?: {字段: 值}, reset?: [字段] | true}`（`true` 去掉全部覆盖）→ 先 reset 再 set，返回新的 show 结果（改了 props 时带 `updatedProps`），失败 400 `{error, fields: [{field, reason}]}`；同一目标的几次 PATCH 排队做。`GET /api/fonts` → `[{id, name, use, license, available, preview?}]`，`preview` 是字体预览图的工作区相对路径（现在每项都是同一张 `data/media/_styles/fonts.jpg`，还没出好时不带）。

### 专家模式：`vc-studio` 工程

- 客户库 `content.mode`：`fast`（缺省）或 `expert`；`vc content set <CNT> --mode fast|expert`（有专家工程时不能改回 fast）；`vc content show` 和 `GET /api/contents` 多一个 `mode`。客户在视频面板里切（见“视频的模式：快速和专家”），切过去以后这条视频由专家工程出片：有 `edit/props.json` 时 runner 当场展开，还没到剪辑的，数字员工到剪辑时 `vc-studio new <CNT> --from props`（先照快速模式的做法写好 props）再在工程里改。飞书里不再出专家模式视频的新版本。
- 工程在 `data/media/<CNT>/studio/`：

  ```
  project.json       {kit, remotion, from: "props"|"blank"|"adopt", composition, createdAt, legacy?}；legacy 是 adopt 来的老文件，check 对它们里写死的样式只提示不拦
  theme.json         {name, base, overrides}，同 STY 文件；换字体、配色只改这里（或 vc theme set）
  src/index.ts       生成的入口（注册 Root、接 Studio 桥接），不改
  src/Root.tsx       只注册合成
  src/scenes/*.tsx   只摆元件：每个实例一处调用，文字、时间、位置写具体值，不写样式和动画逻辑
  src/elements/*.tsx 本片自己的元件（底座没有的才写），Interactive.withSchema，样式从 useTheme() 取
  assets/            本片素材（也可以用相对路径指 ../edit/ 里的，粗剪片在 ../edit/cut/）
  node_modules       指向底座 node_modules 的链接，vc-studio 每次自动建，不是安装
  tsconfig.json、package.json  vc-studio 生成的（Remotion 找工程根目录和编译要用），package.json 是空的、不写依赖
  .versions/NNN/     每轮改动后的快照（src/ 和 theme.json）
  .compare/          改前改后对比图
  ```

- 命令（在工作区根目录跑，或设 `VC_WORKSPACE`；结果是 stdout 的最后一行 JSON，提示写 stderr，失败退出码非 0）：

  ```
  vc-studio new <CNT> [--from props] [--style <编号>] [--force]   # 建工程；--from props 把 edit/props.json 展开成场景和元件调用，主题取这条视频现在的风格（品牌色并进 colors.accent），画面和快速模式的成片一致；现在只展开口播包装（含 quotes），quote-cards、data-cards 片型的 props 还不能展开，会明确报错
  vc-studio adopt <CNT>                              # 老工程 data/media/<CNT>/remotion/ 搬到 studio/ 并改成用底座：删掉它自己的 node_modules，theme.ts 搬进 theme.json，报出写死的字体、颜色
  vc-studio check <CNT> [--no-bundle]                # 规矩检查加打包一遍；通过 {ok:true}，不通过退出码 1、stdout {ok:false, problems, hints}，stderr 每行“文件:行 问题”
  vc-studio open <CNT> [--port <端口>]               # 起 Studio，常驻；第一行 stdout {url, port}（这时页面和第一次打包都好了，冷启动约 3.5 秒）；不给端口从 3100 起找空闲的；只听 127.0.0.1；SIGTERM、SIGINT 或 stdin 管道关掉就退出；由 runner 拉起和停
  vc-studio still <CNT> --frame <帧> --out <png> [--composition <id>]   # 出一帧
  vc-studio render <CNT> --out <mp4> [--cover <jpg>] # 出成片，stdout {out, durationMs, frames}；Chrome 和缓存和 vc-render 共用
  vc-studio snapshot <CNT>                           # 有改动就存一版到 .versions/，{version, changed}
  vc-studio versions <CNT>                           # [{version, at, files}]
  vc-studio restore <CNT> <版本>                     # 回到某一版（先把现在的存一版）
  vc-studio elements [--json]                        # 底座元件清单：名字、用途、每个属性的类型、默认值和说明（数字员工不翻底座源码，靠它查）
  ```

- 规矩（`check` 检查）：场景和元件里不出现字体名、颜色值、字号字面量（单个实例要覆盖，只写在调用处的 `style` 里，算“覆盖了主题”）；字体只用字体库编号；素材路径相对工程且文件存在；不联网取资源；不 import 底座里没有的包；场景里的值写具体值，不抽常量、不写算式。
- 成片照旧登记成 `成片-vNNN.mp4`、进成片确认，和快速模式一样。

### 视频工作台（网页，专家模式的视频才有）

- 快速模式的视频在视频面板里有“切到专家模式”按钮（直接调 `POST /api/contents/:cnt/mode`，见“视频的模式：快速和专家”）。专家模式的视频有“视频工作台”：大块区域嵌入 runner 起的 Studio（逐帧看、时间线、属性面板都是 Studio 自带的），对话照常在旁边。两种模式的视频面板都有“主题”一栏（字体下拉、强调色），走 `PATCH /api/themes/:target`。
- runner API：

  | 方法和路径 | 说明 |
  | --- | --- |
  | `POST /api/studio/:cnt/open` | 起（或复用）这条视频的 Studio，返回 `{url, port}`；同时最多开 2 个，多了先关最早的 |
  | `POST /api/studio/:cnt/close` | 停掉 |
  | `GET /api/studio/:cnt` | `{running, starting?, url?, selection?: {seq, frame, composition, element, label, source, image?}}`；`starting` 为真是正在起；网页开着工作台时每秒查一次，只认 `seq` 变化 |
  | `POST /api/studio/:cnt/seek` | `{frame, composition?}`，让 Studio 跳到这一帧；工作台没开 409 |
  | `GET /api/studio/:cnt/versions` | `[{version, at, files}]` |

  Studio 页面里的桥接（底座 `studio/bridge.ts`，生成的入口最前面 import）用 runner 起 Studio 时给的一次性令牌，不用 runner 的 Bearer：`POST /api/studio-bridge/selection`（`{project, selection | null}`，取消选中时为 null）、`GET /api/studio-bridge/commands[?wait=<毫秒>]`（取命令 `[{id, type: "seek", frame, composition?}]`，可以长轮询）、`POST /api/studio-bridge/result`，请求头 `X-VC-Bridge: <令牌>`；跨域预检只放行正开着的 Studio 自己的地址。令牌、桥接地址、工程目录通过环境变量 `REMOTION_VC_BRIDGE_URL`、`REMOTION_VC_BRIDGE_TOKEN`、`REMOTION_VC_PROJECT` 传给 `vc-studio open`。
- **嵌入的 Studio 改成本产品的样子**（只在 `vc-studio open` 起的 Studio 里，`still`/`render` 不受影响；底座 `studio/ui/`，打包时按 Remotion 4.0.539 的原文替换，`test/studio-ui.test.ts` 守着，升级 Remotion 时先改它）：清掉顶栏项目名和下拉、菜单栏、设置、Render、Jobs、Actions、各种文档／AI／编码工具入口，以及会 `npm install`、下载模型、关掉点选的几个操作；配色照 `DESIGN.md`（Signal 橙标选中和播放头）；界面文字改成中文。出片和加东西都走数字员工。
- **点选画面变成引用**：网页把 Studio 里选中的元件加成一个引用标签，类型 `frame`：`{type: "frame", id: "CNT-0008", frame: 361, label: "<CardTitle> 字卡标题", source: "src/scenes/Hook.tsx:42", composition: "Main", path?: "<同帧截图>"}`；runner 写成一行 `引用：画面 CNT-0008 第 361 帧 · <CardTitle> 字卡标题 · src/scenes/Hook.tsx:42`（有截图再加 ` · 截图 <路径>`）。取代原来的 `[画面选中]`。
- **改完回到这一帧、给对比图**：带 `frame` 引用的一轮，发给数字员工之前 runner 先出一张改前的帧（`vc-studio still`），这一轮结束后出改后的，发一条 `compare` 事件 `{content, frame, before, after}`（工作区相对路径，在 `studio/.compare/`），并让 Studio 跳回这一帧。专家模式的视频每轮结束后 runner 跑一次 `vc-studio snapshot`。

## 链接导入对标视频（`vc fetch`）

支持抖音、小红书（2026-10-28 定）和 B 站、YouTube（2026-10-29 加）；视频号和其他平台一律请客户上传文件。调研结论和法律边界见 `docs/fetch-research.md`。

**结构**（参考 yt-dlp 的“一个平台一个解析器”）：`apps/runner/src/fetch/` 下每个平台一个 provider，实现同一个接口（认链接、解析出标准元数据和可下载的流、声明自己的联网测试用例）；共用的部分各一处：链接解析、HTTP 请求和边界判断、无头浏览器会话、下载（单文件和音视频分轨合并）、ffprobe 和字幕后处理、限额去重和日志、yt-dlp 后端。新加平台只加一个 provider 文件和它的夹具，不改别处。

| 平台 | 怎么取 | 说明 |
| --- | --- | --- |
| 抖音 | 无头浏览器匿名打开作品页，读页面自己请求的作品数据 | 已有 |
| 小红书 | 固定手机 UA 请求一次分享长链接，读页面内嵌数据 | 已有；页面解析因改版失效时，用 yt-dlp 跑同一条长链接作备用 |
| B 站 | 先普通请求视频页，读页面内嵌的 `__playinfo__`、`__INITIAL_STATE__`；没有内嵌时用无头浏览器打开页面，读页面自己请求的播放地址 | 视频和音频是分开的流，下载后用 ffmpeg 合并；我们自己不算 WBI 签名（yt-dlp 会算，我们不照做） |
| YouTube | yt-dlp 后端：匿名、不带 cookie、不配 PO Token、`--ignore-config`，用容器里的 Node 跑 yt-dlp 的播放器脚本求解 | 要求“登录确认不是机器人”时停下请客户上传；服务器所在网络能不能访问 YouTube 由部署决定，访问不了就是网络错误 |

**元数据**：`meta.json` 的字段名和 yt-dlp 的 info dict 对齐（`id`、`title`、`description`、`uploader`、`uploader_id`、`timestamp`、`upload_date`、`duration`、`width`、`height`、`view_count`、`like_count`、`comment_count`、`repost_count`、`tags`、`thumbnail`、`webpage_url`、`extractor`），另加我们自己的 `status`、`platform`、`source_url`、`fetched_at`、`method`、`error_code`、`customer_message`、`files`。原来的 `author`、`published_at`、`duration_s`、`stats` 保留一版作兼容，之后删。

**借鉴 yt-dlp 的几项**：先读元数据再决定下不下载（超过 `VC_FETCH_MAX_DURATION`（缺省 1200 秒）或 `VC_FETCH_MAX_BYTES`（缺省 1 GB）的不下载，返回 2、`error_code: too_large`）；去重（同一工作区同平台同作品 ID 已经成功下过、文件还在，就直接复用，不联网、不占名额）；平台自带字幕（抖音作品数据里有、B 站公开 CC 字幕、YouTube 字幕和自动字幕）有就存成 `captions.srt`，拆解时优先用它，没有再转写；每个 provider 带联网测试用例，`npm run canary` 每天跑一遍。

**工程要求**：provider 接口、标准元数据、错误码都有类型；配置全走环境变量并写进 README；联网的地方都可注入，单元测试不连外网；新增平台按 README 的“加一个平台”清单做。

```
vc fetch <链接或整段分享文案> --out <目录>
```

- 从文案里取第一个链接，按域名认平台：抖音 `v.douyin.com`、`douyin.com/video/<id>`、`douyin.com/jingxuan?modal_id=<id>`、`iesdouyin.com/share/video/<id>`；小红书 `xhslink.com`、`xhslink.cn`、`xiaohongshu.com/explore/<id>`、`xiaohongshu.com/discovery/item/<id>`、`rednote.com`；B 站 `b23.tv`、`bilibili.com/video/<BV 或 av>`（带 `?p=` 分 P）；YouTube `youtu.be/<id>`、`youtube.com/watch?v=<id>`、`youtube.com/shorts/<id>`（播放列表、频道、直播不支持）。短链只解析一跳（不自动跟随），从跳转地址取作品 ID 或带 `xsec_token` 的长链接。
- 抖音：无头浏览器（`playwright-core`，用 `VC_BROWSER_EXECUTABLE` 指向的 Chromium）以匿名访客打开 `https://www.douyin.com/video/<id>`，读页面自己请求的 `/aweme/v1/web/aweme/detail/` 返回，选分辨率最高的 h264 流，带 `Referer: https://www.douyin.com/` 下载。
- 小红书：固定一个 iPhone 浏览器 UA，请求一次带 `xsec_token` 的长链接，解析页面里的 `window.__INITIAL_STATE__` 取笔记数据和 h264 视频地址后下载。
- **边界**：不登录、不用 cookie、不伪造签名、不伪装指纹、不换 UA 或 IP 重试、不解验证码、不去水印、不批量。遇到登录页、验证码、“安全限制”、404 立刻停，网络错误最多重试 1 次。
- 输出到 `--out`：`video.mp4`、`cover.jpg`（有就下）、`captions.srt`（平台有字幕时）、`meta.json`（字段见上面“元数据”，和 yt-dlp 的 info dict 对齐；另有 `collect_count`、`files`、`reused`）。`error_code`：`login_required`、`captcha`、`expired_or_private`、`not_video`、`unsupported`、`parse_changed`、`network`、`rate_limited`；`customer_message` 是失败时直接发给客户的一句话（怎么保存或录屏后上传）。
- 退出码：0 成功；2 需要客户上传；3 链接无效或不支持的平台（视频号也是 3，`customer_message` 说明请上传）；4 网络错误（`status` 也记 `needs_upload`，`error_code: network`）。失败时也写 `meta.json`，stdout 最后一行都是它的内容，原因另写 stderr。只有走到联网那一步的调用才占每天的名额。
- 限额：每个工作区每天最多 20 次（`VC_FETCH_DAILY_LIMIT` 可改），超了返回 2、`error_code: rate_limited`。每次调用记一行进客户库 `fetch` 表（时间、链接、平台、结果、错误码、输出目录），作为日志。
- 数字员工一般不直接调 `vc fetch`，而是 `vc knowledge add`（见“知识库”），由知识库流水线调同一套导入代码。导入失败（返回 2 或 3）时不准自己换工具或换方法重试，把 `customer_message` 发给客户请他上传。对标原视频只当分析材料：知识库处理完就删原视频和单张抽帧（留文字、封面、联系表），成片里不用任何原素材。

## 网页工作台的组织（知识到视频的生产工作台，2026-10-29 定）

原则：**和数字员工的对话是主体**（参考 ChatGPT 加 Projects、Codex 和 Claude 的侧边成果面板）。页面中间永远是对话；资料、视频进度、风格、决策是对话旁边的“参考面板”，按需打开，不取代对话。要数字员工做事就在对话里说，面板上的按钮只是把一句话预填进对话框。

```
┌ 左栏 ───────────┬ 中间：对话（主体） ─────────────────────┬ 右侧面板（按需打开） ┐
│ ＋ 新视频        │  标题 等你拍板 ▬▬▬▬▬▬ 阶段条             │ 这条视频 / 知识库      │
│ 视频             │                                        │                      │
│  售后口播 等你拍板│  数字员工：稿子写好了……                   │ 下一步、风格、         │
│  劳动合同 正在做  │  [口播稿卡 · 确认脚本]                    │ 各阶段成果、决策页……   │
│ › 已交付 1 条    │                                        │                      │
│ › 其他对话 2 个  │                                        │                      │
│ ─────────        │ ┌────────────────────────────────────┐ │                      │
│ 知识库           │ │ 说说想拍什么……                        │ │                      │
│ 账号             │ │ [资料] [引用]                  [发送] │ │                      │
│ 李总 ▾           │ └────────────────────────────────────┘ │                      │
└─────────────────┴────────────────────────────────────────┴──────────────────────┘
```

- **主线是“资料 → 视频”**（2026-10-30 定）：界面上常驻的只有这条线上的东西——视频和知识库；风格与模板、决策记录、视频看板、账号收进左栏底部的账号菜单和 ⌘K，功能都在，只是不常驻。
- **中间：对话**。新视频的空白页是一个大输入框（“说说想拍什么”，占位“把资料拖进来、贴个链接，或者说说想拍什么”），下面三个快捷开头：上传资料、贴对标链接、继续最近的视频。数字员工交付的东西（选题、稿子、录制指引、预览图、成片）照旧直接显示在对话里，点一下也能在右侧面板里打开。
- **左栏：视频列表**（视频就是“项目”），每条视频一行：标题 + 一个状态词（正在做、等你拍板、新回复或阶段），点了进它最近的对话；同一条视频的几个对话在对话头里切换。已交付的和不归属视频的对话（工作台闲聊、终端会话）各收成一行“已交付 N 条”“其他对话 N 个”。左栏底部：知识库、“更多”菜单（风格与模板、决策记录、视频看板、IP 与用量）。
- **右侧面板**：标签只有“这条视频”（下一步、风格、按阶段分页的成果、这条视频的决策页）和“知识库”；从账号菜单或 ⌘K 打开风格与模板、决策记录、视频看板、账号时，它们也在这个面板里打开、临时多一个标签，不离开当前对话。面板可以收起。
- **两种模式按视频算**：快速模式的视频（和不属于哪条视频的对话）右侧面板缺省收起，对话只显示结果；专家模式的视频缺省打开“这条视频”面板，对话显示过程和协作员工，有视频工作台。
- 路由：`/`（新对话）、`/c/<会话>`（某个对话，右侧面板状态放在查询参数 `?panel=video|knowledge|styles|decisions|account|board`）、`/videos/<CNT>` 打开这条视频最近的对话并展开“这条视频”面板。

**一键加入对话**（2026-10-29 定）：右侧面板里的每样东西都能一键加进当前对话的输入框，变成一个引用标签（还没发出，客户可以再写几句或删掉）：知识库条目、视频（整条）、成果文件（选题、脚本、录制指引、成片说明……）、某一版成片或封面、决策页、风格或模板、IP 定位；在面板里的长文（脚本、字幕、转写、正文、决策页）选中一段文字，能“引用这段”。发消息时引用随请求体的 `refs` 一起发：

```jsonc
"refs": [
  { "type": "knowledge", "id": "<条目编号>", "label": "标题" },
  { "type": "content", "id": "CNT-0001", "label": "标题" },
  { "type": "file", "path": "operations/contents/CNT-0001/script.md", "label": "口播稿" },
  { "type": "media", "path": "data/media/CNT-0001/final/成片-v001.mp4", "label": "成片 v001", "atMs": 12000 },
  { "type": "decision", "id": "DEC-0003", "label": "确认脚本" },
  { "type": "style", "id": "knowledge", "label": "知识卡片" },
  { "type": "ip", "id": "IP-0001", "label": "王总" },
  { "type": "quote", "path": "<来源文件>", "label": "<来源名>", "text": "<选中的原文>" },
  { "type": "frame", "id": "CNT-0008", "frame": 361, "label": "<CardTitle> 字卡标题", "source": "src/scenes/Hook.tsx:42", "composition": "Main", "path": "<同帧截图，可选>" }
]
```

runner 把引用写进输入标记之后（附件行之后），每个一行：`引用：<类型> <编号或路径> · <名字>`（媒体带 `@00:12`）；`quote` 写成 `引用片段（<来源名> · <路径>）：` 后面跟原文（多行时逐行加 `> `）。`user` 事件带 `refs`，网页显示成标签。数字员工把这些当成客户“指着”的东西，先读再回答。

**动作标签，不预填提示词**（2026-10-29 定，替换原来“按钮往对话框里预填一句话”的做法）：面板和卡片上的动作按钮（新建 IP、开新视频、找选题、拆成模板、写稿参考、换风格、设为默认风格、生成预览图、归到视频、继续下一步、这里要改……）点了以后，在输入框里加一个**动作标签**（显示动作名，如“新建 IP”），不往输入框里写任何提示词；客户在标签后面接着写自己的话（如 IP 的定位），也可以只发标签。动作相关的对象（哪条资料、哪条视频、哪一版成片的第几秒、选中的哪句话）照旧作为引用标签一起带上。一条消息最多一个动作标签，再点别的动作就替换掉。发消息时请求体带 `intent`：

```jsonc
"intent": { "type": "new_ip" }
// type：new_ip、improve_ip、new_video、find_topics、make_template、use_as_reference、change_style、set_default_style、
//       preview_style、assign_to_video、continue、revise（这里要改／把这句改成）、publish（发到抖音）
// 显示名以 GET /api/intents（[{type, label}]，不含动作说明）为准
```

**内置提示词不对外**：每个动作对应的提示词是我们的产品资产，只放在 runner 里（`apps/runner/src/intents.ts`：`type → {label, prompt}`），不放进网页前端代码（打包后的 JS 客户能看到），不出现在输入框、对话气泡、事件、接口返回里。前端只发 `intent.type`（`label` 由 runner 按自己的表定，前端传的忽略）；网页显示的动作名是界面文字，可以放前端。

runner 在输入标记之后（`[当前视频]` 之后、`[决策已记录]` 之前）写一行 `动作：<label>`，紧接着一行或多行 `动作说明：<内置提示词>`；`parsePrompt` 只还原出 `user.intent = {type, label}`，动作说明不进任何事件。数字员工照动作说明做，标签后面客户写的话和引用就是这个动作的输入；只有标签没有话时，缺什么问什么（一次只问一件事）。

新增和改动的接口：

- `POST /api/sessions` 可带 `{content}`；会话项多 `content`（主绑定，可为 null）和 `videos`（这个对话涉及的所有视频：主绑定加上数字员工真的动过的，客户库里有的）。`GET /api/sessions?content=<CNT>` 列 `videos` 含这条视频的会话，`GET /api/contents/<CNT>` 的 `sessions` 同样。一个对话动过几条视频（比如闲聊里建了一条新视频、顺手改了另一条），这几条视频下都能看到它；左栏“其他对话”只放 `videos` 为空的。
- 发消息可带 `contentId`：runner 把会话绑到这条视频（第一次带时记下），并在输入标记后加一行 `[当前视频 CNT-XXXX]`，数字员工据此知道在说哪条视频。
- 没带 `contentId` 开始的会话（新视频页的闲聊、终端会话），每轮结束时看数字员工**真的动过**哪条视频：`vc content add` 建出来的、`vc content set <CNT>` 改过的、`vc decide open --content <CNT>` 发起过决策的、改过 `operations/contents/<CNT>/` 或 `data/media/<CNT>/` 下文件的。正好一条就把会话绑上；不止一条时，这个对话里 `vc content add` 建出来的正好一条就绑它（对话转成了这条视频），否则不绑；只是在话里、读文件时提到编号不算。启动时用同一条规则复核以前自动补绑的会话（第一句话就带着视频的不动），对不上的改绑或解绑，`videos` 也重算一遍。接管过的飞书会话在补进 bridge 新跑的轮次时重算 `videos`；没接管的飞书会话 `videos` 为空。
- 会话标题：第一句话的第一行，去掉文件路径和链接；什么都不剩时用动作名，再不行写“上传了 N 个文件”，都没有就等下一句。启动时带着路径或链接的旧标题按第一句话重起一遍；网页显示标题时也去掉路径和链接。
- `GET /api/contents/<CNT>`：一条视频的全部成果 `{...content, style: {id, name, from}, files: [{name, path, kind, updatedAt}], uploads: [素材记录], roughCut?: 路径, finals: [{version, video?, cover?}], decisions: [决策列表项], sessions: [会话列表项]}`；`files[].kind` 按文件名认：`topics`、`brief`、`script`、`recording-guide`、`storyboard`、`production-plan`、`final`，其余 `other`。（`kind` 里的 `storyboard`、`production-plan` 只剩旧工作区里的文件，模板不再产出）
- 知识库先不做自动提炼：找选题时数字员工现读资料；资料的“归属视频”就是素材的 `scope`。

## 知识库（2026-10-29 定）

知识库是所有素材的入口：客户上传的文件、平台视频链接、网页文章都进这里，导入一次，找选题、写稿、拆模板都从这里取。

| 来源 | 怎么进来 | 进来之后有什么 |
| --- | --- | --- |
| 上传的文件（文档、图片、旧视频、录音） | 网页上传、复制进 `uploads/` | 原文件、参数、缩略图、转写或抽出来的文字 |
| 平台视频链接（抖音、小红书、B 站、YouTube） | 知识库面板贴链接，或数字员工 `vc knowledge add` | `meta.json`（标题、作者、发布时间、互动数、时长……）、封面、字幕或转写全文、抽帧联系表 |
| 网页文章（公众号、新闻、博客等公开页面） | 同上 | 标题、作者或来源、发布时间、正文（Markdown）、首图 |

- **后台流水线，不经过数字员工**：贴链接后由 runner 在后台跑（排队、一次一个），每一步的状态在知识库里看得到，不花 API 费用。平台视频：`vc fetch` 的同一套 provider 导入 → 有平台字幕就用，没有就转写 → 抽帧和联系表。网页文章：普通请求公开页面，提取正文转成 Markdown（公众号 `mp.weixin.qq.com/s/…` 取正文区域；其他网页用通用的正文提取）。边界同 `vc fetch`：不登录、不用 cookie、遇到登录或验证码就停，状态记为“需要客户上传”。
- **对标视频只留文字和图**（2026-10-29 定）：处理完删掉原视频 `video.mp4` 和单张抽帧，保留 `meta.json`、封面、联系表、字幕或转写、`evidence.md`。真要再看画面（比如拆模板时要看动效），用 `vc knowledge add <链接> --refetch` 重新导入一次，用完照样删。客户自己上传的文件不删。
- **去重**：同一个链接（按平台和作品 ID，网页按规范化后的地址）已经在知识库里就直接返回那一条，不重复导入、不占名额。
- **限额**：平台视频沿用 `vc fetch` 的每天 20 次；网页文章每天 50 次（`VC_READ_DAILY_LIMIT`）。
- **编号和数据**：知识库的条目就是客户库 `material` 表里的记录（原来的素材），新增字段：`origin`（`upload`／`link`／`article`）、`platform`、`sourceUrl`、`title`、`uploader`、`publishedAt`、`duration`、`stats`、`cover`、`texts`（字幕、转写、正文等文本文件的路径）、`sheets`（联系表）、`videoDeleted`、`usedBy`（用在了哪些视频 `CNT` 和模板 `STY`）。链接导入的文件放 `data/media/_knowledge/<条目编号>/`。

`vc` 新增（数字员工用）：

```
vc knowledge add "<链接或分享文案>" [--scope <CNT>] [--refetch] [--wait]   # 加进导入队列；--wait 等处理完再返回（最多几分钟），否则立刻返回编号
vc knowledge list [--origin upload|link|article] [--scope <CNT>] [--q <关键词>]
vc knowledge show <编号>                       # 元数据、处理状态、各文本文件路径和联系表
vc knowledge text <编号>                       # 打出字幕／转写／正文全文（给数字员工直接读）
vc knowledge link <编号> --to <CNT 或 STY>      # 记下这条资料用在了哪里
```

runner API 新增：`POST /api/knowledge {url, scope?}` → 整条记录（新建 201、去重返回已有的那条 200）；条目另有 `status`（含 `needs_upload`）、`errorCode`、`customerMessage`、`chars`（文本字数）；“需要上传”的链接条目，客户上传时带 `PUT /api/uploads?…&replaces=<编号>`，文件挂到原条目上照常处理，不另建条目；`GET /api/knowledge?origin=&scope=&q=` 列表；`GET /api/knowledge/<编号>` 详情，带全文文本。`/api/materials` 保留，返回同样的记录。

数字员工的用法：客户在对话里贴平台视频或网页链接时，先 `vc knowledge add`（拆模板、找选题、写稿参考都从知识库里取），不直接 `vc fetch`；找选题时先 `vc knowledge list` 和 `vc knowledge text` 读已有资料；用到哪条就 `vc knowledge link`。

## MVP 不做

登录、账号、订阅和付费、服务端、会话数据上报、桌面 App 打包、飞书等其他入口、代发布到平台（2026-11-23 定：开源、本机、最小化）；趋势研究、HyperFrames。

性能和资源优化先不管（2026-10-27 定）：全机重活排队、容器限资源、浏览器分担预览和预处理、转写减负、降低每个会话的固定花费、磁盘配额，都留到 MVP 之后。
