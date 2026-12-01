# 上游 Skill 来源

下面这些 Skill 原样复制自上游，不在本项目里改。要更新就从上游重新复制整个目录，并改这张表；项目自己的约定写在 `AGENTS.md` 和 `short-video-sop`，不改进上游文件。

| Skill | 上游 | 版本 | 复制自本机 | 许可 |
| --- | --- | --- | --- | --- |
| `remotion-best-practices`（路由；`remotion-captions`、`remotion-create`、`remotion-docs`、`remotion-interactivity`、`remotion-maps`、`remotion-markup`、`remotion-multimedia`、`remotion-render`、`remotion-saas`、`remotion-studio`、`remotion-upgrade` 以 `REFERENCE.md` 嵌在它的同名子目录里） | remotion-dev/skills | 4.0.534（`remotion-best-practices/SKILL.md` 的 version） | `~/.claude/skills/remotion-*`，2026-10-10 安装 | 上游未附许可文件 |
| `humanizer-zh` | op7418/Humanizer-zh | 见其 `UPSTREAM.md` | fde 项目 `.agents/skills/` | MIT |

复制日期 2026-10-26。Remotion 的 Skill 在用户级目录也装着时，Claude Code 里会同时出现两份，用项目这一份，版本以这张表为准。

上游另外把 `remotion-captions` 等 11 个子 Skill 各作为独立目录发布，内容和 `remotion-best-practices` 里嵌着的那份相同（只有相互链接的写法不同）。工作区（2026-11-03 起）只带 `remotion-best-practices` 一个目录，项目文件要指某一份时写嵌套路径，如 `remotion-best-practices/remotion-captions/REFERENCE.md`；以后更新同样只复制 `remotion-best-practices` 整个目录。

工作区（2026-11-02 起）不带 HyperFrames（`hyperframes`、`hyperframes-*`）和 `media-use` 这几个上游 Skill（heygen-com/hyperframes 0.8.41），以后要加回来，同样从上游原样复制整个目录，再补回这张表。

改写进项目 Skill 的上游内容（2026-10-27；不是原样复制，要更新时对照上游重新改写）：

| 用在哪里 | 上游 | 版本 | 怎么用的 | 许可 |
| --- | --- | --- | --- | --- |
| `video-edit` 的口播粗剪、`video-edit/references/talking-cut-rules.md` | Agentchengfeng/chengfeng-videocut-skills 的 `chengfeng-cut`（SKILL.md、`references/semantic-deletion.md`、`lessons.md`） | Plugin 0.10.11（内容提交 d4580d8a0cef4fa34558b068945575d03e4c63ee，取自 main a33b43e08c34fa8beeb5e78498e852f4e80975a5） | 删词判据、判例和修字规则压缩改写；去掉云端转写、Codex 内置浏览器、检查更新和报 Bug 步骤；2026-11-03 起不用成峰剪辑工具本身（账本、口播 Studio、常驻服务），只留判据，删词决定写进 `cuts.json` 由 `vc cut` 出片 | Apache-2.0，`LICENSE`、`NOTICE.md` 原样放在 `video-edit/references/chengfeng-videocut/` |
| `video-edit/references/chengfeng-videocut/ai-term-dictionary.md` | 同上，`plugins/chengfeng-videocut/references/ai-term-dictionary.md` | 同上 | 原样复制，作修字词典 | 同上 |

项目自有的 Skill：`short-video-sop`、`video-*`（从 fde 抽出并泛化；`video-edit` 的删词判据改写自成峰剪辑的剪口播 Skill，见上表）。fde 原有的 `social-trend-radar`（趋势研究）首版就拿掉了；2026-11-03 又拿掉了 AI 实测类的 `video-ai-test-design`、`video-production-plan`、`video-storyboard`，`video-brief` 并进了 `video-topic` 的“专家模式写选题说明”。
