# CLAUDE.md

项目约定只维护在 AGENTS.md 一处：

@AGENTS.md

Claude Code 补充：项目 Skill 通过 `.claude/skills/` 下的符号链接指向 `.agents/skills/`。`.claude/settings.json` 只配了放行清单（`vc`、ffmpeg、ffprobe、`vc-render`、`vc-studio`、联网搜索和读网页）和压缩上下文后补状态的 hook，记录靠 `vc` 命令和你自己收尾（见 AGENTS.md 的“档案”和“收尾”）。需要并行时用 Agent 工具，同一批在一条消息里一起派出；派不派、派几个、用什么类型由模型按任务判断。
