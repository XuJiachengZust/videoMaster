# runner

跑在用户电脑上的服务：用 Claude Agent SDK 在工作区里跑会话，对外提供 HTTP API（会话、事件、知识库、文件、档案、用量），托管网页，在后台跑知识库的导入流水线；另带 `bin/vc` 命令，给工作区里的 agent 读写客户库。接口约定以 [docs/mvp.md](../../docs/mvp.md) 为准，这里只写怎么跑和实现上的补充。

## 启动

```bash
cd apps/runner && npm install
node src/main.ts <工作区目录>      # 或在仓库根目录 npm start -- <工作区目录>
```

启动时：工作区目录不存在或是空的就从 `template/` 新建，已经是工作区就按模板升级（改过的文件跳过并列出来）；监听 `127.0.0.1:18787`，托管 `apps/web/dist`，打印 `http://127.0.0.1:18787/?token=<令牌>` 并用系统浏览器打开（`VC_NO_OPEN=1` 不打开）。打开这个链接时 runner 写一个 HttpOnly cookie（`vc_token_<端口>`），之后网页的 `/api/*` 请求带着它；脚本和测试用 `Authorization: Bearer <令牌>`。`Ctrl-C` 停。

要求 Node ≥ 23.6（原生类型剥离运行 TS；类型剥离和 `node:sqlite` 会打 ExperimentalWarning，不影响）。没有构建步骤，没有原生依赖（数据库用 Node 自带的 `node:sqlite`）。

所有环境变量（runner、`vc` 命令、`vc fetch` 和知识库流水线都只从环境变量读配置）：

| 环境变量 | 谁用 | 说明 |
| --- | --- | --- |
| `VC_WORKSPACE` | runner、vc、vc-render | 工作区根目录。runner 命令行没给目录时用它；`vc` 没设时从当前目录往上找含 `.video-core/` 的目录 |
| `RUNNER_TOKEN` | runner | 可选。访问令牌；没设就用工作区里的 `.video-core/web-token`（第一次启动生成，权限 600），重启后链接照旧能用 |
| `PORT` / `HOST` | runner | 缺省 `18787` / `127.0.0.1`（只在本机；Host 头检查只认 `127.0.0.1:<端口>`、`localhost:<端口>`，见“API 摘要”） |
| `VC_NO_OPEN` | runner | 设成 `1` 不自动打开浏览器 |
| `VC_PERMISSION_MODE` | runner | Agent SDK 权限模式，缺省 `acceptEdits` |
| `VC_COMPACT_TOKENS` | runner | 可选。一轮最后一次调用的上下文到了这么多 token，就在后台压缩这个会话；视频换了阶段也压。设 0 只按换阶段压。没设时按模型：官方接口（或没有模型设置）150000，别的接口 100000。见 `docs/mvp.md`“会话压缩” |
| `CLAUDE_CONFIG_DIR` | runner | Claude Code 配置目录，缺省 `~/.claude`；终端里起的会话从它的 `projects/` 下发现。设了才写进 claude 进程的环境、启动时把工作区写进 `$CLAUDE_CONFIG_DIR/.claude.json` 的信任列表；没设时都不做（本机 Claude Code 的登录照旧，不去改 `~/.claude.json`） |
| `VC_MODEL_BASE_URL`、`VC_MODEL_API_KEY`、`VC_MODEL_NAME` | runner | 可选。模型设置：接口地址（空是官方 Claude）、密钥、模型名；换成 claude 的环境变量见“Agent SDK 用法”。都没设时用本机 Claude Code 的登录 |
| `VC_MODEL_VISION`、`VC_MODEL_WEB_SEARCH` | runner | 可选（`0`／`1`）。模型能不能看图、能不能用接口自带的联网搜索；缺省官方接口都是 `1`，别的接口都是 `0` |
| `VC_MODEL_MAX_OUTPUT_TOKENS` | runner | 可选。模型的输出上限，非官方接口时设成 `CLAUDE_CODE_MAX_OUTPUT_TOKENS` |
| `VC_WEB_DIST` | runner | 可选。前端构建产物目录，缺省仓库的 `apps/web/dist`（有 `index.html` 才托管），见“API 摘要” |
| `VC_TEMPLATE_DIR` | runner、vc | 可选。工作区模板目录，缺省仓库的 `template/` |
| `VC_CLAUDE_EXECUTABLE` | runner | 可选。指定 Claude Code 可执行文件；不设用 SDK 自带的（npm 按平台装的 `@anthropic-ai/claude-agent-sdk-<平台>`） |
| `VC_CLAUDE_PROXY` | runner | 可选。只给 SDK 起的 claude 连模型用：作为它的 `HTTPS_PROXY`／`HTTP_PROXY`，同时设 `CLAUDE_ENV_FILE=src/no-proxy.sh`，数字员工每条 Bash 命令先去掉代理变量。没设就没有代理：claude 的环境按白名单拼，shell 里的 `HTTPS_PROXY` 这类变量带不进去 |
| `TEARDOWN_WHISPER_MODEL` | runner | 原样传给 `vc teardown`（转写模型路径，推荐 `ggml-large-v3-turbo-q5_0.bin`）；不设时找工作区的 `data/media/whisper-models/ggml-*.bin` |
| `VC_FETCH_DAILY_LIMIT` | vc fetch、知识库 | 平台视频每个工作区每天最多几次（只算走到联网的；`vc fetch` 和知识库导入、`--refetch` 一起算），缺省 `20` |
| `VC_READ_DAILY_LIMIT` | 知识库 | 网页文章每个工作区每天最多几次（同上，和平台视频分开算），缺省 `50` |
| `VC_KNOWLEDGE_KEEP_HOURS` | runner | `--refetch` 重新导入的视频保留几小时，缺省 `6`，最多 `6`（填大了也按 6） |
| `VC_FETCH_MAX_DURATION` | vc fetch | 最长多少秒，缺省 `1200`；超过 `too_large`、不下载 |
| `VC_FETCH_MAX_BYTES` | vc fetch | 最大多少字节，缺省 `1073741824`（1 GB）；先按元数据估，下载中途也查 |
| `VC_FETCH_PROXY` | vc fetch、知识库、canary | 可选。显式指定出口代理（`http://…`）：Node 请求经 undici 的 `ProxyAgent`、浏览器 `proxy.server`、yt-dlp `--proxy`，四个平台都走它。缺省不用代理：环境里的 `HTTP_PROXY` 这类变量一律不读，浏览器加 `--no-proxy-server`，yt-dlp 传 `--proxy ""` |
| `VC_YTDLP` | vc fetch、canary | yt-dlp 的路径（绝对路径或 PATH 上的名字），缺省 PATH 上的 `yt-dlp`；找不到时 YouTube 返回 3、小红书不做备用 |
| `VC_BROWSER_EXECUTABLE` | vc fetch、canary、vc-render | 无头浏览器；没设按 macOS 的 Google Chrome → 缓存里的 Chrome Headless Shell 找 |
| `VC_RENDER_CACHE_READONLY`、`VC_RENDER_CACHE`、`XDG_CACHE_HOME` | vc fetch | 找缓存的 Chrome Headless Shell（`chrome-headless-shell/<版本>/<平台>/chrome-headless-shell-<平台>/chrome-headless-shell[.exe]`）：只读缓存 → `VC_RENDER_CACHE` → 仓库里包装模板的 `.cache/`（目录在才看）→ `$XDG_CACHE_HOME`（缺省 `~/.cache`）`/vc-render` |
| `PATH` | vc、vc fetch | 找 `vc-render`、`ffmpeg`、`ffprobe`、`yt-dlp`、`node`（yt-dlp 用它跑播放器脚本）。runner 启动时把仓库的 `apps/runner/bin`、`packages/remotion-kit/bin` 加到前面 |

**子进程的环境变量按白名单拼**（`src/childenv.ts`）：claude 进程和 runner 起的工具（素材处理、知识库导入、`vc-render` 预览）都不继承 runner 的整个环境，只带 `PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`LANG`、`LC_*`（三样都没有时补 `LANG=en_US.UTF-8`）、`TMPDIR`、`TZ`、`TEARDOWN_WHISPER_MODEL`、`npm_config_registry`、`PIP_INDEX_URL`、`XDG_CACHE_HOME` 和 `VC_*`（名字里带 `TOKEN`、`SECRET`、`PASSWORD`、`API_KEY`、`CREDENTIAL`、`DATABASE_URL` 的不带，`VC_CLAUDE_PROXY` 不带），工具另加 `VC_WORKSPACE`。runner 令牌、shell 里的代理变量和别的密钥都带不进去。

claude 进程在此之上加：模型设置换成的环境变量（见下一节；密钥只在这里）；没有模型设置时原样带 `ANTHROPIC_*`、`CLAUDE_CODE_OAUTH_TOKEN`（都没有时用本机 Claude Code 的登录）；只给它的代理；`CLAUDE_CONFIG_DIR`（见上表）；`OPS_NO_OPEN=1`、`VC_WORKSPACE`、`CLAUDE_AGENT_SDK_CLIENT_APP`。数字员工在 Bash 里跑的命令继承 claude 的环境（代理由 `no-proxy.sh` 去掉）。

## Agent SDK 用法

`@anthropic-ai/claude-agent-sdk` 0.3.311（自带 Claude Code 2.1.311）。每轮一次 `query()`：

- `cwd` 工作区；`settingSources: ['project', 'local']`（加载工作区 `.claude/settings.json` 的权限、hook 和项目 Skill；不加载 `user`，客户或开发机自己的 `~/.claude` 设置不进来）；`systemPrompt: {type: 'preset', preset: 'claude_code'}`（不写的话 SDK 用空系统提示；模型有能力限制时加 `append`，见下）；`forwardSubagentText: true`（子代理的话也转过来）；`env` 见上面“子进程的环境变量按白名单拼”。
- 新会话第一轮用 `sessionId` 指定 Claude 会话 id，网页会话 id 就等于 Claude 会话 id；之后用 `resume`。
- `settings`：工作区 `.claude/settings.json` 的 `permissions` 再显式传一遍（目录没被信任时项目权限可能不生效），加 `skipWebFetchPreflight: true`（WebFetch 前不去 claude.ai 查域名，换了第三方模型、连不上 Anthropic 时这一步会让 WebFetch 失败）。
- 停止：先 `interrupt()`，5 秒内没停下就 `close()` 并 abort。

模型设置（`src/model.ts`；来自 `VC_MODEL_*`，改了要重启 runner）：

| 情况 | claude 的环境变量和 SDK 选项 |
| --- | --- |
| 没有模型设置 | 都不加（用 shell 里的 `ANTHROPIC_*` 或本机 Claude Code 的登录） |
| 接口地址为空或是 `https://api.anthropic.com` | `ANTHROPIC_API_KEY=<密钥>`（密钥空就不设），不设 `ANTHROPIC_BASE_URL` |
| 其他地址 | `ANTHROPIC_BASE_URL=<去掉结尾的 / 和 /v1>`、`ANTHROPIC_AUTH_TOKEN=<密钥>`（不设 `ANTHROPIC_API_KEY`）、`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`、`API_TIMEOUT_MS=600000`，有输出上限时 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`；压缩阈值缺省 100000 |
| 模型名不空 | `ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_OPUS_MODEL`、`ANTHROPIC_DEFAULT_SONNET_MODEL`、`ANTHROPIC_DEFAULT_HAIKU_MODEL`、`CLAUDE_CODE_SUBAGENT_MODEL` 和 `options.model` 都是它 |
| 有模型设置时都设 | `DISABLE_AUTOUPDATER=1`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_TELEMETRY=1` |
| 有代理（`proxy`，或 `VC_CLAUDE_PROXY`） | 同 `VC_CLAUDE_PROXY`：只给 claude |
| `caps.webSearch=false` | `disallowedTools: ['WebSearch']` |
| `caps.vision=false` | `hooks.PreToolUse`（matcher `Read`）拦住读 `.jpg .jpeg .png .webp .gif`（不分大小写，子代理的 Read 也拦），回“当前模型看不了图片，改用 ffprobe 和文字核对” |
| 有一项能力是 false | `systemPrompt.append` 加一段 `[模型能力]`（`capabilityNote`，工作区 `AGENTS.md`“模型能力”一节要和它一致）；两样都能时不加 |

## 存储

客户库是工作区里的 `.video-core/vc.db`（SQLite，`node:sqlite`），只由本机的 runner 和 `vc` 命令打开。代码在 `src/db/`：

- 每个连接都设 `journal_mode=WAL`、`busy_timeout=5000`、`foreign_keys=ON`、`synchronous=NORMAL`。新库第一次切 WAL、WAL 恢复时 SQLite 会不等 busy_timeout 直接报 busy，`retryBusy` 再兜一层（只重试 busy／locked，最多 5 秒）。
- 写事务一律 `BEGIN IMMEDIATE`（`db.tx`），里面只做数据库读写；读快照文件、起 ffprobe、建目录、写决策页都放在事务外。
- 表结构版本存在 `PRAGMA user_version`，迁移在 `src/db/schema.ts` 的 `MIGRATIONS`（加字段、加表就在末尾追加一版，发布过的不改）。runner 和 `vc` 打开时自动升级，多个进程同时打开也只升级一次；库比程序新就拒绝启动（runner 打印“启动失败”退出 1，`vc` 退出 1）。
- 编号（`IP-0001`、`ACC-0001`、`CNT-0001`、`DEC-0001`、`STY-0001`）由 `counter` 表在同一个 `BEGIN IMMEDIATE` 事务里分配，不复用。新库建表时先扫一遍 `operations/`（五层内）和 `data/media/` 下已经出现过的编号（目录名、文件名开头），计数从它们之后接着发，免得新的 `CNT-0001` 撞上老素材目录（升级到 v2 时 `STY` 同样从 `operations/styles/` 里已有的编号之后发）。
- 版本：v1 是基础表；v2 加动画风格（`style` 表，`ip.style`、`content.style` 两列，`STY` 计数）；v3 加 `vc fetch` 的调用日志（`fetch` 表）；v4 加 `session.content`（会话绑定的视频）；v5 加知识库（`material` 表加字段、原来的 `origin` 挪到 `via`，`knowledge_use` 表，`fetch.kind`）；v6 加 `material.chars`（字数）和 `material.customer_upload`（客户上传补上的视频）；v7 加 `session.videos` 和用量的 `compact`；v8 加 `upload_cursor`（以前的会话数据上报读到哪里，现在不用了）；v9 加 `content.mode`（`fast`／`expert`，缺省 `fast`）。旧库打开时自动加表加列，已有数据不动，新列为空（v5 因为要改 CHECK 约束，`material` 表按“建新表、搬数据、改名”重建，已有的上传记录 `origin = upload`，`via` 照搬原来的来源，`title`、`duration`、`texts`、`sheets` 从原来的名字、参数和产物补上）。

### 表

| 表 | 字段 | 说明 |
| --- | --- | --- |
| `ip` | `id, name, doc, style, created_at, updated_at` | `doc` 是定位说明路径，缺省 `operations/ips/<IP>.md`（文件由 agent 写）；`style` 是默认动画风格（v2） |
| `account` | `id, ip_id, platform, handle, url, created_at, updated_at` | `platform` 只能是 `douyin`、`xiaohongshu`、`shipinhao` |
| `content` | `id, title, ip_id, account_id, platform, stage, status, next, dir, style, mode, created_at, updated_at` | 阶段、状态有 CHECK 约束；`dir` 是 `operations/contents/<CNT>`；`style` 是这条视频指定的风格（v2），空就用 IP 的；`mode` 是出片方式（v9）：`fast` 快速模式（`vc-render`）、`expert` 专家模式（`data/media/<CNT>/studio/` 工程，`vc-studio`） |
| `style` | `id, name, base, file, doc, source, created_at, updated_at` | v2。客户自己的模板（`STY-0001` 起）；`base` 是内置风格编号；`file` 是 `operations/styles/<STY>.json`，`doc` 是 `operations/styles/<STY>.md`（登记时给了 `--doc` 才有）；内置四种不进表；`vc theme` 建的专属主题 `source` 是 `theme:<CNT 或 IP>`，`vc theme save` 存的是 `存自 <目标> 的主题` |
| `decision` | `id, kind, content_id, title, question, options, allow_text, snapshots, page, status, created_at, closed_at, source, actor, option_id, words, session_id, confirmed, reason` | `options`、`snapshots` 是 JSON；`closed_at` 是记录结果或作废的时间（接口里叫 `decidedAt`）；`confirmed` 表示选的是 `confirm`；`reason` 是作废原因 |
| `material` | `id, name, kind, scope, path, size, status, steps, meta, outputs, thumbnail, error, origin, via, platform, source_url, source_key, title, uploader, published_at, duration, stats, cover, texts, sheets, video_deleted, error_code, customer_message, job, keep_until, search_text, chars, customer_upload, created_at, updated_at` | 素材，也就是知识库条目（见下面“知识库”）。沿用原 `materials.json` 的字段（`steps`、`meta`、`outputs` 是 JSON，`path` 唯一）；v5 起 `origin` 是知识库的来源 `upload`／`link`／`article`，`via` 是怎么进来的 `web`（网页上传）／`scan`（扫描登记）／`legacy`（从旧文件迁来）／`link`（贴链接）；`status` 多一个 `needs_upload`；`stats`、`texts`、`sheets` 是 JSON；`source_key` 是去重键、`search_text` 是搜索用的文字、`job` 是排队时要做的事（`keep`／`refetch`），这三个只在内部用、不进接口 |
| `knowledge_use` | `material_id, target, linked_at` | v5。资料用在了哪里（`CNT-XXXX` 或 `STY-XXXX`），`vc knowledge link` 写，接口里是条目的 `usedBy` |
| `session` | `id, source, title, claude_session_id, aliases, cursor, active_turn, created_at, updated_at, content` | 原 `sessions/index.json` 的一条；`aliases` 是 JSON；`content` 是绑定的视频（v4，可空） |
| `usage` | `id, ts, kind, session_id, source, cost_usd, duration_ms, seconds, ref` | `kind` 是 `turn`（runner 每轮直接写）或 `render`（从 `usage.jsonl` 导入，`seconds` 是成片时长，`duration_ms` 是渲染用时）；`ref` 是导入行的来源（`usage.jsonl:<字节偏移>:<行哈希>`，唯一），runner 直接写的为空 |
| `fetch` | `id, kind, started_at, finished_at, url, platform, item_id, status, error_code, exit_code, out_dir, counted` | v3。每次导入一行（`vc fetch`、知识库的平台视频和网页文章；开始时写 `running`，结束时补结果）；`kind` 是 `video`／`article`（v5），两类名额分开算；`url` 是从输入里取到的链接（没有链接时记输入原文前 200 字）；`platform` 对文章是 `wechat`／`web`；`status` 是 `running`／`ok`／`needs_upload`；`counted` 表示占了当天的名额 |
| `counter` | `prefix, last` | 内部：各前缀发到的号 |
| `meta` | `key, value` | 内部：`usage_jsonl_offset`（`usage.jsonl` 导到的字节偏移） |

除此以外仍是文件：

- `.video-core/sessions/<id>.jsonl`：事件日志，每行一个事件（照旧）。
- `.video-core/usage.jsonl`：`vc-render` 往里追加 `render` 行。runner 启动时、每 5 秒、`/api/usage` 前导入新增的完整行；记住字节偏移，每行带 `ref` 去重，所以多个进程同时导、文件被换掉重写都不会重复记。
- 决策页、IP 定位说明、内容目录在 `operations/` 下（见下面“vc 命令”）。

### 旧文件迁移

runner 启动时一次性导入旧文件，导完改名留作备份，下次不再导：

| 旧文件 | 去处 | 之后 |
| --- | --- | --- |
| `.video-core/materials.json` | `material` 表（`origin = upload`、`via = legacy`，编号或路径已在库里的跳过）；排队和处理到一半的接着处理 | 改名 `materials.json.migrated` |
| `.video-core/sessions/index.json` | `session` 表 | 改名 `index.json.migrated` |
| `.video-core/usage.jsonl` 里旧 runner 写的 `turn` 行 | `usage` 表（和 `render` 行走同一套导入） | 不改名，`vc-render` 还在往里写 |

旧文件不是合法 JSON 时不导、不改名，启动日志里写明。老的主卡 front matter（`operations/<IP>/content/CNT-XXXX/index.md`）不迁，`/api/contents` 只读库。

## API 摘要

| 方法和路径 | 返回 |
| --- | --- |
| `GET /health` | `{ok, version}`，不要令牌 |
| 其余不以 `/api/` 开头的路径 | 设了 `VC_WEB_DIST` 才有：托管前端，不要令牌。只认 GET／HEAD（别的 405）；`/assets/*` 带 `Cache-Control: public, max-age=31536000, immutable`，其余 `no-cache`；文件不在时带扩展名（不是 `.html`）的 404，其余回 `index.html`（前端路由）；路径先规整再拼，出不了构建目录；目录里没有 `index.html` 时 503。没设 `VC_WEB_DIST` 时和 `/api/*` 一样要令牌，然后 404 |
| `GET /api/sessions?content=` | `[{id, title, source, createdAt, updatedAt, running, content}]`，按 `updatedAt` 倒序；`content` 是绑定的视频或 `null`（没被网页接管的终端会话都是 `null`）；带 `?content=CNT-XXXX` 只列绑了这条视频的 |
| `POST /api/sessions` | 请求体可以是空的或 `{content}` → 201 `{id}`；带 `content` 就绑上这条视频，视频不存在或不是字符串 400 |
| `GET /api/sessions/:id/events?after=<seq>` | 事件数组 |
| `GET /api/sessions/:id/stream` | SSE；每条 `id: <seq>` + `data: <事件 JSON>`，15 秒一个 `: ping`。带 `?after=<seq>` 或 `Last-Event-ID` 时先补发之后的历史 |
| `POST /api/sessions/:id/messages` | `{text, attachments, refs?, intent?: {type}, decision?: {id, optionId?}, contentId?}` → 202 `{ok, userSeq}`（老网页还会带 `mode`，照收、不看：模式按对话绑定的视频算，见“输入标记”）；文字、附件、引用、动作、`decision` 至少有一样；`contentId` 要是库里有的视频；`refs`、`intent` 见下面“引用和动作标签”；400 参数不对、404 没有会话、409 在跑。没有额度和 402 |
| `POST /api/sessions/:id/stop` | `{ok, stopping}`（`stopping: false` 表示本来就没在跑） |
| `PUT /api/uploads?name=&scope=` | 201 素材记录；请求体流式写到 `<文件>.part`，写完再改名；超 8 GB 413，scope 不对 400，中途断开 400 |
| `PUT /api/uploads?name=&replaces=<编号>[&scope=]` | 客户上传视频补上导入不了的链接条目（见“知识库”）→ 200 那条条目（回到排队）；没有这条 404；不是“需要客户上传”的平台视频条目、不是视频文件 400；收文件期间状态变了 409 |
| `GET /api/intents` | `[{type, label}]`：动作标签的类型和名字（前端以它显示），不带做法说明 |
| `GET /api/materials` | 全部知识库条目，同 `GET /api/knowledge`（不带过滤） |
| `POST /api/knowledge` | `{url, scope?}`：`url` 是链接或整段分享文案，`scope` 是 `CNT-XXXX`（缺省 `_inbox`）→ 新建 201、已有（去重）200，都返回条目记录（`id`、`status` 等）；文案里没有链接 400 `{error, errorCode: "unsupported", customerMessage}` |
| `GET /api/knowledge?origin=&scope=&q=` | 条目记录列表（按登记顺序）：`origin` 是 `upload`／`link`／`article`（别的值 400）；`q` 按空白拆成几个词，每个都要出现在名字、标题、作者或全文（字幕、转写、正文、上传的文本文件）里 |
| `GET /api/knowledge/<编号>` | 条目记录 + `video`（原视频现在的路径，没有为 `null`）+ `text`（全文，同 `vc knowledge text`）+ `sourceMeta`（`meta.json` 的内容）；没有 404 |
| `GET\|HEAD /api/files/<相对路径>` | 只放行 `data/media/`、`operations/`、`reports/`；`..`、`.`、绝对路径、解析后出了放行目录的符号链接都 403；支持 Range（206、416） |
| `GET /api/contents` | `[{id, title, stage, status, next, ip, account, platform, style, mode, studio, dir, createdAt, updatedAt}]`，`ip`、`account`、`style` 是编号或 `null`（`style` 是这条指定的，不是实际用的；实际用哪个见 `vc style resolve`）；`mode` 是 `fast`（快速模式，缺省）或 `expert`（专家模式）；`studio` 是专家工程的状态：`ready` 已有工程、`preparing` 切到专家模式后正在后台展开、`none` 没有工程也没在展开（见“切模式”） |
| `GET /api/contents/<CNT>` | 一条视频的全部成果，见下面“视频详情”（也带 `studio`）；没有这条视频 404 |
| `POST /api/contents/<CNT>/mode` | `{mode: "fast"\|"expert"}` → `{id, mode, studio: "ready"\|"preparing"\|"none"}`；客户在视频面板里切这条视频的模式，见下面“切模式”。有专家工程时切回 `fast` 409 `{error: "这条视频已经在视频工作台里精修过，不能退回快速模式"}`；`mode` 不对 400；没有这条视频 404 |
| `GET /api/decisions?content=&status=` | `[{id, kind, title, status, content, createdAt, decidedAt, page, question, options, allowText, snapshots, result, reason}]`；`content` 是视频编号或 `null`，`page` 相对工作区（用 `/api/files/<page>` 取）；`result` 是 `{source, actor, optionId, words, sessionId, confirmed}` 或 `null`；状态不认识 400 |
| `GET /api/ips` | `[{id, name, doc, style, createdAt, updatedAt}]` |
| `GET /api/styles` | `[{id, name, kind: "builtin"\|"custom", base?, preview?, doc?}]`：内置四种在前；`preview` 是 `data/media/_styles/<编号>.jpg`、`doc` 是模板说明，文件存在才给 |
| `GET /api/accounts?ip=` | `[{id, ip, platform, handle, url, createdAt, updatedAt}]` |
| `GET /api/themes/:target` | `target` 是 `CNT-XXXX` 或 `IP-XXXX`（没有 404）→ 同 `vc theme show`：`{target, mode, style, from, file?, name, base, overrides, resolved, resolvedError?}`，见下面“主题” |
| `PATCH /api/themes/:target` | `{set?: {"<字段>": 值}, reset?: ["<字段>"] \| true}`（先 reset 再 set，`true` 去掉全部覆盖）→ 改完的主题（同 GET；改了 props.json 的 style 时多一个 `updatedProps`）；没通过 400 `{error, fields: [{field, reason}]}`，什么都没写；两次 PATCH 挨着来时排队，第二次在第一次的结果上改 |
| `GET /api/fonts` | `[{id, name, use, license, available, preview?}]`：`vc-render --list-fonts`（缓存一分钟）；`preview` 是字体预览图 `data/media/_styles/fonts.jpg`，每项都是同一张，还没有就不带、在后台出一张 |
| `POST /api/studio/:cnt/open` | 起（或复用）这条视频的视频工作台（Remotion Studio）→ `{url, port}`；没有专家工程（`data/media/<CNT>/studio/project.json`）、没有 `vc-studio`、起不来 400；视频不存在 404 |
| `POST /api/studio/:cnt/close` | `{ok, closed}`（`closed: false` 是本来就没开） |
| `GET /api/studio/:cnt` | `{running, starting?, url?, port?, selection?: {seq, frame, composition, element, label, source, image?, name?, sequenceId?, from?, durationInFrames?, box?, at}}`；`starting: true` 是正在起；`image` 是同帧截图的工作区相对路径 |
| `POST /api/studio/:cnt/seek` | `{frame, composition?}` → `{ok}`（给了合成先切过去）；没开 409 |
| `GET /api/studio/:cnt/versions` | `vc-studio versions` 的结果 `[{version, at, files}]`；还没有工程 `[]` |
| `/api/studio-bridge/*` | 给 Studio 页面里的桥接用，见下面“视频工作台”；不用 Bearer，用 `X-VC-Bridge` |
| `GET /api/usage` | `{totalCostUsd, renderSeconds, renderWallSeconds, turns, renders, thirdParty}`（`thirdParty`：接的不是官方 Claude 接口，花费不准，网页改看 token 数）：`renderSeconds` 汇总成片时长（`seconds`），`renderWallSeconds` 汇总渲染用时（`durationMs / 1000`） |

**Host 头**：所有请求（`/health`、静态文件也算）的 `Host` 头只能是 `127.0.0.1:<端口>` 或 `localhost:<端口>`（不分大小写，`<端口>` 是实际监听的端口），否则 403，防 DNS rebinding。

**令牌**：`/api/*`（Studio 桥接除外）要 `Authorization: Bearer <令牌>` 或 cookie `vc_token_<端口>`（`src/auth.ts`）。页面地址带 `?token=<令牌>` 时：对就写 HttpOnly、SameSite=Strict 的 cookie 并 302 到去掉令牌的地址；不对回 401，不写 cookie。

错误都是 `{error: "中文说明"}`。时间都是 `+08:00`。

事件字段按 mvp.md，补充：

- `user.attachments` 是 `[{id, name, path}]`（从会话文件还原的 `id` 为 `null`）。
- `user.refs` 是发消息时带的引用（整理过的，见“引用和动作标签”），没有为 `[]`；`user.intent` 是 `{type, label}`，没点动作就没有这个键。从会话文件还原时两样都带回；动作说明（内置提示词）不进任何事件。
- `user.content`：这句话在说哪条视频（提示词里有 `[当前视频 CNT-XXXX]` 时才有这个键，从会话文件还原时也带回）。
- `compare`：`{content, frame, before, after}`，带画面引用的一轮改前改后的同一帧（`data/media/<CNT>/studio/.compare/` 下的工作区相对路径），排在这一轮的 `turn_end` 后面，见“视频工作台”。
- `decision` 事件：代码块里有 `decision_id`（`vc decide open` 生成）时带 `decisionId`，没有就不带这个键。
- `agent` 嵌套子代理多一个 `parentId`；`id` 是派它的那次 Agent 工具调用的 id，`agent_activity.agentId` 同。
- `turn_end.denials` 是被拒操作的摘要字符串（如 `$ rm -rf data/tmp`）；`costUsd` 是这一轮的花费（SDK 给的是会话累计值，减去会话文件里上次记下的累计值）；`durationMs` 取 result 的 `duration_ms` 之和。
- `status` 是从主 agent 的操作推的一句话进度（`正在思考`、`正在转写素材`、`正在渲染成片`、`正在搜索：…`、`正在读网页：…` 等），连续相同的不重复发。
- 停止的一轮以 `system: 已停止` 和 `ok: false` 的 `turn_end` 结束；上次没跑完 runner 就退出的，重启时补一条 `error: 上次运行意外中断` 和 `turn_end`。

## 会话绑定视频

- 会话的 `content`（`session` 表）在建会话时（`POST /api/sessions` 带 `{content}`）或第一次发消息带 `contentId` 时记下，之后不改绑；终端会话被网页接管后同样能绑。
- 提示词：这条消息带了 `contentId` 就用它，没带但会话绑过就用绑的，两样都没有就不加。顺序是 `[网页输入][快速模式|专家模式]` → `[当前视频 CNT-XXXX]` → `动作：<名字>` 和 `动作说明：…` 行 → `[决策已记录 DEC-XXXX]` → 附件行 → 引用行 → 空行 → 原文。`parsePrompt` 把这一行还原成 `content`，不算原文、不算附件；终端会话没有这一行。

## 输入标记（模式按视频算）

契约见 mvp.md“视频的模式：快速和专家”“输入标记”（`src/prompt.ts`、`Sessions.send`）。

- 网页输入的第一行是 `[网页输入][快速模式]` 或 `[网页输入][专家模式]`：按这条消息在说的视频（消息带的 `contentId`，没带用会话绑的）的 `content.mode` 算，`expert` 写专家，其余（快速模式的视频、没绑视频的对话）写快速。每条消息开跑时现查，视频切了模式下一句就跟着变。请求体的 `mode` 不看。
- `user` 事件的 `mode` 同样是 `fast`／`expert`；老会话日志里的 `boss`／`process` 不改写，网页当快速／专家显示。
- 终端来的（没有 `[网页输入]`）按快速。`parsePrompt` 还原时老标记 `[boss模式]` 当 `fast`、`[流程模式]` 当 `expert`。

## 引用和动作标签

网页右侧面板里的东西一键加进对话（引用）、面板和卡片上的动作按钮（动作标签），格式见 mvp.md“一键加入对话”“动作标签，不预填提示词”“内置提示词不对外”。

- `refs`：最多 20 个，每个 `{type, id|path, label?}`（`frame` 另见下面）。`knowledge`（知识库条目）、`content`、`decision`、`style`（内置编号或 `STY`）、`ip` 要带 `id`，库里查得到；`file`、`media`、`quote` 要带 `path`，只能是工作区 `data/media/`、`operations/` 下存在的文件（`..`、绝对路径、出了这两处的符号链接、目录都 400，同 `/api/files` 的检查）；`media.atMs` 是非负整数毫秒；`quote.text` 必填、最多 2000 字（`\r\n` 换成 `\n`）；`label` 可选，换行和多余空白收成一个空格、最多 200 字。不合规 400 `refs[<序号>]：<原因>`。
- 引用行（附件行之后，一个一行）：`引用：<资料|视频|文件|媒体|决策|风格|IP> <编号或路径>[ @MM:SS][ · <名字>]`，媒体的位置满一小时写 `H:MM:SS`；`quote` 写 `引用片段（[<名字> · ]<路径>）：`，后面原文逐行加 `> `（空行写成 `>`，所以不会提前出现空行）。`parsePrompt` 还原成 `user.refs`（媒体位置按秒还原），不算原文。
- `frame`（视频工作台里点选的画面）：`{type: "frame", id, frame, label?, source?, composition?, path?}`：`id` 要是库里有的视频，`frame` 是非负整数；`source`（元件在代码里的位置，如 `src/scenes/Hook.tsx:42`）最多 300 字、`composition` 最多 100 字，都要一行；`path` 是同帧截图，只能是 `data/media/` 下存在的文件。写成一行 `引用：画面 CNT-0008 第 361 帧 · <名字> · <代码位置>[ · 截图 <路径>]`（没有的部分不写；名字和代码位置里的 ` · ` 换成 `・`），`composition` 不进提示词。
- `intent`：`{type}`，`type` 只能是 `new_ip`、`new_video`、`find_topics`、`make_template`、`use_as_reference`、`change_style`、`set_default_style`、`preview_style`、`assign_to_video`、`continue`、`revise`、`improve_ip`（补充 IP 定位，引用里带 `ip`）；前端传的 `label` 忽略，动作名以 `GET /api/intents` 为准。动作名和每种动作的内置做法说明都在 `src/intents.ts`（照工作区 AGENTS.md 和各 Skill 的流程写），提示词里写 `动作：<动作名>`，下面每行说明都以 `动作说明：` 开头；`parsePrompt` 按动作名还原成 `user.intent = {type, label}`，`动作说明：` 行整行丢掉。新会话只发了动作时，标题用动作名。
- 去掉了的动作 `to_expert`（切到专家模式，2026-11-04 起改走 `POST /api/contents/:cnt/mode`）：不在 `GET /api/intents` 里，再发 400；旧消息里的 `动作：切到专家模式` 照旧还原成 `{type: "to_expert", label: "切到专家模式"}`（`src/intents.ts` 的 `RETIRED_INTENTS`）。
- 内置做法说明只进提示词：事件（含 SSE）、会话日志、`/api/sessions`、`/api/sessions/:id/events`、`/api/intents` 里都没有（测试逐条搜过）。改说明只改 `src/intents.ts`，动作名不能重复（还原靠它）。

## 视频详情（GET /api/contents/<CNT>）

`{...内容记录, style: {id, name, from}, files, uploads, roughCut?, finals, decisions, sessions}`：

- `style`：实际用的风格（内容上的 → IP 的 → `clean`），`from` 是 `content`／`ip`／`default`。它替换了内容记录里的 `style` 字段（那个是“这条指定的”，可以从 `from === 'content'` 看出来）。
- `files`：`operations/contents/<CNT>/` 下的 `.md`，往下最多三层，不进 `decisions/`，不看隐藏文件；每项 `{name（相对内容目录）, path（相对工作区）, kind, updatedAt}`。`kind` 按文件名（去掉 `.md` 后完全一致）认：`topics`、`brief`、`script`、`recording-guide`、`storyboard`、`production-plan`、`final`，其余（包括 `script-v2.md` 和子目录里的）是 `other`。按这个顺序排，`other` 按名字排在最后。`storyboard`、`production-plan` 只剩旧工作区里的文件，模板不再产出。
- `uploads`：`scope` 是这条视频的素材记录（同 `/api/materials` 的项）。
- `roughCut`：`data/media/<CNT>/edit/cut/a-roll.mp4`，存在才给。
- `finals`：`data/media/<CNT>/final/` 里的 `成片-vNNN.mp4` 和 `封面-vNNN.jpg`（也认 `.jpeg`、`.png`）按版本号配对成 `{version（数字）, video?, cover?}`，新版本在前；扩展名不对的（`成片-v002.mov`、`封面-v004.mp4`）不算。
- `decisions`：这条视频的决策（同 `/api/decisions` 的项）；`sessions`：绑了这条视频的会话（同 `/api/sessions` 的项）。

## 网页决策卡

前端发消息带 `decision: {id, optionId}`（点按钮带 `optionId`；卡片输入框里写字发出时没有）。runner 在会话在不在、在不在跑这些检查都过了、真要开跑时，先替 agent 记录，再转给 agent：

- 决策是“待决定”：按 `vc decide close` 记（来源 `网页`，原话是发出的文字，没写字时取选项文字；谁记“客户”；会话记这个会话 id），提示词在标记行后面加一行 `[决策已记录 DEC-XXXX]`。
- 决策不存在、已决定或作废、`optionId` 不在选项里：不记，照常转发（不加那一行），并追加一条 `system` 事件：`这次点选没有记录到 DEC-XXXX：<原因>`。
- 409 时不记录，决策保持待决定。

## 素材登记（扫描）

每 5 秒扫一次 `data/media/<目录>/uploads/`（`<目录>` 是 `_inbox`、`CNT-XXXX` 等，隐藏目录除外）：没登记的普通文件（不是 `.part`、`.tmp`、`.crdownload`、`.download`，不是隐藏文件、空文件、目录或符号链接），连续两次扫描大小和修改时间都不变才登记（`origin = upload`、`via = scan`，名字去掉 `20261027-153000-` 这样的时间前缀），然后照常排队处理。网页上传在同一个同步段里改名和登记，不会被扫描重复登记。`data/media/_knowledge/` 下没有 `uploads/`，链接导入的文件不会被扫描登记。

## 终端会话

不是 runner 起的会话（比如在终端里对工作区开的 claude）只在 Claude Code 的会话文件里：`$CLAUDE_CONFIG_DIR/projects/<工作区真实路径里非字母数字都换成 ->/<会话 id>.jsonl`（超过 200 字符时 Claude Code 截断加哈希，这里按前缀找）。

- 列表：这个目录下不在索引里的会话文件都当作 `source: "feishu"`（沿用以前飞书入口的名字）；没说过话的、第一条 `cwd` 不是本工作区的不列。标题取 `custom-title` → `ai-title` → 第一句话。
- 历史：现转。用户输入按标记还原（有 `[网页输入]` 的是网页、没有的是终端；`[快速模式]` 和老的 `[boss模式]` 是 `fast`，`[专家模式]`、老的 `[流程模式]` 和只有 `[网页输入]` 没有模式的是 `expert`，终端来的是 `fast`；`[决策已记录 …]` 和附件行不算原文）；技能注入、命令回显、后台任务通知不当作用户输入；最后一条 assistant 是 `end_turn` 且之后主 agent 不再说话时出 `turn_end`，花费取之后那条 `cost-state` 的累计值差。
- SSE：每 2 秒看一次会话文件，有新内容就推。
- 网页对它发消息：先把现转的历史落进日志、在 `session` 表建索引（接管），之后按网页会话处理，用它的 Claude 会话 id `resume`。闲着时会话文件里新增的条目（终端里接着跑的轮次）补进日志；带 `[网页输入]` 的轮次是 runner 自己跑的，跳过。
- 终端那边的最后一句没收尾、而且两分钟内会话文件还在写，就当作它正在跑：列表 `running: true`，网页发消息 409。

## 素材处理（上传的文件）

在知识库的后台队列里（见下面“知识库”），代码在 `src/knowledge/upload.ts`：PDF、Word（`.docx`）、PPT（`.pptx`）抽文字存成 `<源>.work/text.md`（见下面）；视频 ffprobe → 缩略图 → `vc teardown <源> --out <源>.work/evidence --force [--no-transcribe]`；音频 ffprobe → `vc teardown <源> --out <源>.work --transcribe-only`（退出码 3 记为跳过）；图片 ffprobe → 缩略图；其他文档只保存（`.txt`、`.md`、`.srt`、`.csv` 这类文本文件本身记进 `texts`，内容进搜索；旧格式 `.doc`、`.ppt` 不抽）。缺 ffprobe、ffmpeg 就跳过那一步并写明原因。模型不在时照旧跑 `vc teardown`，转写记跳过。处理完补上知识库字段：`title`（文件名）、`duration`、`texts`（转写或抽出来的文字）、`sheets`（联系表）。客户自己上传的文件不删。

文档抽文字（`src/knowledge/extract.ts`，步骤名“抽文字”）：PDF 用 `unpdf`（打包好的 pdf.js，纯 JS，不要系统依赖；装的是 1.x，2.x 要 Node 24），在单独的 node 子进程里跑（`src/knowledge/pdf-main.ts`，大文件解析吃 CPU，不卡 runner），每页一节 `## 第 N 页`；docx、pptx 调 `vc extract-text`（`src/tools/extract-text.ts`，zip 用 `zlib.inflateRawSync` 读，数字员工手动抽字也用它）。`text.md` 第一行是 `# <文件名>`，进 `texts`、`outputs.text` 和搜索，`vc knowledge text` 打出来（标“抽出来的文字（未校对）”）。扫描件、只有图片的抽不出字：步骤记“跳过”和“没有可提取的文字”，`texts` 为空，条目照样是已处理；文件打不开（坏文件、改了扩展名的旧格式）记处理出错。

## 主题（vc theme、/api/themes）

`src/db/themes.ts`，契约见 mvp.md“统一改主题：vc theme”。主题的目标是一条视频或一个 IP：

- **快速模式的视频和 IP**：主题就是风格。`show` 给实际用的风格（视频：内容上的 → IP 的 → `clean`；IP：`ip.style` 或 `clean`）和它的 `base`、`overrides`。`set`／`reset` 时，目标有专属主题（`style.source` 是 `theme:<目标编号>`，而且只有它直接在用：视频是只有这条视频的 `content.style` 指它、没有 IP 指它；IP 反过来）就改那个 STY 文件；没有就新建一个 STY（名字“<视频标题或 IP 名>的主题”，`source` 记 `theme:<目标编号>`，`base` 和已有覆盖取自现在实际用的风格），同一个事务里让 `content.style`／`ip.style` 指过去。所以改客户模板（拆出来的 STY）、IP 的主题时不会动它们本身。专属主题也是普通 STY，会出现在 `vc style list` 和 `/api/styles` 里。
- **专家模式、已经有专家工程的视频**（`content.mode = expert` 而且 `data/media/<CNT>/studio/project.json` 在）：改 `data/media/<CNT>/studio/theme.json`（`{name, base, overrides}`）；工程里还没有这个文件时按现在实际用的风格建出来。`mode` 为 `expert`，`style` 为 `null`，`from` 为 `studio`。专家模式但还没有工程的（先切了专家、还没到剪辑）照快速模式改专属主题 STY、同步 props，`mode` 记 `fast`，不建 `studio/`（`vc-studio new` 看到 `studio/` 目录在就当已经有工程；它建工程时从这条视频现在的风格取主题，改动就带过去了）。判断在 `themeInStudio`。
- 字段是风格 schema 的路径（`fonts.title`、`colors.accent`、`captions.stroke.width`）。`set` 先取 `vc-render --print-style-schema`（runner 里缓存一分钟），字段要在 schema 里（`name` 不能改）；命令行的值按字段允许的类型解析：能当 JSON 解析成数字、布尔、对象、列表且类型对得上就用解析出的值，字段能写文字就原样当文字（颜色、枚举），都不行报“要写数字”之类；接口里给的已经是 JSON 值（数字、布尔、对象）就原样用，字符串照命令行解析。对象值合并进已有的覆盖。`reset` 去掉字段（变空的上级对象一起删），不要求字段在 schema 里（能清掉过时的覆盖）。覆盖没变就什么都不做。
- 合并好后把 `{name, base, overrides}` 写进 `.video-core/tmp/` 的临时文件跑 `vc-render --check-style`，不通过就不写，`--check-style` stderr 里 `overrides.<字段>：<原因>` 每行拆成 `{field, reason}`（认不出时整段当一条）。命令行报错是“主题没改：”加每个字段一行，退出码 1。
- `show` 另带 `resolved`：合并好的完整主题（`vc-render --print-style <编号或 theme.json 的路径>`），给网页的下拉框显示当前值；取不到为 `null`，`resolvedError` 写原因。
- 第一次建专属主题（风格编号换了）时，受影响的、主题不在专家工程里的视频（目标视频；IP 的话是它没单独设风格的视频）的 `data/media/<CNT>/edit/props.json` 里 `style` 还是旧编号（没写算 `clean`）的，改成新编号（`vc-render` 按 `props.json` 的 `style` 出片，不改就看不出变化）；改了哪些列在结果的 `updatedProps` 里（命令行另打一行），写着别的风格的不动。
- `save --name`：把现在的主题（base、覆盖）存成新的 STY（`source` 记 `存自 <目标> 的主题`），目标自己的主题不变。
- `fonts`：`vc-render --list-fonts`，再 `vc-render --font-sheet --out <工作区>/data/media/_styles/fonts.jpg`；预览图没出成只提醒，退出码 0。

## 视频工作台（专家模式）

`src/studio.ts`，契约见 mvp.md“视频工作台”。

- **起和关**：`POST /api/studio/:cnt/open` 用 PATH 上的 `vc-studio open <CNT> --port <空闲端口>` 起 Studio（工作目录是工作区；环境变量照 `childenv.ts` 的工具白名单，另加 `VC_WORKSPACE`、`REMOTION_VC_BRIDGE_URL=http://127.0.0.1:<runner 端口>`、`REMOTION_VC_BRIDGE_TOKEN=<一次性令牌>`、`REMOTION_VC_PROJECT=<工作区>/data/media/<CNT>/studio`），自己一个进程组、stdin 留着管道（runner 没了管道就断）。stdout 第一行是 `{url, port}` 就算起好了（最多等 180 秒），之后的输出读走不管；起不来（第一行不对、提前退出、超时）400，原因带 stderr 的最后一行。同一条视频复用；同时最多 2 个，再开先关最早起的。关的时候给进程组 SIGTERM，5 秒不退 SIGKILL；runner 关闭时全关，进程退出时同步杀掉。
- **桥接**（Studio 页面在另一个端口，跨域来）：`/api/studio-bridge/*` 不要 Bearer，请求头 `X-VC-Bridge: <令牌>`（不对 401；Studio 关了令牌就作废）。来源（`Origin`）是开着的 Studio 的 `http://127.0.0.1:<端口>`／`http://localhost:<端口>` 才给 CORS 头（`Access-Control-Allow-Headers: X-VC-Bridge, Content-Type`），`OPTIONS` 预检回 204。
  - `POST /api/studio-bridge/selection` `{project?, selection: {frame, composition?, element?, label?, source?, name?, sequenceId?, from?, durationInFrames?, box?, image?} | null}`（底座 `studio/bridge.ts` 的写法；字段直接放顶层也认）→ `{ok, selection}`：`selection: null` 是取消选中；`frame` 非负整数；`image` 可以是 `data:image/png|jpeg;base64,…`（存成 `studio/.selection/<时间>-<序号>.png`，只留最近 20 张）或 `data/media/<CNT>/` 下已有的图；请求体最大 16 MB。网页每秒查 `GET /api/studio/:cnt` 拿到 `selection`，加成 `frame` 引用。
  - `GET /api/studio-bridge/commands[?wait=<毫秒>]` → `[{id, type: "seek", frame, composition?}]`，取走就清空；没有命令时带 `wait` 就等（最多 25 秒）新命令或关闭。还没取走的 seek 只留最新一条。
  - `POST /api/studio-bridge/result` `{id, ok, error?, …}` → `{ok}`：只留最近 20 条，`ok: false` 记日志。
- **带画面引用的一轮**（`Sessions` 的 `hooks`）：发给数字员工之前，对每个不同的 `(视频, 帧)`（最多 3 个、有工程的）跑 `vc-studio still <CNT> --frame <帧> --out <工作区>/data/media/<CNT>/studio/.compare/<时间>-<4 位>-f<帧>-before.png [--composition <引用里的合成>]`（最多等 120 秒）；这一轮结束后（`turn_end` 之后，后台）出 `-after.png`，发 `compare` 事件 `{content, frame, before, after}`，再让开着的 Studio 跳回这一帧（排一条带合成的 seek）。专家模式、有工程的视频（这一轮在说的视频和画面引用的视频）每轮结束后跑 `vc-studio snapshot <CNT>`。这些失败都只记日志：没有 compare 事件，对话照常。

## 切模式（POST /api/contents/:cnt/mode）

客户在视频面板里切这条视频的模式，不经过数字员工（契约见 mvp.md“视频的模式：快速和专家”）。

- `{mode: "expert"}`：改 `content.mode`；`data/media/<CNT>/edit/props.json` 在、还没有工程（`studio/project.json`）、也没在展开时，后台跑 `vc-studio new <CNT> --from props`（工作区里跑，环境同工具白名单，最多等 10 分钟），失败只记日志（数字员工下一轮会自己建）。返回 `studio`：`ready` 已有工程、`preparing` 正在展开（这次起的或之前起的，同一条视频不重复起）、`none` 还没有 props（不展开）。已经是专家模式也可以再发一次，展开失败过的会重新展开。
- `{mode: "fast"}`：专家模式、已有专家工程的 409 `{error: "这条视频已经在视频工作台里精修过，不能退回快速模式"}`；正在展开的 409 `{error: "视频工作台正在准备，这时不能退回快速模式"}`；本来就是快速模式的照常 200。检查在 `src/db/archive.ts` 的 `checkModeSwitch`，`vc content set --mode fast` 走同一个函数（`setContent` 里）。
- 展开进度看 `GET /api/contents`（或 `/api/contents/<CNT>`）每项的 `studio`：`preparing` → `ready`（展开好了）或 `none`（失败）。runner 关闭时正在展开的最多等 5 秒。

## vc 命令

`bin/vc`（sh 包装，解开符号链接后用 `node --disable-warning=ExperimentalWarning` 跑 `src/vc/cli.ts`），runner 启动时加进 PATH（终端里用时自己加）。工作区取 `VC_WORKSPACE`，缺省从当前目录往上找含 `.video-core/` 的目录；库不存在就建。成功时 stdout 最后一行是一行 JSON（列表类前面有几行给人看的），退出码 0；失败 stderr 说原因，用法错误（不认识的命令或参数、缺值）退出码 2，其他（编号不存在、状态不允许、校验不过）退出码 1。提醒（比如 `--doc` 指的文件还不存在）写 stderr，退出码仍是 0。参数值总是取下一个参数，以 `-` 开头的原话也能直接传。

```
vc ip add --name <名字> [--doc <路径>]                    → {"id":"IP-0001","doc":"operations/ips/IP-0001.md"}
vc ip set <IP> [--name <名字>] [--doc <路径>] [--style <风格>]   → IP 记录
vc ip list | vc ip show <IP>                              → [IP…] | {ip, accounts, contents}
vc account add --ip <IP> --platform douyin|xiaohongshu|shipinhao --handle <账号名> [--url <链接>]   → {"id":"ACC-0001"}
vc account list [--ip <IP>]                               → [账号…]
vc content add --title <标题> [--ip <IP>] [--account <ACC>] [--platform <平台>]   → {"id":"CNT-0001","dir":"operations/contents/CNT-0001"}
vc content set <CNT> [--title] [--stage] [--status] [--next] [--ip] [--account] [--platform] [--style] [--mode fast|expert]   → 内容记录（专家模式、已有专家工程的不能改回 fast，同接口的 409）
vc content list | vc content show <CNT>                   → [内容…] | {content, ip, account, style（实际用的）, mode, decisions, files}
vc decide open …                                          → decision 代码块 + 决策记录
vc decide close <DEC> --words … [--option <id>] --source 网页 [--actor] [--session]   → 决策记录 + contentStatus
vc decide cancel <DEC> [--reason <原因>]                   → 决策记录
vc decide list [--content <CNT>] [--status 待决定|已决定|作废]   → [决策…]
vc style list                                             → [风格… 每个带 defaultFor（以它为默认的 IP）]
vc style show <风格>                                      → 风格 + defaultFor、contents、preview、spec（自定义的风格文件内容）
vc style add --name <名字> --file <json> [--doc <md>] [--source <来源>]   → {"id":"STY-0001","file":"operations/styles/STY-0001.json","doc":…}
vc style preview <风格> [--frame <图片或视频> [--at-ms <毫秒>]]   → {"style":"clean","preview":"data/media/_styles/clean.jpg"}
vc style resolve <CNT>                                    → {"style","name","from":"content|ip|default","file"?}
vc theme fonts                                            → {fonts: [{id, name, use, license, available}], preview}（preview 没出成为 null）
vc theme show <CNT|IP>                                    → {target, mode, style, from, file?, name, base, overrides, resolved}
vc theme set <CNT|IP> <字段>=<值> ...                      → 改完的主题（同 show，不带 resolved）
vc theme reset <CNT|IP> [<字段> ...]                       → 改完的主题
vc theme save <CNT|IP> --name <名字>                       → {id, name, base, file}
vc knowledge add "<链接或分享文案>" [--scope <CNT>] [--refetch] [--wait [--timeout <秒>]]   → 条目记录 + video、sourceMeta、added、note（见下面“知识库”）
vc knowledge list [--origin upload|link|article] [--scope <CNT>] [--q <关键词>]   → [条目记录…]
vc knowledge show <编号>                                  → 条目记录 + video（原视频路径）、sourceMeta（meta.json）
vc knowledge text <编号>                                  → 全文（字幕／转写按时间一行一句，文章正文）+ {id, title, texts, chars}
vc knowledge link <编号> --to <CNT 或 STY>                 → {id, usedBy}
vc knowledge set <编号> --scope <CNT 或 _inbox>            → 条目记录（改归属视频，只改记录，文件不搬）
vc knowledge release <编号>                               → 条目记录（删掉 --refetch 重新导入的视频和单张抽帧）
vc fetch <链接或整段分享文案> --out <目录>                  → meta.json 的内容（见下面“链接导入对标视频”）
vc usage                                                  → {totalCostUsd, renderSeconds, renderWallSeconds, turns, renders}
vc check                                                  → {ok, problems: [{kind, id?, path?, text}]}，退出码总是 0
```

补充约定：

- `ip add` 没给 `--doc` 时路径记为 `operations/ips/<IP>.md`，不建文件；`--doc`、`--snapshot` 相对当前目录，解析后要在工作区里。
- `content add` 同时建 `operations/contents/<CNT>/`；给了 `--account` 就带出它的 IP 和平台（和 `--ip` 对不上报错）。`content set` 的 `--next ""`、`--ip ""`、`--account ""`、`--platform ""`、`--style ""` 是清空；设账号时内容还没有 IP 就带出账号的 IP；改 `--ip` 时账号要属于新 IP（要换就一起给 `--account`，或 `--account ""` 清掉）。
- `decide open`：`--option <id>=<文字>[:<说明>]`（第一个 `=` 前是 id，之后第一个英文冒号前是文字），最多 8 个、id 不重复；至少一个选项或 `--allow-text`。脚本、成片类带 `--content` 时把内容状态改为“待确认”。stdout 先打印 ```` ```decision ```` 代码块（一行 JSON：`decision_id、title、question、options、allow_text`，和 `splitDecisions` 兼容），最后一行是决策记录。
- `decide close`：只有“待决定”的能记；`--option` 要在选项里；`--actor` 缺省“客户”。**确认的判定只看选项**：确认类决策只给一个选项、id 固定是 `confirm`，带 `--option confirm` 就是确认（`result.confirmed = true`），脚本、成片类这时把内容状态改为“已确认”；要改的意见不带 `--option`，原话照记，内容状态不动。不按原话的字眼猜。
- `decide cancel`：只有“待决定”的能作废。
- 风格（`--style`）：内置 `clean`（简洁口播）、`knowledge`（知识卡片）、`variety`（综艺花字）、`business`（商务稳重），或库里有的 `STY-XXXX`；写入时校验存在，`""` 清空。实际用哪个：内容上的 → IP 的 → `clean`（`style resolve`）。
- `style add`：读 `--file`（相对当前目录，可以在工作区外），要是 JSON 对象、`base` 是内置编号；再调 `vc-render --check-style <绝对路径>`（工作目录和 `VC_WORKSPACE` 都是工作区），退出码非 0 就把它的 stderr 转出来、退出码 1。这些都过了才在事务里取号：文件先写成 `operations/styles/.incoming-*` 临时文件，取号提交后改名成 `<STY>.json`（`name` 换成 `--name`，其余原样）和 `<STY>.md`（`--doc` 原样复制）。所以校验不过不登记、不占号；号跳过磁盘上已有同名文件的。PATH 上没有 `vc-render` 时报错退出 1。
- `style preview`：调 `vc-render --preview --style <风格> --out <工作区>/data/media/_styles/<风格>.jpg [--frame <绝对路径> [--at-ms <毫秒>]]`（工作目录和 `VC_WORKSPACE` 是工作区，自定义风格由 vc-render 从 `operations/styles/` 读），每次覆盖同一个文件；`--at-ms` 要和 `--frame` 一起给、要是非负整数；失败转出 vc-render 的 stderr、退出码 1。`data/media/_styles/` 不是 `uploads/`，素材扫描不会登记它。
- `knowledge add`：异步（短链要解析一跳拿作品编号去重；`--wait` 每半秒查一次库，等 runner 处理完，缺省最多 1800 秒，长视频要转写）。退出码：0 好了（没带 `--wait` 时是已排进队列）；2 需要客户上传；3 文案里没有链接、视频号或不支持的视频平台；4 网络错误（同样是“需要客户上传”，`errorCode: network`）；1 处理出错；5 `--wait` 等超时（还在排队或处理，过一会儿 `show`）。需要客户上传时 stderr 写 `<errorCode>：<customerMessage>`，stdout 的人读部分有一行 `customer_message：<给客户的话>`，JSON 里是 `errorCode`、`customerMessage`。`--scope` 要是库里有的视频；已有的条目还在 `_inbox` 时带 `--scope` 就归过去。
- `knowledge text`：没有文字（图片、还在处理、导入失败）退出码 1，stderr 说原因（失败的带上 `customer_message`）。`knowledge link --to` 只认 `CNT-XXXX`（要存在）和 `STY-XXXX`（要存在），记过的不重复记。`knowledge release` 只对链接导入的视频，正在排队或处理的不动；上传的文件不删。`knowledge set --scope` 要是 `_inbox` 或库里有的视频，只改 `scope`（上传的文件还在原来的 `uploads/` 下，链接导入的还在 `_knowledge/<编号>/`），正在处理的不改（处理完会整条写回）。
- `check` 查：IP 定位说明、内容目录、决策页、风格文件和模板说明、素材文件、会话日志在不在；`operations/styles/` 下没登记的 `STY-*.json`／`.md`；决策页头部状态和库里是否一致；内容的账号是否属于同一个 IP；`operations/contents/` 下没登记的目录、没登记的决策页（`decisions/DEC-*.md`）和 `operations/ips/*.md`；`operations/` 下 Markdown 的相对链接（跳过代码块和行内代码，所以决策页快照里抄的链接不算）。

### 决策页

`operations/contents/<CNT>/decisions/<DEC>.md`（没有 `--content` 时 `operations/decisions/<DEC>.md`），`vc decide open` 一次写好，之后只有记录结果或作废时改两处：头部的“状态”一格、最后的“结果”一节，再之后不改。

- 头部表格：编号、类型、所属视频（编号和标题）、发起时间、状态。
- 问题；选项表（编号、选项、说明），加一句“也可以直接回复文字”或“只从上面的选项里选”。
- 快照：每个 `--snapshot` 一节，表格写类型（文本、视频、音频、图片、文件）、大小、sha256，视频和音频能取到就写时长，视频和图片写尺寸（ffprobe；没有 ffprobe 就不写）。文本（2 MB 以内的 UTF-8 文件）把全文抄进围栏代码块，围栏比正文里最长的反引号串多一个；文本扩展名的文件超过 2 MB 报错；其他二进制只记元数据。
- 结果：发起时是“待决定。”；记录后是时间、来源、谁、选了哪个、会话、（确认改了内容状态时）内容状态，再加“客户原话：”引用块；作废写“已作废（时间）：原因。”。页面在记录前被删了就按库里的信息重建（文本全文就没了，注明）。

## 知识库

知识库是所有素材的入口：上传的文件、平台视频链接、网页文章都是客户库 `material` 表里的一条记录（编号 `<时间>-<序号>`，如 `20261029-152354-003`），接口约定见 mvp.md“知识库”。代码在 `src/knowledge/`，导入复用 `src/fetch/` 的 provider（视频和文章各一个注册表）、限额、日志、HTTP 边界和封面下载，不另写一套。

```
 贴链接：网页 POST /api/knowledge（runner 进程）   或   vc knowledge add（数字员工，另一个进程）
            │  knowledge/add.ts：findLink → 认平台视频还是网页文章（视频注册表认的、视频号、快手这类不支持的视频站都算视频）
            │  → 去重键（平台:作品编号，B 站分 P 加 _pN；短链先解析一跳；文章是 站点:规范化地址）
            │  → 同一个键已有：直接返回（失败过的重新排队；--refetch 见下）；没有：登记一条 status = queued
            ▼
 material 表（队列就在库里：queued → processing → done／needs_upload／error）
            │  runner 每 5 秒 tick：接上别的进程排的队、删保留期到了的视频；POST /api/knowledge、上传、扫描登记时立刻开工
            ▼
 materials.ts 一次领一条（事务里 queued → processing），按 origin 分给：
   upload  → knowledge/upload.ts    ffprobe → 缩略图 → vc teardown（见“素材处理”）
   link    → knowledge/pipeline.ts  ① 导入：fetch/run.ts 的 runFetch（同 vc fetch：provider、限额、去重、日志）写进条目目录
                                    ② 字幕：有 captions.srt 就用它
                                    ③ 切镜与转写：vc teardown --out evidence/（有字幕加 --no-transcribe，没有就转写）
                                    ④ 清理：删 video.mp4 和 evidence/frames/（job = keep 的保留到期限）
   article → knowledge/pipeline.ts  读取正文：fetch/read.ts 的 runRead（文章 provider、article 类名额）
            │  每一步写进 steps（网页知识库面板实时看得到）；处理完写 search_text（搜索用）
            ▼
 vc knowledge show／text／list，GET /api/knowledge…（knowledge/view.ts）
```

| 文件 | 内容 |
| --- | --- |
| `src/material.ts` | 条目记录的类型（`Material`）、种类、`newMaterial` |
| `src/db/records.ts` | `material` 表读写：整条写回、在写事务里分配编号并插入、按键去重、领下一条、搜索、`knowledge_use` |
| `src/materials.ts` | 上传、扫描登记、库里的队列（领一条 → 按来源分派 → 写结果）、定时任务 |
| `src/knowledge/add.ts` | 认链接、去重、登记或重新排队 |
| `src/knowledge/pipeline.ts` | 平台视频和网页文章的流水线、release 和到期删除 |
| `src/knowledge/upload.ts` | 上传文件的处理 |
| `src/knowledge/extract.ts`、`pdf.ts`、`pdf-main.ts` | PDF、docx、pptx 抽文字 |
| `src/knowledge/scope.ts` | 归属视频的校验和修改（`add --scope`、`set --scope`） |
| `src/knowledge/view.ts` | 全文、详情、搜索文字、命令行的人读输出 |
| `src/knowledge/common.ts` | 条目目录、保留时长、联网依赖类型、SRT 解析 |
| `src/teardown.ts`、`src/proc.ts` | 调 `vc teardown`（上传和链接共用，命令在 `src/toolcmd.ts`）、起子进程 |
| `src/fetch/read.ts` | 网页文章的总流程（`runRead`） |
| `src/fetch/article.ts` | 文章 provider 共用：解析 HTML、页面元数据、发布时间、正文转 Markdown、边界、地址规范化 |
| `src/fetch/providers/wechat.ts`、`web.ts` | 公众号文章、通用网页 |

**条目字段**（接口里驼峰，`GET /api/materials` 和 `/api/knowledge` 一样）：`id, name, kind, scope, path, size, created, status, steps, meta, outputs, thumbnail?, error?`（原来的）和 `origin`（`upload`／`link`／`article`）、`via`（`web`／`scan`／`legacy`／`link`）、`platform`（视频是 `douyin`／`xiaohongshu`／`bilibili`／`youtube`／`shipinhao`／`other`，文章是 `wechat`／`web`）、`sourceUrl`、`title`、`uploader`（视频作者；文章的来源：公众号名、网站名，没有就署名作者）、`publishedAt`（`+08:00`）、`duration`、`stats`（`{views, likes, comments, shares, collects}` 或 `null`）、`cover`、`texts`、`sheets`、`videoDeleted`、`usedBy`、`errorCode`、`customerMessage`、`job`、`keepUntil`、`chars`（字数：文章正文、文档抽出的文字、字幕或转写，汉字一个算一个、英文按词，同文章 `meta.json` 的 `word_count`；没有文字为 `null`）、`customerUpload`（客户上传补上的视频 `{name, file, size, uploadedAt}`，没有为 `null`）。路径都相对工作区；`outputs` 里有 `meta`、`cover`、`captions`／`transcript`、`words`、`evidence`、`sheet`、`article`，重新导入的视频还在时有 `video`。

**链接导入的文件**在 `data/media/_knowledge/<编号>/`（`path` 就是这个目录）：

| 来源 | 留下的 |
| --- | --- |
| 平台视频 | `meta.json`（同 `vc fetch`）、`cover.jpg`、`captions.srt`（平台有字幕时）、`evidence/evidence.md`、`evidence/evidence.json`、`evidence/sheets/sheet-NN.jpg`、没有平台字幕时 `evidence/transcript.srt`、`transcript.json`、`words.json`。`video.mp4` 和 `evidence/frames/` 处理完就删 |
| 网页文章 | `article.md`（`# 标题`、`> 来源 · 作者 · 发布时间 · 原文：<链接>`、正文 Markdown，图片只记原地址的链接）、`cover.jpg`（首图：页面的 og:image 或公众号的封面，没有就正文第一张图）、`meta.json`（`status, kind: "article", site, source_url, webpage_url, extractor, id, title, author, site_name, timestamp, published_at, description, thumbnail, images, word_count, files, fetched_at, method, error_code?, customer_message?`） |

**失败信息**：导入停在边界上（要登录、验证码、链接失效、图文笔记、视频号或别的平台、太长太大、今天的名额用完了、网络错误）时条目 `status: "needs_upload"`（需要客户上传），`errorCode` 是 vc fetch 的错误码，`customerMessage` 是直接发给客户的一句话（视频用 `vc fetch` 的话，文章请他把全文复制成文档或存成 PDF 发来）。`vc knowledge show`、`vc knowledge add --wait` 的输出和 `GET /api/knowledge/<编号>` 都带这三样（命令行人读部分写成 `customer_message：…`，和工作区 Skill 的叫法一致）。处理出错（比如 `vc teardown` 失败）是 `status: "error"`、`error` 写原因，不带给客户的话。同一个链接再贴一次（或再 `vc knowledge add`），失败过的条目重新排队，编号不变。

**客户上传补上**：链接导入不了（“需要客户上传”）的平台视频条目，客户把视频保存或录屏后上传时带 `replaces=<编号>`（`PUT /api/uploads?name=<文件名>&replaces=<编号>`）：文件存进条目目录 `upload<扩展名>`，条目不另建、编号不变，来源链接、平台、标题这些元数据和 `meta.json` 都不动，`origin` 还是 `link`，记下 `customerUpload`，清掉失败信息，回到排队。处理时不联网：ffprobe 读时长 → `vc teardown`（没有平台字幕，所以转写）→ 删掉上传的原视频和单张抽帧（对标视频只留文字和图），步骤是“客户上传”“切镜与转写”“清理”。`vc knowledge show` 有一行“客户上传补上的：…”，`list` 里平台后面标“（客户上传补上的）”，接口看 `customerUpload`。

**去重**：键在登记时算好存在 `source_key`，导入后用 `meta.json` 的平台和作品编号再更新一次；同一个键已有就返回那一条，不排队、不占名额。不同的分享链接（带不带分享参数、`www.`、末尾斜杠、`http`／`https`、公众号 `/s/<编号>` 带不带 `scene`）认成同一条；`av` 号和 `BV` 号、没解析成的短链可能认成两条。

**名额**：平台视频走 `runFetch`，和 `vc fetch` 共用每天 `VC_FETCH_DAILY_LIMIT` 次；网页文章每天 `VC_READ_DAILY_LIMIT` 次。都记在 `fetch` 表，`kind` 分开算；只算走到联网的（视频号这类不联网就知道不行的不算）。

**重新导入（`--refetch`）和保留期**：

- 已处理过的视频条目 `vc knowledge add <链接> --refetch --wait`：排一个只下载视频的任务（`job = refetch`，不重跑 teardown，联系表、字幕、转写都不动），返回时视频已经在 `data/media/_knowledge/<编号>/video.mp4`，`vc knowledge show` 的“原视频”一行和 JSON 的 `video` 给出路径，`keepUntil` 是保留到的时间。
- 新链接带 `--refetch`：完整处理一遍，但原视频和 `evidence/frames/` 都留着（`job = keep`），同样有 `keepUntil`。
- 视频还在时再 `--refetch`：不重新下载，期限往后延。还在导入时 `--refetch --wait`：等它导入完再排一次重新导入。
- 用完 `vc knowledge release <编号>` 删掉重新导入的视频和单张抽帧；不 release 的，到 `keepUntil`（现在起 `VC_KNOWLEDGE_KEEP_HOURS` 小时，最多 6 小时）由 runner 的定时任务（每 5 秒一次）删。删完 `videoDeleted: true`、`keepUntil: null`、步骤里记一笔“清理”。上传的文件不删。

**全文**（`vc knowledge text`、详情的 `text`）：字幕和转写按时间一行一句（`[01:02] …`，前面一行写是平台字幕还是转写），平台视频前面加简介；文章就是 `article.md`；上传的文本文件是原文，PDF、docx、pptx 是抽出来的 `text.md`。**搜索**（`--q`、`?q=`）：`search_text` 存标题、作者、来源、简介、标签和全文（图片链接去掉），用 `LIKE` 查，几个词都要有。

### 网页文章

文章 provider 和视频 provider 平级（`src/fetch/provider.ts` 的 `ArticleProvider`，注册表 `ARTICLE_PROVIDERS = [wechat, web]`，通用网页放最后，认所有 http(s) 地址）：

```ts
interface ArticleProvider {
  site: 'wechat' | 'web';
  extractor: string;  label: string;            // 给客户的话里用：“公众号文章”“网页”
  match(url: URL): ArticleRef | null;           // {site, url（去掉分享参数）, key（去重）, id?}
  headers: Record<string, string>;              // 固定的桌面 Chrome UA，不换
  extract(page: Page, ref: ArticleRef): Article; // {title, author, site_name, timestamp, description, markdown, images, thumbnail, canonical_url}；停下来抛 FetchFail
  tests: ArticleTest[];                         // npm run canary 一起跑
}
```

- 请求（`read.ts` 的 `loadArticlePage`，canary 也用它）：普通 GET，不带 cookie，同 `vc fetch` 的直连或 `VC_FETCH_PROXY`；跟随最多 5 次跳转（http→https、短网址），跳到登录、验证、404 就停；401 → `login_required`，403／412／429 → `captcha`，404／410 → `expired_or_private`，返回的不是 HTML（PDF、图片……）→ `unsupported`（请客户直接发文件），5xx、连不上 → `network`（重试 1 次）；页面超过 30 MB → `too_large`。按 `Content-Type` 或 `<meta charset>` 解码（GBK 的站也认）。
- 公众号（`mp.weixin.qq.com/s/<编号>`，或 `/s?__biz=&mid=&idx=` 长链接）：正文 `#js_content`（懒加载图片的 `data-src` 换成地址），标题 `#activity-name`，公众号名 `#js_name`（或脚本里的 `nickname`），作者 meta author，发布时间脚本里的 `ct`（unix 秒），首图 `msg_cdn_url`。没有正文区域时看页面上能看到的字（去掉脚本，页面脚本里本来就有“违规”“付费”这些字）：已删除、违规、迁移 → `expired_or_private`；只能在微信里打开 → `login_required`；验证 → `captcha`；都不是就退到通用提取。正文外面有付费提示 → `login_required`（付费）。
- 通用网页：先取元数据（JSON-LD → og／meta → 百度新闻源的 `#pubtime_baidu`、`#author_baidu` → 页面文字里的第一个日期），再用 Mozilla Readability 提正文、turndown 转 Markdown（图片和链接改成绝对地址，套娃加粗拆掉，段首全角空格去掉）。标题去掉“-中新网”“ | 某某日报”这类站名尾巴。JSON-LD `isAccessibleForFree: false` → 付费；正文不到 60 字，或不到 500 字而页面上有验证、登录提示 → `captcha`／`login_required`；什么都没提到 → `parse_changed`。
- 加一个网站：在 `src/fetch/providers/` 加一个 `ArticleProvider`，登记在 `ARTICLE_PROVIDERS` 的通用网页之前，夹具放 `test/fixtures/articles/`，在 `test/articles.test.ts` 加提取测试。

## 链接导入对标视频（vc fetch）

只支持抖音、小红书、B 站、YouTube；视频号和其他平台请客户上传。边界：不登录、不用 cookie、不伪造签名（B 站的 WBI 我们不算）、不配 PO Token、不伪装指纹、不换 UA 或 IP 重试、不解验证码、不去水印、不批量；遇到登录页、验证码、“安全限制”、404 立刻停，网络错误最多重试 1 次。

### 结构

代码在 `src/fetch/`：每个平台一个 provider（`providers/`），共用的部分各一处。知识库导入平台视频时调的就是这里的 `runFetch`；网页文章的 provider 和流程见上面“网页文章”。

```
 vc fetch <文案> --out <目录>               （src/vc/main.ts）
            │
            ▼
 run.ts 总流程
   1 links.ts      findLink 取第一个链接 → matchUrl 按 providers/index.ts 的顺序让各 provider.match() 认
   2 ledger.ts     去重（同平台同作品已成功、文件还在 → 复用，不联网不占名额）→ 记一行、查当天额度
   3 links.ts      短链解析一跳（resolveShort：不跟随，跳到登录／404 就停）
   4 provider      extract(ref, ctx) → Extraction { info（yt-dlp 字段）, media, cover, subtitles }
        │            ctx = { http, browser, ytdlp, env, log }    ← 全部可注入，单元测试不连外网
        ├─ http.ts      getPage、重试、边界判断、VC_FETCH_PROXY（Node fetch 或 undici ProxyAgent）
        ├─ browser.ts   无头浏览器会话：匿名打开页面，截获页面自己的请求（抖音 detail、B 站 playurl）
        └─ ytdlp.ts     yt-dlp 后端：dump 元数据 → 按同一份 JSON 下载（YouTube、小红书备用）
   5 run.ts        时长、大小检查（too_large）
   6 download.ts   media.kind：progressive 单文件 ／ split 分轨下载 + ffmpeg 合并 ／ external 交给 yt-dlp
   7 post.ts       封面 cover.jpg、平台字幕 → captions.srt、ffprobe 补时长和分辨率
   8 meta.ts       meta.json（yt-dlp 字段 + 我们的 + 旧字段）；messages.ts 失败时给客户的话
   9 ledger.ts     补结果（成功、失败、退回名额）
```

| 文件 | 内容 |
| --- | --- |
| `types.ts` | 平台、错误码、退出码、`FetchFail`、标准元数据 `VideoInfo`（字段和 yt-dlp 的 info dict 同名同单位）、下载方案 `MediaPlan`、字幕、`Extraction`、`Meta` |
| `provider.ts` | provider 接口、`LinkRef`、`ProviderContext`、联网测试用例 `ProviderTest` |
| `providers/*.ts` | 抖音、小红书、B 站、YouTube；公众号、通用网页（文章）；`index.ts` 是两个注册表 |
| `links.ts` | 取链接、按注册表认平台、短链解析一跳 |
| `http.ts` | Http 类型、直连或 `VC_FETCH_PROXY`、固定 UA、网络错误判断和重试、跳转停止条件、`getPage`、页面内嵌 JSON（`window.__X__=`，括号配对） |
| `browser.ts` | 找浏览器、`BrowserRun`（截获页面请求；真弹验证码才算 captcha） |
| `download.ts` | 流式下载（`.part` 改名、换地址、重试、大小上限）、分轨 ffmpeg 合并（`-c copy`） |
| `post.ts` | ffprobe、字幕转 SRT（B 站 JSON、抖音 utterances、WebVTT、SRT）、封面 |
| `ytdlp.ts` | 找 yt-dlp、固定参数、报错归类、字幕选择、yt-dlp JSON → 标准元数据 |
| `ledger.ts` | 限额、去重、`fetch` 表日志 |
| `limits.ts`、`messages.ts`、`meta.ts` | 配置、给客户的话、meta.json |
| `canary.ts`、`canary-main.ts` | `npm run canary`（视频和文章的用例都跑） |
| `read.ts`、`article.ts` | 网页文章的总流程和共用部分 |
| `run.ts` | 总流程 |

### provider 接口

```ts
interface Provider {
  platform: Platform;             // 'douyin' | 'xiaohongshu' | 'bilibili' | 'youtube'
  extractor: string;              // 同 yt-dlp：Douyin、XiaoHongShu、BiliBili、youtube → meta.extractor
  method: string;                 // 取法 → meta.method
  app: { name: string; save?: string };          // 给客户的话里用
  match(url: URL): LinkRef | null;               // 认链接：{platform, url, id?, short?, part?, reject?}
  redirectStop?(url: URL): FetchFail | null;     // 平台特有的跳转停止条件
  extract(ref: LinkRef, ctx: ProviderContext): Promise<Extraction>;   // 停下来时抛 FetchFail
  tests: ProviderTest[];          // 联网测试用例：{name, url, expect: {字段: 值 | 正则 | Number | String}}
}
type Extraction = {
  info: VideoInfo;                // id、title、description、uploader、uploader_id、timestamp、duration、width、height、
                                  // view_count、like_count、comment_count、repost_count、collect_count、tags、thumbnail、webpage_url
  media: { kind: 'progressive'; video: Track }                 // 单文件
       | { kind: 'split'; video: Track; audio: Track }         // 分轨，下载后 ffmpeg 合并
       | { kind: 'external'; bytes; probe?; download(dir) };   // 交给 yt-dlp
  cover?: Source; subtitles: Subtitle[];                       // Track／Source 带 urls（按顺序试）和下载要的请求头
  allowDownload: boolean | null; method?: string; extractor?: string;
};
```

`match` 认不出的平台返回 `null`；认出来但不用联网就知道不行的（抖音图文、B 站番剧、YouTube 播放列表）带 `reject`。`extract` 只解析、不下载（YouTube 的 `download` 是延后执行的函数）；时长和大小检查、下载、封面、字幕、ffprobe、meta 都由 `run.ts` 统一做。

### 四个平台

| 平台 | 认哪些链接 | 怎么取 |
| --- | --- | --- |
| 抖音 | `v.douyin.com`（短链）、`douyin.com/video/<id>`、带 `modal_id=` 的地址、`iesdouyin.com/share/video/<id>`；`/note/` 图文直接 `not_video` | 浏览器匿名打开 `douyin.com/video/<id>`，截获页面自己请求的 `/aweme/v1/web/aweme/detail/`（页面打开后最多等 25 秒；正常访问也会加载 verifycenter 的 SDK，不算验证，只有去要验证码题目才算）。`bit_rate` 里选分辨率最高的 h264（跳过 h265、bytevc1），带 `Referer` 下载。字幕取法同 yt-dlp：`interaction_stickers` 的自动字幕 → `video.cla_info` → `video.subtitleInfos`。`video_control.allow_download` 决定给客户的话是“保存本地”还是“录屏” |
| 小红书 | `xhslink.com`／`.cn`（短链）、`xiaohongshu.com/explore/<id>`、`/discovery/item/<id>`、`rednote.com`（换成 `www.xiaohongshu.com`） | 固定 iPhone Safari UA，Node `fetch` 请求一次长链接（不跟随）。302 到登录页 → `login_required`；验证页、`/404/sec_…?source=xhs_sec_server`、461／471 → `captcha`；`/404…`（当前笔记暂时无法浏览）→ `expired_or_private`。`__INITIAL_STATE__` 里取笔记，`type` 不是 `video` → `not_video`；`stream.h264` 选分辨率最高的。页面解析不了（`parse_changed`）且装了 yt-dlp：用 yt-dlp 跑同一条长链接（`method: xhs-ytdlp-fallback`） |
| B 站 | `b23.tv`（短链）、`bilibili.com/video/<BV 或 av>`（`?p=` 分 P）；番剧、课程 → 2；空间页 → 3 | 固定桌面 UA 请求视频页（补斜杠的同域名跳转放行一次，412 → `captcha`），读 `__INITIAL_STATE__`（元数据；`error.trueCode` -403 要登录、-404 删了或地区限制；付费、充电专属 → 2）。分 P：id 加 `_pN`、标题加 `pNN 分P名`（同 yt-dlp）。页面内嵌了 `__playinfo__` 就用；没有（现在匿名访客都没有）就开浏览器打开同一页，截获页面自己请求的 `/x/player/wbi/playurl` 和带字幕列表的 `/x/player/wbi/v2`，我们不算签名。视频 avc 优先（其次 hevc、av1），同编码取分辨率、码率高的；音频取码率最高的；带 `Referer: https://www.bilibili.com/` 分轨下载后 ffmpeg 合并。playurl 返回 -10403 地区限制、87007／87008 充电、只有试看 → 停。公开 CC 字幕在页面数据或 player/v2 里有就取（中文优先），说要登录才给就不取 |
| YouTube | `youtu.be/<id>`、`youtube.com/watch?v=<id>`、`/shorts/<id>`（`m.` 也认）；播放列表、频道、`/live/` → 3 | yt-dlp 后端。每次都带 `--ignore-config --no-playlist --js-runtimes node --no-progress --socket-timeout 20 --extractor-retries 1 --proxy <VC_FETCH_PROXY 或 "">`，不带任何 cookie 参数、不配 PO Token、去掉环境里的代理变量。先 `--dump-single-json --skip-download -f <h264+aac，最高 1080p>` 读元数据（直播、预告 → 3；要会员 → 2；私密 → 2），检查时长和大小，再 `--load-info-json` 按同一份 JSON 下载（`--merge-output-format mp4 --remux-video mp4 --max-filesize <上限> --write-thumbnail --convert-thumbnails jpg`，选中的那种字幕 `--write-subs` 或 `--write-auto-subs --sub-langs <一种> --convert-subs srt`）。字幕偏好：人工中文 → 自动识别的中文原话（`*-orig`）→ 人工英文 → 自动识别的英文原话 → 自动翻译成中文的。报错归类：确认不是机器人、429 → `captcha`；年龄、会员 → `login_required`；私密、不可用、地区 → `expired_or_private`；直播 → `unsupported`；连不上 → `network`（yt-dlp 自己重试过，外面不再重试）；认不出 → `parse_changed` |

### 输出、退出码、元数据

- `--out`（相对当前目录）下 `video.mp4`、`cover.jpg`、`captions.srt`（有就有）、`meta.json`。失败时也写 `meta.json`。stdout 只有一行，就是 `meta.json` 的内容；stderr 写过程和 `<error_code>：<给客户的话>`。
- `meta.json` 键的顺序：`status`、`platform`、`source_url`；yt-dlp 对齐的 `webpage_url`、`extractor`、`id`、`title`、`description`、`uploader`、`uploader_id`、`timestamp`（秒）、`upload_date`（YYYYMMDD，按 UTC，同 yt-dlp）、`duration`（秒，下载后用 ffprobe 的值）、`width`、`height`、`view_count`、`like_count`、`comment_count`、`repost_count`、`collect_count`（我们加的）、`tags`、`thumbnail`；我们的 `files`、`fetched_at`、`method`、`reused?`、`error_code?`、`customer_message?`；最后是兼容一版的旧字段 `resolved_url`、`desc`、`author`、`published_at`、`duration_s`、`stats`。
- 退出码：0 成功；2 要客户上传（`login_required`、`captcha`、`expired_or_private`、`not_video`、`parse_changed`、`rate_limited`、`too_large`）；3 链接无效或不支持（`unsupported`，视频号、YouTube 没装 yt-dlp 也是）；4 网络错误（`network`）。
- 去重：同平台同作品编号（没有编号时按链接）之前成功过、`meta.json` 和其中 `files` 都还在，就把文件硬链接（不行就复制）到这次的 `--out`，meta 带 `reused: true`，不联网、不占名额。短链要解析一跳才知道作品：解析后发现下过也复用，名额退回。
- 限额和日志：每次调用在 `fetch` 表记一行；只有走到联网那一步的才占名额（`counted = 1`），每个工作区每天（按 `+08:00` 的日期）最多 `VC_FETCH_DAILY_LIMIT` 次，超了 `rate_limited`、不联网；查额度和占名额在同一个写事务里，并发不会超。

### 加一个平台

1. 在 `src/fetch/types.ts` 的 `PLATFORMS` 加平台名。
2. 新建 `src/fetch/providers/<平台>.ts`，实现 `Provider`：`match`（认作品链接、短链；认出来但不支持的带 `reject`）、`extract`（只经 `ctx.http`／`ctx.browser`／`ctx.ytdlp` 联网，返回 `Extraction`，停下来抛 `FetchFail`）、`extractor` 用 yt-dlp 的名字、`app`、`tests`（至少一条公开链接和期望字段）。
3. 在 `providers/index.ts` 的 `PROVIDERS` 里登记（顺序就是认链接的优先级）；要从整段文案里认出不带 `https://` 的链接，在 `links.ts` 的 `KNOWN` 加域名。
4. 夹具放 `test/fixtures/fetch/<平台>/`（真实返回裁掉无关字段，媒体地址换成 `.test` 假域名）；在 `test/fetch-providers.test.ts` 加解析测试，在 `test/fetch-core.test.ts` 的整条流程里加一条（假 fetch／浏览器）。
5. `npm test`、`npm run typecheck`，再 `npm run canary` 和 `npm run smoke:fetch -- <链接>` 真跑一次。
6. 给客户的话不够用时改 `messages.ts`；要新的错误码先改 `docs/mvp.md`。

### 真跑

```bash
npm run smoke:fetch -- <链接或分享文案> [更多链接…]   # 真联网跑 bin/vc fetch：临时工作区，打印耗时、meta 摘要、ffprobe，跑完删掉临时目录和视频
npm run canary                                    # 跑所有 provider 的联网测试用例：只校验元数据字段和流地址（取头 1 KB），不下载整片；有失败退出码 1
```

YouTube 要能访问：所在网络访问不了时用 `VC_FETCH_PROXY=<代理地址> VC_YTDLP=<yt-dlp 路径>`；yt-dlp 自己装（`pip install "yt-dlp[default]"` 或 `brew install yt-dlp`）。

## 测试

```bash
npm test            # node --test，不连外网；SDK 的 query 换成假的，素材处理和知识库用 ffmpeg 造的小文件和假的 teardown（`test/fixtures/fake-teardown.ts`，控制变量用 VC_FAKE_TEARDOWN_*，工具的环境按白名单拼）
npm run typecheck   # tsc --noEmit
npm run smoke       # 真跑一次：vc workspace init 临时工作区，走本机 Claude Code 登录发“只回复：好”。用订阅额度，别反复跑
npm run smoke -- --record   # 同上，并把 SDK 原始消息（去掉本机路径）存成 test/fixtures/sdk-smoke.json
```

`test/client.test.ts` 测本机 runner（配置和令牌文件、模型环境变量和能力、会话隔离和环境变量白名单、压缩阈值、信任列表、Host 头、托管前端、浏览器令牌和 cookie、找浏览器），`test/db.test.ts` 测库（升级、编号、多进程同时 `vc content add`、runner 和 `vc` 在另一个进程占着写锁时同时写、旧文件迁移、`usage.jsonl` 导入），`test/vc.test.ts` 测 `vc` 各子命令和决策页（真的经 `bin/vc` 子进程跑一部分，其余进程内调 `main`），`test/workbench.test.ts` 测网页工作台的接口（会话绑定和过滤、`[当前视频]` 标记往返、视频详情各字段、404），`test/fetch-core.test.ts` 测 `vc fetch` 的共用部分（链接和注册表、短链一跳和页面请求用本机假服务器、下载和分轨合并用 ffmpeg 现生成的小音视频、字幕转换、限额去重日志、四个平台的整条流程用假的 fetch／浏览器／yt-dlp、命令行），`test/fetch-providers.test.ts` 测各 provider 的解析（`test/fixtures/fetch/<平台>/` 的夹具：抖音带字幕的作品数据、小红书页面、B 站页面内嵌数据和 playurl、YouTube 的 yt-dlp JSON）、yt-dlp 报错归类、字幕选择和 canary；yt-dlp 用 `test/fixtures/bin/yt-dlp` 这个假可执行文件验证参数（没有 cookie、有 `--ignore-config`、去掉代理变量），`test/knowledge.test.ts` 测知识库流水线（假的视频 provider 和 HTTP、假的 teardown：有字幕不转写、删原视频和单张抽帧、留下的文件、`--refetch` 保留和 release、到期删除、失败信息、去重、名额、`vc knowledge` 各命令含 `set --scope`、接口和搜索、字数、客户上传补上导入不了的条目；上传文档抽文字用 `test/fixtures/docs/` 里代码生成的最小 PDF（两页文字、一页只有方块的“扫描件”）、docx、pptx 和真的 `vc extract-text`），`test/articles.test.ts` 测文章提取（`test/fixtures/articles/`：截下来的公众号文章页和中新网新闻页，自己写的登录墙、人机验证、付费墙、公众号已删除、GBK 博客）、地址规范化和 `runRead`，`test/refs.test.ts` 测发消息的引用和动作标签（校验、提示词格式、往返还原、`GET /api/intents`、内置做法说明不出现在事件和接口里），`test/styles.test.ts` 测风格（`vc-render` 用 `test/fixtures/bin/vc-render` 这个假脚本放在 PATH 前面：记下参数，`--check-style` 遇到带 `bad` 字段的 JSON 失败，`--preview` 写一个小 jpg），`test/theme.test.ts` 测 `vc theme`、`/api/themes`、`/api/fonts` 和 `content.mode`，`test/studio.test.ts` 测视频工作台（起关、复用、最多 2 个、桥接令牌和跨域、seek 长轮询、画面引用的改前改后帧和 compare 事件、存版本、失败不影响对话）和切模式（切到专家后台展开、`studio` 从 `preparing` 到 `ready`、展开失败、有工程切回快速 409、`vc content set --mode fast` 一样拦）：这两个用 `test/fixtures/kit/` 里的假 `vc-render`（一小块风格 schema，`--check-style` 按它校验、报错格式照真的）和假 `vc-studio`（`new` 按 props 写 `project.json`，`VC_FAKE_STUDIO_NEW_GATE` 指的文件出现前一直等；`open` 真起一个 HTTP 服务、第一行打 `{url, port}`），软链进临时 bin 放在 PATH 最前，调用记到 `VC_FAKE_KIT_LOG`。`test/fixtures/sdk-turn.json` 是按 SDK 类型写的一轮完整消息（工具、子代理、decision、result），`sdk-smoke.json` 是冒烟时录下的真实消息，`feishu-session.jsonl` 是会话文件夹具。
