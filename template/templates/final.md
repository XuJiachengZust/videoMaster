# CNT-XXXX · 成片说明

放在 `operations/contents/CNT-XXXX/final.md`，第一次剪辑前建，每出一版成片就更新。请客户确认成片时，和成片、封面一起放进决策快照（`vc decide open --kind 成片`）；确认过的那版留在决策页里，这里之后可以接着改。

## 这一版

- 成片：`data/media/CNT-XXXX/final/成片-vNNN.mp4`
- 封面：`data/media/CNT-XXXX/final/封面-vNNN.jpg`
- 时长：待填写；画面 1080×1920、30fps
- 风格：待填写（`vc style resolve` 的结果和来源：内容、IP 还是缺省；改过主题的写 `vc theme show` 里改了哪些）
- 模式：快速模式（`vc-render` 出片）／专家模式（工程 `data/media/CNT-XXXX/studio/`，`vc-studio render` 出片对应的版本）
- 封面 1080×1920，文字在抖音裁成 3:4 的范围内：待查
- 渲染命令和日期：待填写
- 剪辑环境检查（`vc doctor edit CNT-XXXX` 的日期、关键版本和缺口）：待填写

成片、封面改版另存下一个版本号，不覆盖：决策页只记了它们的路径和指纹，覆盖了就找不回客户看过的那版。路径写成反引号，不写成 Markdown 链接。

## 标题文案

- 标题：待填写
- 封面大字：待填写
- 发布文案：待填写
- 话题：待填写

## 依据

- 脚本：确认它的决策编号 DEC-XXXX
- 粗剪：`data/media/CNT-XXXX/edit/cut/edit-list.json`；删了什么：待填写
- 包装参数：`data/media/CNT-XXXX/edit/props.json`（专家模式写工程目录和 `vc-studio versions` 里的版本）
- 用到的素材与授权：客户上传的写上传路径；第三方素材写来源和授权依据

## 自查

- 抽帧：看了哪几帧，发现和处理了什么
- 字幕与口播一致、名字和数字写对：待查
- 标题、字幕、插图在安全区里，手机上看得清（按 `platforms/<平台>.md`）：待查
- 事实与主张和确认过的脚本一致：待查
- 声音：未经人耳试听（有人听过再改写）
