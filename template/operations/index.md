# 运营档案

IP、账号、视频内容、风格模板和决策记在客户库 `.video-core/vc.db`，用 `vc` 命令看和改（`vc ip list`、`vc content list`、`vc style list`、`vc decide list`）；这里只放长文：

| 目录 | 放什么 |
| --- | --- |
| `ips/` | IP 定位说明 `IP-XXXX.md` |
| `contents/CNT-XXXX/` | 这条视频的成果文件（选题、脚本、录制指引、成片说明等），由 `vc content add` 建 |
| `contents/CNT-XXXX/decisions/` | 决策页 `DEC-XXXX.md`：发起时抄下当时的成果，客户回答后不再改 |
| `decisions/` | 不挂在某条视频上的决策页（如选动画风格） |
| `styles/` | 客户拿对标视频拆出来的风格模板：`STY-XXXX.json`（包装参数）和 `STY-XXXX.md`（模板说明），由 `vc style add` 存 |

只管自有 IP 的内容生产，不建客户线索、合同和付费交付档案。规则见 [AGENTS.md](../AGENTS.md) 的“档案”，模板见 [templates](../templates/README.md)。
