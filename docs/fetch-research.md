# 对标视频链接导入：调研结论

2026-10-28 调研。结论：只做抖音、小红书，自己写 `vc fetch`（接口见 `docs/mvp.md`）；视频号和其他平台请客户上传；不托管客户的平台账号登录状态。标注：【测】实测，【源】看源码或文档，【推】推测。

## 边界

只走平台给普通访客开的公开网页；网页要求登录、出验证码或拒绝访问就停下，改请客户上传。

| 做法 | 判断 |
| --- | --- |
| 跟随短链一跳、请求公开网页、读页面里嵌的数据、下载平台给播放器的那条流 | 可以 |
| 无头浏览器以匿名访客打开公开网页，让平台自己的脚本跑完，读页面自己收到的数据 | 可以（平台协议禁止“自动化程序接入”，所有自动化方案都绕不开这条） |
| 小红书固定用一个手机浏览器 UA 请求分享页 | 可以；被拦后不换 UA、不换 IP 重试 |
| 调公开页背后不设防的内部接口（如抖音 `iesdouyin.com/web/api/v2/aweme/slidesinfo/`） | 不做：手机分享页本身已不给网页访客播放，这个接口是后门 |
| 去水印（如把 `playwm` 改成 `play`） | 不做 |
| 任何 cookie（登录 cookie、游客身份池、从浏览器读取） | 不做 |
| 逆向签名（a_bogus、X-Bogus、msToken、X-s/X-t）、伪装 TLS 指纹、轮换代理 IP、打码或解滑块 | 不做：属于“避开或者破坏技术管理措施” |
| 微信客户端中间人抓包、解密视频号加密流、借用其他产品的登录接口 | 不做 |
| 批量抓主页、搜索结果、评论 | 不做 |

## 现成开源项目为什么不用

| 项目 | 问题 |
| --- | --- |
| yt-dlp（Unlicense） | 抖音不带 cookie 返回 403【测】；小红书短链跳到登录页，长链接能下但没有作者昵称和发布时间【测】，解析模块的 issue 长期没人修 |
| JoeanAmier/TikTokDownloader、XHS-Downloader（GPL-3.0） | 自带签名生成和指纹伪装，失败时要 cookie【源】 |
| Evil0ctal/Douyin_TikTok_Download_API（Apache-2.0） | 游客身份池轮换加签名【源】；部署要 PostgreSQL、Redis、浏览器 3 个服务 |
| NanmiCoder/MediaCrawler | 许可证禁止商用，要登录 |
| wujunwei928/parse-video(-py)（MIT） | 抖音走 slidesinfo 后门【源】；小红书被跳到登录页【测】 |
| imputnet/cobalt | 2026-03-30 删掉了小红书支持（“不登录已经看不了笔记”） |
| 视频号工具（wx_channels_download、res-downloader、wx_channel 等） | 都要登录着的微信客户端加抓包解密；部分许可证禁止拿它的功能收费；wx_channels_download 有根证书私钥被公开的报告（#586） |

## 我们的做法

| 平台 | 做法 | 实测 |
| --- | --- | --- |
| 抖音 | 无头浏览器匿名打开 `www.douyin.com/video/<id>`，截获页面自己请求的 `/aweme/v1/web/aweme/detail/`，选最高分辨率的 h264，带 `Referer: https://www.douyin.com/` 下载 | 7.5 秒拿到 1080×1920 h264 66 秒视频和完整元数据，只有无感验证，没出滑块【测】 |
| 小红书 | 固定 iPhone UA 请求一次带 `xsec_token` 的长链接，解析 `window.__INITIAL_STATE__` | curl、Python、Node 都成功，元数据完整【测】；没有 `xsec_token` 会跳到 404；无头浏览器会被风控（“IP 存在风险”或滑块）【测】 |
| 视频号 | 不下载 | 不登录时公开预览页只给文案、作者、日期、互动数和封面，没有视频地址【测】 |

## 风险

- **失效频率高**：预计每 1～3 个月要修一次（抖音分享页 2026-08 撤掉内嵌数据、小红书桌面网页 2026-03 起要登录）。“请客户上传”是正式流程，不只是兜底。上线后每天用两三条固定公开链接巡检。
- **服务器 IP**：以上都在本机办公网络测的，机房 IP 更容易被标成风险 IP【推】，上线前要在真实服务器上复测；出滑块就只能停。
- **平台协议**：抖音、小红书的用户协议都禁止自动化程序获取内容，主要后果是封禁或民事纠纷。降低风险：只在客户主动贴链接时单条导入，不批量、不对外提供下载、不去水印、不改文件、不重新发布，每个工作区每天限 20 次。
- **法律**：2025 年修订的反不正当竞争法第 13 条禁止“避开或者破坏技术管理措施”获取他人数据，是上面红线的主要依据；2023 年小红书爬虫刑案中“突破前端验证防护”是定罪事实之一。福建高院 2026-04 典型案例认定逐个下载、保留平台标识、不破坏原信息、对平台无实质妨碍的不构成不正当竞争。建议请法务看一下。
- **著作权**：原视频只当分析材料，拆完模板就删，成片不用任何原素材；用户协议里让客户确认只用于对标学习。

## 不托管登录状态的原因

托管客户的抖音、小红书登录能提高导入成功率，但解决不了视频号，还会带来：客户主号被风控限流或封号、机房 IP 异地登录要反复验证、登录状态几天到几周就过期、我们要承担凭证安全和《个人信息保护法》义务、容器里的数字员工能读到凭证。客户自己账号的数据和发布走抖音开放平台的官方 OAuth 授权（2026-11-04 定，见 `docs/positioning.md`“抖音账号授权”）。

## B 站和 YouTube（2026-10-29 加）

- **B 站**：yt-dlp 取播放地址走 `api.bilibili.com/x/player/wbi/playurl`，自己计算 WBI 签名【源】。我们按边界不自己算签名：先读视频页内嵌的 `window.__playinfo__` 和 `window.__INITIAL_STATE__`；没有内嵌时用无头浏览器打开页面，读页面自己（由它自己的脚本签名）请求回来的播放地址。不登录时清晰度有上限，对拆模板够用；需要登录或大会员的视频、番剧、付费内容一律请客户上传。下载带 `Referer: https://www.bilibili.com/`，视频和音频分轨，用 ffmpeg 合并。
- **YouTube**：自己写解析不现实，用 yt-dlp（公有领域许可，可商用）当后端。yt-dlp 会用 JS 运行时执行 YouTube 播放器自己的脚本来求解播放地址里的参数，这和浏览器打开页面时做的事一样，我们按“让平台自己的脚本跑完”的原则视为可以；但不带 cookie、不配 PO Token、不用浏览器指纹伪装、不换 IP，遇到“登录以确认你不是机器人”就停下请客户上传。播放器参数求解在美国有过 DMCA 反规避的争议（2020 年 youtube-dl 被下架后恢复），建议法务一并看。**网络**：中国大陆的服务器访问不了 YouTube，用未经批准的跨境通道有合规问题；YouTube 导入只在服务器所在网络本来就能访问时可用，访问不了按网络错误请客户上传。

## 来源

- yt-dlp：https://github.com/yt-dlp/yt-dlp （issue #9667、#16803、#15572、#16519）
- TikTokDownloader：https://github.com/JoeanAmier/TikTokDownloader ；XHS-Downloader：https://github.com/JoeanAmier/XHS-Downloader
- Douyin_TikTok_Download_API：https://github.com/Evil0ctal/Douyin_TikTok_Download_API
- MediaCrawler：https://github.com/NanmiCoder/MediaCrawler
- parse-video：https://github.com/wujunwei928/parse-video ；parse-video-py：https://github.com/wujunwei928/parse-video-py
- cobalt 删除小红书的提交：https://github.com/imputnet/cobalt/commit/f2466baed654769f96f1899d7c886314d1a253b5
- wx_channels_download：https://github.com/ltaoo/wx_channels_download ；res-downloader：https://github.com/putyy/res-downloader
- 抖音用户服务协议：https://www.douyin.com/draft/douyin_agreement/douyin_agreement_user.html
- 小红书用户服务协议（2025-12-08 版镜像）：https://www.elawcn.com/agreement/2026/0301/1751.html
- 反不正当竞争法 2025 年修订版：https://scjgj.sh.gov.cn/1582/20251014/2c984a7299dbc4280199e13cb8d71716.html
- 福建高院小红书爬虫案：http://fj.news.cn/20260424/93e71786d4b9436cb93a8383c8ebdba4/c.html
- 小红书爬虫刑案：https://www.secrss.com/articles/72097
