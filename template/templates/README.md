# 模板使用说明

按需复制，不预建空文件。IP 定位放 `operations/ips/<IP>.md`，风格模板说明经 `vc style add` 存进 `operations/styles/`，其余是一条视频的成果文件，放 `operations/contents/<CNT>/`（目录由 `vc content add` 建好）。编号都由 `vc` 分配，不手编。模板里的 null 和“待填写”表示未知，不能改成猜测值。

| 用途 | 模板 | 放在 |
| --- | --- | --- |
| IP 定位 | [ip.md](ip.md) | `operations/ips/IP-XXXX.md` |
| 选题说明（专家模式） | [brief.md](brief.md) | `operations/contents/CNT-XXXX/brief.md` |
| 脚本 | [script.md](script.md) | `operations/contents/CNT-XXXX/script.md` |
| 成片说明 | [final.md](final.md) | `operations/contents/CNT-XXXX/final.md` |
| 风格模板说明 | [style.md](style.md) | 由 `vc style add --doc` 存成 `operations/styles/STY-XXXX.md` |

选题对比 `topics.md`、录制指引 `recording-guide.md`、对标拆解 `teardown.md` 的写法在对应的 Skill 里。成果文件可以原地改：要客户拍板时用 `vc decide open` 把当时的全文抄进决策页，确认过的版本在那里，规则见 [AGENTS.md](../AGENTS.md) 的“档案”。
