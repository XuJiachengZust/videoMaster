# video-core

在自己电脑上做短视频的工作台：打开本机网页，和数字员工对话，从素材库到脚本、方案，再到成片；也可以一句话直接出片。数字员工底层是 Claude Agent SDK，用你本机 Claude Code 的登录，或者任何 Anthropic 兼容接口。

没有账号、登录、订阅和服务端，数据都留在你选的工作区文件夹里。

## 核心流程

1. **素材库**：把资料拖进网页（文档、图片、旧视频、录音），或者贴抖音、小红书、B 站、YouTube、公众号文章的链接。工作台在后台转写、抽字幕、抽帧、提取正文，都进知识库。
2. **对话出脚本或方案**：围绕素材库和你的想法聊，数字员工给选题、口播稿、录制指引；要你拍板的地方在对话里出一张卡。
3. **出片**：
   - 真人口播：上传录好的口播，数字员工粗剪（删口误、重复、停顿）、配字幕和包装，渲染成片和封面。
   - 不出镜的片子（原文摘录卡、数据卡片）：对话直接出片。
   - 每条视频可以切到“专家模式”：把包装展开成这条视频自己的 Remotion 工程，在网页里嵌着的 Studio 逐帧看、点着画面说改哪里。

## 快速开始

需要：

- macOS 或 Linux，Node 23.6 以上（建议 24）
- 能用的 Claude Code 登录（装好 [Claude Code](https://docs.anthropic.com/claude-code) 并 `claude` 登录过），或者一个 Anthropic 兼容接口（见下面“换模型”）
- ffmpeg、ffprobe：`brew install ffmpeg`
- 转写（口播粗剪、素材转写要用）：`brew install whisper-cpp`，再下载模型 [ggml-large-v3-turbo-q5_0.bin](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-large-v3-turbo-q5_0.bin)，用环境变量 `TEARDOWN_WHISPER_MODEL` 指向它（或放进工作区的 `data/media/whisper-models/`）
- 可选：`yt-dlp`（导入 YouTube 链接）

```bash
git clone <仓库地址> video-core && cd video-core
npm run setup                      # 装 runner、网页、Remotion 底座的依赖，构建网页，下载字体库
npm start -- ~/视频工作区            # 目录不存在会新建；打印本机链接并打开浏览器
```

终端里打印的链接形如 `http://127.0.0.1:18787/?token=…`，只在本机能打开；令牌存在工作区的 `.video-core/web-token`，重启后链接照旧能用。`Ctrl-C` 停。

检查环境：在工作区里跑 `apps/runner/bin/vc doctor`（或者直接在网页里让数字员工检查）。

### 换模型

不设时用本机 Claude Code 的登录。要用别的 Anthropic 兼容接口，启动前设：

```bash
export VC_MODEL_BASE_URL=https://api.example.com/anthropic   # 空是官方 Claude
export VC_MODEL_API_KEY=sk-...
export VC_MODEL_NAME=<模型名>
export VC_MODEL_VISION=0        # 模型看不了图就设 0（第三方接口缺省 0）
export VC_MODEL_WEB_SEARCH=0    # 接口没有联网搜索就设 0（第三方接口缺省 0）
```

其余环境变量见 [apps/runner/README.md](apps/runner/README.md)。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/runner/` | 本机服务：Agent SDK 会话、素材库和知识库流水线、`vc` 命令和工具（转写、粗剪、主题……）；托管网页 |
| `apps/web/` | 网页工作台（React + Vite）：对话、素材库、视频面板、决策卡、视频工作台 |
| `packages/remotion-kit/` | Remotion 底座：风格和主题、字体库、片型和元件；`vc-render`（快速模式出片）、`vc-studio`（专家模式工程） |
| `template/` | 工作区模板：给数字员工看的规则（`AGENTS.md`）和短视频 Skill |
| `docs/` | 接口和设计说明：`mvp.md`（各部分接口）、`fetch-research.md`（链接导入的边界） |

开发约定和测试命令见 [CLAUDE.md](CLAUDE.md)。

## 许可和第三方

- 本仓库自己的代码：[Apache License 2.0](LICENSE)，允许商用、修改和再分发，要保留许可和版权声明、注明改动。
- [Remotion](https://www.remotion.dev/license) 不是开源许可：个人、非营利和 3 人以下的公司免费，更大的营利公司要买公司授权。用本项目出片就是在用 Remotion，请按它的条款办。
- 字体库是 OFL 字体，授权在 `packages/remotion-kit/fonts/licenses/`。
- 口播删词判据改写自[成峰剪辑](https://github.com/Agentchengfeng/chengfeng-videocut)（Apache-2.0）；`humanizer-zh`（MIT）、`remotion-best-practices` 原样复制，来源见 `template/.agents/skills/UPSTREAM.md`。

生成的内容一律不加 AI 标识；工具或平台自动加的标识不删、不改，发布时是否在平台声明由你决定，规则见工作区 `AGENTS.md`。
