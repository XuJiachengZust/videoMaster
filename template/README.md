# video-core · 短视频协作核心

客户与 AI 协作做短视频的工作区：轻量的客户库加决策页记录 IP、账号、视频和客户拍板的事，以及从找主题、对标拆解到剪辑出片的一套短视频 Skill。从 fde 项目（提交 5d702c7）抽出，不带 fde 的 IP、内容和研究数据。

协作规则见 [AGENTS.md](AGENTS.md)，档案从 [运营档案](operations/index.md) 进入。

## 组成

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| 客户库 | `.video-core/vc.db`，用 `vc` 命令读写 | IP、账号、视频内容（阶段、状态、下一步）和决策；编号由库分配 |
| 决策页 | `operations/contents/CNT-XXXX/decisions/DEC-XXXX.md` | 一次需要客户拍板的事一页：问题和选项、当时成果的快照、客户的回答；由 `vc decide` 写 |
| 成果文件 | `operations/ips/`、`operations/contents/CNT-XXXX/` | IP 定位、选题、脚本、录制指引、成片说明等，可以原地改 |
| 知识库 | `vc knowledge`，链接导入的在 `data/media/_knowledge/` | 客户上传的文件、贴来的平台视频和网页文章，导入一次，找选题、写稿、拆模板都从这里取；对标视频只留文字和图 |
| 动画风格和主题 | `vc style`、`vc theme`，客户的模板在 `operations/styles/` | 内置四种（简洁口播、知识卡片、综艺花字、商务稳重）加客户拿对标视频拆出来的模板；每个 IP 一个默认风格，成片按它包装；字体（仓库自带的字体库）、配色、字号用 `vc theme` 一处改 |
| 规则 | `AGENTS.md`、`CLAUDE.md` | 确认边界、入口和模式、记录约定 |
| 模板 | `templates/` | IP 定位、选题说明、脚本、成片说明、风格模板说明 |
| 短视频 Skill | `.agents/skills/`，`.claude/skills/` 下为符号链接 | `short-video-sop` 总流程，`video-topic`（含专家模式的选题说明）、`video-script`、`video-recording-guide`、`video-edit`、`video-teardown`、`video-template` 分阶段；`humanizer-zh` 中文去模板腔（上游原样） |
| 并行 | `short-video-sop` 的“并行”一节 | 阶段内独立、耗时的工作由模型运行时决定是否派子代理并行；写记录和请用户拍板只在主会话 |
| 工具 | `vc` 子命令：`vc voiceover`、`vc teardown`、`vc cut`、`vc extract-text`、`vc theme` | 口播字数与时长；切镜、联系表、转写；口播粗剪和字幕；抽出 Word、PPT 里的文字；字体库和主题 |
| 出片 | `vc-render`（快速模式）、`vc-studio`（专家模式） | 模式按视频（缺省快速模式，客户在工作台的视频面板里切到专家模式）：快速模式按包装参数出成片和封面，不写代码；专家模式的视频到剪辑时在 `data/media/CNT-XXXX/studio/` 建工程，工作台里的视频工作台嵌着它的 Studio |
| 环境检查 | `vc doctor` | 按环节（拆解、剪辑）查要用的程序和转写模型；`edit CNT-XXXX` 再查这条内容 |
| 上游 Skill | `.agents/skills/UPSTREAM.md` | Remotion 4.0.534（只带 `remotion-best-practices`，11 个子 Skill 嵌在里面）、humanizer-zh，原样保留；不带 HyperFrames 和 media-use |

## 环境

要用的程序：`vc`、`vc-render`、`vc-studio` 在 video-core 仓库里（工作台启动时加进 PATH），ffmpeg、ffprobe、转写（whisper-cli 和模型）由用户在本机准备，工作区不依赖 Python 和 git。各环节用什么写在 [AGENTS.md](AGENTS.md) 的“环境”一节，`vc doctor` 逐项检查。工作区里没有 Node 依赖：Remotion 底座（连同字体库、元件、渲染用的浏览器）在 video-core 仓库里、所有视频共用，每条视频都不装依赖、不跑 npm。每条内容第一次剪辑前要跑 `vc doctor edit CNT-XXXX`。

转写模型用 `TEARDOWN_WHISPER_MODEL` 指过去或放进 `data/media/whisper-models/`，`vc doctor teardown` 检查。确认过的版本在决策页的快照里，不靠 git；备份就是整个工作区文件夹（`operations/`、`.video-core/`、`data/` 都在里面），换电脑时整个复制过去。

## 开始

```bash
vc doctor                                  # 看环境
vc content list                            # 看各条视频做到哪了
```

对 AI 说“帮我想想下条拍什么”“按 SOP 做下一条视频”或“拆一下这个视频”，由 `short-video-sop` 路由到各阶段；第一次用时它会先建 IP 和第一条内容（见 [AGENTS.md](AGENTS.md) 的“建 IP、账号和内容”）。

## 没有带过来的

- fde 的运营档案（IP、账号、内容、研究、实验）和 `data/`、`reports/` 下的证据、Remotion 工程与历史报告。各 Skill 的成品范例摘了几份放在 `.agents/skills/short-video-sop/references/examples/`，只作格式参考。
- fde 的迁移文档、Git 远端和旧结构（`brief.md` + `versions/`）的兼容说明。
- fde 的趋势研究（`social-trend-radar` Skill 和它的采集入库脚本）：首版就拿掉了，找主题用知识库和联网搜索。
- fde 的 AI 实测类 Skill（`video-ai-test-design`、`video-production-plan`、`video-storyboard`）和单独的 `video-brief`：2026-11-03 拿掉，选题说明并进 `video-topic`。
- OpenCLI 1.8.8 和 opencli-browser、opencli-adapter-author 两个 Skill：fde 里浏览器扩展从没连通，没有一条样本是它采到的。
- fde 会话里读过的 gongzhuang-xhs 项目 Skill（`video-edit`、`footage-log`、`xhs-*`）：属于小红书工装项目，原路径也已不存在。
