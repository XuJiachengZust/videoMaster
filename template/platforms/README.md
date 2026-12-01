# 平台规则

做视频时按目标平台加载的规则。每个文件开头是“制作时先照这几条”，后面是分项规格、合规要求和来源表；每条标了出处编号和可信度：

- **官方**：平台规则、帮助中心、官方公告原文。
- **官方·摘要**：只读到搜索摘要，没核对原页面。
- **第三方，待核验**：只当参考，不写成平台规定，也不当脚本主张的依据。
- **经验**：行业常见做法，没有出处。

| 文件 | 平台 |
| --- | --- |
| [douyin.md](douyin.md) | 抖音 |
| [xiaohongshu.md](xiaohongshu.md) | 小红书 |
| [shipinhao.md](shipinhao.md) | 视频号 |
| [common.md](common.md) | 跨平台的法规要求（AI 生成内容标识、广告、肖像与版权） |

## 怎么生效

- 这条内容发哪个平台记在客户库里（`vc content add --platform douyin`，或 `vc content set <CNT> --platform`），值是这里的文件名。
- 工作台顶栏选的目标平台，会附在每条工作台来的输入前面；内容上记了的以内容为准。
- short-video-sop 要求做选题、脚本、录制指引、剪辑和封面前先读对应文件。

## 更新

平台规则会变。发现过时就改对应条目和来源表，更新 front matter 的 `checked` 日期；新增平台照现有文件的格式写，front matter 要有 `type: "platform"` 和 `name`。
