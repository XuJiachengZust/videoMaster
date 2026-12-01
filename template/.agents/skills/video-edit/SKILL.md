---
name: video-edit
description: 剪辑阶段：口播原片粗剪；快速模式写包装参数用 vc-render 出成片和封面，专家模式建 vc-studio 工程、在工程里改和出片；用 vc theme 换字体配色，自查后请客户确认成片。
---

# 剪辑修改

剪辑阶段的动手修改：把口播原素材粗剪成 A-roll，写包装参数出成片。成片都要客户确认，做法见“快速模式”第 9 步，专家模式同样。

| 场合 | 用哪一节 |
| --- | --- |
| 快速模式的视频（`vc content show` 的 `mode` 是 `fast`） | “快速模式：自动粗剪到成片”，用 `vc-render` 出片 |
| 专家模式的视频（`mode` 是 `expert`） | “专家模式：删词给客户看，建工程出片”，用 `vc-studio render` 出片 |
| 快速模式下客户要亲自看删了哪些词 | “专家模式”的第 1–4 步，再回到快速模式第 6 步 |
| 只换字体、配色、字号 | “改主题” |
| 快速模式的视频，客户要的效果参数里没有 | “快速模式做不到时” |
| 已经有专家工程，或输入里有 `引用：画面` | 先读 [references/remotion-project.md](references/remotion-project.md) |

## 共通

- 先 `vc content show <CNT>` 看 `mode`（模式由客户在视频面板里切，你不改）。`fast`（快速模式，缺省）：照“快速模式”写参数、用 `vc-render` 出片，只写参数、调命令，不写 Remotion 代码、不建工程。`expert`（专家模式）：粗剪时删词表给客户看，包装先照快速模式写好 `props.json`，再展开成这条视频的工程，之后改动和出片都在工程里做（“专家模式”和 [references/remotion-project.md](references/remotion-project.md)），有了工程就不再改 `props.json`、不用 `vc-render` 出片。
- Remotion 底座在 video-core 仓库里：不跑 npm、npx，不装包、不下字体和浏览器（AGENTS.md“环境”）。
- 只改用户说的那一处；用户没说的属性、元素、场景、句子都不动。
- 改完用一句话说改了什么：专家模式说哪个文件哪一行、哪几处删词，从什么改成什么；快速模式按 AGENTS.md 的说话方式，只说片子哪里变了。说话方式按输入标记（终端里都按快速模式）。

## 快速模式：自动粗剪到成片

不等人工复核：按删词判据自己定删哪些，`vc cut plan` 建粗剪任务，出粗剪片和字幕，写包装参数，`vc-render` 出成片和封面，抽帧自查后请客户确认成片。开始剪时 `vc content set CNT-XXXX --stage 剪辑 --status 进行中 --next "剪辑和出片"`。为什么能免复核：快速模式的客户只看成片，不会去看删词账本；把关放在判据从严（拿不准的不删）、通读删后全文和成片确认三处。

目录都在 `data/media/CNT-XXXX/` 下：

| 路径 | 放什么 |
| --- | --- |
| `uploads/` | 客户传来的口播原片和材料；逐词稿在原片旁边的 `<文件名>.work/words.json` |
| `edit/cut/` | 粗剪任务：`cuts.json`（你写的删词决定），plan 写的 `project.json`、`transcript.json`、`cut-selection.json`、`edit-list.json`，粗剪片 `a-roll.mp4`，字幕 `captions.json` |
| `edit/assets/` | 要插进片子的客户材料，从 `uploads/` 复制过来 |
| `edit/props.json` | 包装参数，`vc-render` 读 |
| `studio/` | 专家模式的工程（`vc-studio new` 建，见“专家模式”），快速模式的视频没有 |
| `final/` | `成片-vNNN.mp4`、`封面-vNNN.jpg`；自查抽的帧放 `final/check-vNNN/` |

1. **查环境，备好逐词稿。** 这条内容第一次剪先跑 `vc doctor edit CNT-XXXX`，有“缺失”先按提示补；照 `templates/final.md` 建 `operations/contents/CNT-XXXX/final.md`，把检查日期、关键版本和缺口写进“这一版”。没有 `words.json` 就转写：`vc teardown <原片> --out <原片>.work --transcribe-only`。客户分几个文件录的，按段号顺序先拼成一个再转写；宽 W、高 H 取第一个文件的（`ffprobe` 看），两个文件时：

   ```bash
   ffmpeg -i 1.mp4 -i 2.mp4 -filter_complex "[0:v]scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:-1:-1,setsar=1,fps=30[v0];[1:v]scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:-1:-1,setsar=1,fps=30[v1];[0:a]aresample=48000[a0];[1:a]aresample=48000[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]" -map "[v]" -map "[a]" -c:v libx264 -crf 18 -c:a aac -b:a 192k data/media/CNT-XXXX/edit/cut/source-joined.mp4
   ```

2. **对照脚本查漏段。** 按时间顺序读逐词稿，和确认过的脚本（最近一次确认脚本的决策页里的快照，不是之后又改过的 `script.md`）逐段对：每段至少有一遍完整说出来。缺段，或关键数字、名字说错了又没重说的，停下来请客户补录那一段（说清第几段、哪句话），不拿别处的话拼凑。
3. **定删词，写 `edit/cut/cuts.json`。** 判据、判例和风险按 [references/talking-cut-rules.md](references/talking-cut-rules.md)（删前保后、五轮扫描、修字），`words.json` 按时间排就是原片的播放顺序；IP 定位说明里有“剪辑偏好”的照它（语气词留不留、停顿压多紧、专名写法）。另外这几类整段删，`kind` 写 offscript：补录口令（“补第 3 段”）、对旁人说的话（“好，开始”“刚才那句重来”）、开拍前和说完后的闲话。录了几遍的段落只留最后完整的一遍（R1），用 `cutSpans` 整段删；补录过的段落，正片里那一遍删掉。

   ```json
   {
     "cutWordIds": ["w-000231", "w-000232"],
     "cutSpans": [{"from": "w-000001", "to": "w-000085", "kind": "repeat", "note": "第 1 段录了三遍，删前两遍"}],
     "reasons": [{"wordIds": ["w-000231", "w-000232"], "kind": "stutter", "risk": "low"}],
     "corrections": [{"wordId": "w-000140", "text": "Claude"}],
     "maxPauseMs": 300,
     "edgePadMs": 120
   }
   ```

   字段：`cutWordIds` 要删的词（停顿项也可以）；`cutSpans` 整段删，按 `words.json` 的时间顺序，首尾都含；`reasons` 只作记录，不影响结果；`corrections` 只改字（可带 `punctuation`），不改时间，`text` 写空串表示这个词并进前一个词、字幕里不出；`maxPauseMs` 句中停顿最长留多少（缺省 300），超出的从中间剪掉；`edgePadMs` 剪切点两侧和整片首尾最多留多少静音（缺省 120）；`tighten` 写 `false` 时只删指定的，停顿和片头片尾都不动（剪好的片子）。除 `cutWordIds` 外都可省。`words.json` 里没转出字的声音（呼吸、咳嗽、漏转的字）前后都是保留的词时会留着，宁可多留不误删。

   `corrections` 只修听错的字，对照脚本改，规则同 talking-cut-rules 的“修字”；一个词被拆成几段时，第一段写全、其余写空串。停顿参数一般用默认值；客户嫌太赶，把 `maxPauseMs` 调到 400–500。高风险的删（整句、专名或数字改口）确认不了就不删：多留一个口误，比删掉一句该说的话代价小。
4. **建任务，通读删后全文。**

   ```bash
   vc cut plan data/media/CNT-XXXX/edit/cut --video <原片> --words <words.json>
   ```

   它打印删后全文，“‖”是剪掉内容的地方。按顺序读一遍：每个“‖”两边读得通，没有剩下的重复，脚本每段都在、只出现一次。不对就改 `cuts.json` 重跑。
5. **出粗剪片和字幕。**

   ```bash
   vc cut render data/media/CNT-XXXX/edit/cut --out data/media/CNT-XXXX/edit/cut/a-roll.mp4
   vc cut captions data/media/CNT-XXXX/edit/cut
   ```

   改了 `cuts.json`，plan、render、captions 都要重跑；只改了 `corrections`，重跑 plan 和 captions。
6. **写包装参数 `edit/props.json`。** 格式是 `vc-render` 的约定：路径相对 `edit/`，时间是粗剪片上的毫秒（从 `captions.json` 里取）。先取这条视频用哪个风格：

   ```bash
   vc style resolve CNT-XXXX     # {"style": "knowledge", "from": "ip"}；客户的模板是 STY-XXXX，还带 "file"
   ```

   `style` 照它写。是 `STY-XXXX` 的，读一遍模板说明 `operations/styles/STY-XXXX.md` 的包装要点（强调大字多不多、用不用字卡、插图怎么放、哪几段换版式、要不要进度标签和关系图、配不配乐），按它定下面几项的用量。字体、配色、字号在风格里，不写进 `props.json`；要改按“改主题”。

   片型 `template`：口播视频不写（缺省 `talking-head`，就是下表的口播包装）。整条没有口播画面、是原文摘录卡（截图或文字，圈、划线、高亮重点，标出处）或数据卡片（大数字、对比、涨跌）的片子，写 `"template": "quote-cards"` 或 `"data-cards"`，字段照 `vc-render --print-props-schema --template <片型>` 写（带中文说明），可以配客户的配音或配乐和字幕。

   | 字段 | 怎么填 |
   | --- | --- |
   | `aRoll`、`captions` | 固定写 `cut/a-roll.mp4`、`cut/captions.json` |
   | `style` | `vc style resolve` 给的风格编号，内置的 `clean`、`knowledge`、`variety`、`business` 或客户的 `STY-XXXX`；`from` 是 `default`（谁都没挑过）时也照写 `clean` |
   | `title` | 开头大标题，16 字以内，用脚本“封面与文案”里的成片标题 |
   | `subtitle` | 可选，一句话说这期讲什么 |
   | `highlights` | 3–6 个要强调的词（数字、结论、反差），`startMs`／`endMs` 取 captions 里这几个字的时间；最要紧的一两个加 `"pop": true`。模板分关键词和要害词两种颜色的，要害词（风险、结论里最狠的那个词）加 `"tone": "alert"`；开头钩子的强调大字上方要一行小字（栏目名、“近期新闻”）就写 `"kicker"` |
   | `inserts` | 客户材料复制进 `edit/assets/`，放在口播说到它的那几秒；`mode` 一般用 full，要同时看到人时用 pip；没有材料就不写。要把文章、政策、聊天记录的原话摘一段放进片子，用原文摘录卡 `quotes`（截图或文字，圈、划线、高亮重点，标出处和印章），字段看 `vc-render --print-props-schema` 里的 `quotes`；摘的字和原文一字不差。资料、截图、单据写 `source`（出处：来源和日期，网址也行，30 字以内）。要指出图上哪一处时加 `annotations`：先看图，按占图宽高的比例写区域 `{type, x, y, w, h, atMs?}`（`box` 框选、`circle` 圈出、`highlight` 荧光笔、`underline` 划线、`strike` 删除线、`dashed` 虚线框标缺的那项、`check`、`cross`、`lock`、`stamp` 印章写 `text`），`atMs` 对上口播说到那一处的时间 |
   | `cards` | 字卡：`[{startMs, endMs, title?, items, number?}]`，把口播里的关键数字或几条要点做成一张卡。`items` 最多 4 条，每条是口播那句话的短说法（不另编内容）；`title` 是这张卡讲什么；`number` 是可选的关键数字，卡上大字显示（如“3 天”“58%”），只写口播里说过、有出处的数。时间从说第一条开始，到说完最后一条再留一两秒。知识卡片风格多用：口播里每出现一组“第一、第二……”“三个方法”或一个关键数字就做一张；其他风格少用，整条最多一两张，只给最要紧的那组要点或那个数。没有成组的要点和关键数字就不写 |
   | `cards` 的标记 | 字卡上小标签写 `label`（如 `"01 交付"`，方法段编号）；要点能写成 `{"text", "mark", "atMs"}`：`check` 做到了、`cross` 不行、`lock` 要权限、`missing` 缺的那项（虚线框加问号），`atMs` 是口播说到它的时间；`stamp` 是盖在卡上的印章（`{"text": "草稿 待审核"}`、`{"text": "拍板 负责人", "tone": "alert"}`，有空格时前一段大字、后面一行小字），说到“定了”“拍板”那一下 |
   | `layouts` | 换版式的段落 `[{startMs, endMs, mode}]`：`avatar` 真人缩成头像、主画面放资料（讲一串材料、清单、截图的段落），`split` 真人进下半屏、上半屏放关系图和大字。模板说明里写了哪几段换版式就照它，内置风格一般不写；每段至少 1 秒，段之间不能重叠 |
   | `progress` | 口播按“第一、第二、第三”或几个阶段讲时的进度标签：`{startMs, items: [{text, atMs}]}`，每项 6 字以内（“交付”“权限”“验收”），`atMs` 是说到这一段的时间，2–5 项 |
   | `diagrams` | 讲谁和谁什么关系（老板、数字员工、客户、文件之间谁派活、谁验收）时的关系图：`nodes` 写 `id`、`label`（8 字以内）、`kind`（`person` 人、`ai` 数字员工、`doc` 文件），`links` 写 `from`、`to`、`label`；位置不写会自动排。只画口播里说到的关系，不另编 |
   | `headlines` | 顶部大字：结尾金句或段落结论，`{startMs, lines: ["白字一行", "红字一行"]}`，每行 12 字以内，`endMs` 不写停到口播结束 |
   | `music`、`sounds` | 配乐只用客户给的或他确认能商用的音频（放进 `edit/assets/`），不从对标视频或网上随便拿；`volume` 一般不写（按风格）。按事件自动配的音效在风格里，`sounds` 只用来点名补一两个（内置 `pop`、`whoosh`、`swish`、`ding`、`click`、`stamp`） |
   | `outro` | 可选，脚本结尾有关注引导时用，如 `{"text": "关注我，下期讲……", "durationMs": 2000}`，接在口播后面 |
   | `brand` | 账号名和主色，IP 定位或账号记录（`vc account list`）里有就用 |
   | `cover` | 封面大字（脚本“封面与文案”里的主字，8 字以内）和底图取哪一帧（`atMs` 选脸清楚、眼睛睁着的一帧，抽帧看过再定） |

   `vc-render` 校验很严，写之前对一遍（字段、说明和上限以 `vc-render --print-props-schema` 的输出为准）：
   - 只写上表这些字段，不认识的字段直接报错；路径都相对 `edit/`，不能用 `..` 跳出去。`style` 写不存在的编号也会报错，`STY-XXXX` 要在 `operations/styles/` 下有文件。
   - 字数上限（英文字母算半个字）：`title` 16、`subtitle` 24、`highlights[].text` 12、`inserts[].caption` 20、`outro.text` 30、`brand.name` 20；`cards[].title` 14、`cards[].items` 最多 4 条且每条 16、`cards[].number` 8（`number` 是大号关键数字，如“37%”“3 步”，不是序号；`items` 没有就写 `[]`，一张卡至少有标题、数字、要点之一）。`title` 太长想分两行时，在断行处加空格。
   - 字卡尽量不和插图、弹出大字、关系图放在同一段时间里，叠在一起画面挤、也看不清。模板的强调大字压在字幕下方（钩子叠排）时，它出现的那一两秒别放字卡、画中画、关系图、进度标签。
   - 新字段的字数和数量：`highlights[].kicker` 12、`inserts[].source` 30、标注 `text` 8（只有 `stamp`、`dashed` 能写）且最多 8 个、`cards[].label` 10、`cards[].stamp.text` 8、`progress.items[].text` 6、关系图 `title` 14、节点 `label` 8（2–8 个，`id` 用英文字母和数字）、连线 `label` 8（最多 12 条）、`headlines[].lines` 每行 12（最多两行）。标注、要点标记、印章的 `atMs` 要落在它所在的那条素材或那张卡的时间里。拿不准就直接渲染，校验很严，报错会指出是哪个字段。
   - 缺省值：`inserts[].mode` 是 full，`outro.durationMs` 是 2000（500–10000），`cover.atMs` 是 1000。
   - 封面出 1080×1920，平台会裁成 3:4，封面大字要短，`atMs` 那一帧脸和主体在画面中间。

   不写 AI 标识（见 AGENTS.md）。
7. **渲染。** 参数改得多，或第一次用某个片型、某种版式时，先出一两帧看效果再整片渲染（先建 `final/check-v001/`；成功时最后一行是 `{out, atMs, frame}`）：

   ```bash
   vc-render --still --props data/media/CNT-XXXX/edit/props.json --assets data/media/CNT-XXXX/edit --at-ms 3000 --out data/media/CNT-XXXX/final/check-v001/still-3000.jpg
   ```

   版本号接着 `final/` 里已有的往下编：

   ```bash
   vc-render --props data/media/CNT-XXXX/edit/props.json --assets data/media/CNT-XXXX/edit --out data/media/CNT-XXXX/final/成片-v001.mp4 --cover data/media/CNT-XXXX/final/封面-v001.jpg
   ```

   成功时最后一行是 JSON（`out`、`durationMs`、`frames`、`cover`）。失败时退出码非 0，stderr 会指出哪个字段不对（超字数、路径不存在、多了字段），按它说的改 `props.json` 再渲染，别的字段不动。
8. **抽帧自查。** 每处抽一帧放进 `data/media/CNT-XXXX/final/check-v001/`（先建目录），再读图看：`ffmpeg -v error -ss 秒数 -i data/media/CNT-XXXX/final/成片-v001.mp4 -frames:v 1 data/media/CNT-XXXX/final/check-v001/秒数.jpg`。
   - 抽哪些：开头标题（0.5 秒）、每个 highlight、insert 和字卡的中间（有标注、印章的抽在它们都画上之后）、每段版式的中间和切换后半秒、关系图和顶部大字出来以后、粗剪的接缝（`edit-list.json` 各段的 `timelineStart`）、片尾卡，再看封面图。
   - 看什么：字幕和口播对得上、名字写对；标题、字幕、插图都在平台安全区里（按 `platforms/<平台>.md`），没被裁；没有黑帧和错位；插的是对的材料；封面是 1080×1920，大字在中间 3:4 的范围内。用 ffprobe 核对时长约等于粗剪片加片尾卡。
   - 有问题改了重出。发起成片确认之前可以覆盖同一个版本号；发起之后要改，就出下一版：决策页只记了文件的路径和指纹，覆盖了就找不回客户看过的那版。没人听过声音，记“未经人耳试听”。
   - 看不了图时（系统提示词的“[模型能力]”，见 AGENTS.md“模型能力”）不读抽出来的帧：时长、尺寸、帧数用 ffprobe 核对，字幕和口播对照 `captions.json` 和确认过的脚本，标题、字卡的字数和时间对照 `props.json`；`final.md` 的“自查”写明“未看画面”，交付时请客户自己看一遍画面。
   - 自查结果写进 `final.md` 的“自查”，时长、渲染命令和日期写进“这一版”。
9. **交付，请客户确认。** 先把 `final.md` 写全：成片和封面路径、时长、标题文案（取脚本的“封面与文案”）、依据、自查结果。再发起：

   ```bash
   vc decide open --kind 成片 --content CNT-XXXX --title "确认成片" --question "这版成片可以定稿吗？" \
     --snapshot data/media/CNT-XXXX/final/成片-v001.mp4 --snapshot data/media/CNT-XXXX/final/封面-v001.jpg \
     --snapshot operations/contents/CNT-XXXX/final.md \
     --option "confirm=确认成片" --allow-text
   vc content set CNT-XXXX --stage 成片 --status 待确认 --next "等客户确认成片"
   ```

   回复客户：给成片和封面的路径（工作台里能直接播放）、标题和发布文案，末尾原样放 `vc decide open` 打印的 decision 代码块；风格是因为没挑过才用的 `clean`，加一句“包装用的是简洁口播，想换别的风格说一声”。他的回答按 AGENTS.md“记录客户的回答”记。确认后 `vc content set CNT-XXXX --stage 已交付 --next "客户自己发布"`；确认过的成片、封面就是决策页里记的那两个文件，之后不覆盖。
10. **客户要改。** 他的意见照原话记进这次决策（不带 `--option`）。只改他说的那一处：字幕错字改 `corrections`；删多了或删少了改 `cutWordIds`／`cutSpans`；标题、封面、强调词、字卡改 `props.json`；要换风格，先按 AGENTS.md 的“动画风格”记到内容或 IP 上（`vc content set --style` 或 `vc ip set --style`），再改 `props.json` 的 `style`；只换字体、配色、字号按“改主题”；要的效果参数里没有，按“快速模式做不到时”。重跑受影响的步骤，渲染成下一版、更新 `final.md`，再发起一页新的成片确认。

跟客户说删了什么，只用大白话，例如：“开头录了三遍，留了最后一遍；中间两处说错的删了；长停顿压短了，一共 58 秒。”

## 专家模式：删词给客户看，建工程出片

专家模式的视频到剪辑时：粗剪和快速模式第 1–5 步同一套做法（逐词稿、查漏段、定删词写 `edit/cut/cuts.json`、`vc cut plan`、出粗剪片和字幕），只是删词要客户看过再出片；包装先照快速模式写好参数，再展开成专家工程，之后在工程里改、用 `vc-studio render` 出片。删词表是他自己的审核，不是确认，不发起决策。快速模式下客户要亲自看删了哪些词时，照这里第 1–4 步做，再回到快速模式第 6 步用 `vc-render` 出片。

1. 照快速模式第 1–4 步做到 `vc cut plan` 打印出删后全文，自己通读过。
2. **把两张表贴给他看**（格式见 [references/talking-cut-rules.md](references/talking-cut-rules.md) 的“两张表”）：删词汇总表（每处删了什么、剩下读作什么、类型、风险）和重复句子表（说了几遍、保了哪遍）；修过的字另列一张小表（原词 → 改成 → 上下文）。最后一行写合计：删了几处、片长从几秒到几秒。表太长（超过 40 行）时，单字口误、语气词这类低风险的合成一行只写数量，中高风险和整段删的逐条列。请他说要恢复哪几处、还有哪里要删、哪个字改错了。
3. **按他说的改。** 恢复的从 `cutWordIds`／`cutSpans` 和 `reasons` 里拿掉，补删的加进去，改字写 `corrections`；重跑 `vc cut plan`，只把改了的那几处再贴一遍。他说“可以了”就往下走。他表现出来的口味（“语气词留着”“停顿别压太狠”“这个词别删”）和他纠正的专名，记进 IP 定位说明的“剪辑偏好”，以后快速模式也照着剪。
4. **出粗剪片和字幕**，同快速模式第 5 步。从粗剪片里抽几帧看过（片段接缝处、开头结尾）才算出片完成；没人听过就写“未经人耳试听”。向他报告删了多少、少了多少秒、恢复几处、补删几处。
5. **写包装参数。** 照快速模式第 6 步写 `edit/props.json`（风格、标题、强调、字卡、插图……），这是专家工程的起点。
6. **展开成专家工程。**

   ```bash
   vc-studio new CNT-XXXX --from props          # 把 edit/props.json 展开成场景和元件调用，主题取现在的风格，画面和快速模式的成片一致
   vc-studio check CNT-XXXX
   vc content set CNT-XXXX --next "在视频工作台里精修"
   ```

   - `studio/` 里已经有工程（客户在视频面板里切换时已经有 `edit/props.json` 的，工作台会在后台建好）就不再建，`vc-studio check` 一下接着用。已经有的不随手加 `--force`：会盖掉他改过的工程，先问。
   - 原文摘录卡片、数据卡片这类片型的 props 还不能展开（会明确报错），用 `vc-studio new CNT-XXXX` 建空工程，照参数在工程里搭；`data/media/CNT-XXXX/remotion/` 下有老工程的，见 [references/remotion-project.md](references/remotion-project.md) 的“老工程”。
7. **出片、交付。** 先 `vc-studio render` 出一版（命令和版本号见 [references/remotion-project.md](references/remotion-project.md) 的“出片和交付”），自查和请他确认照快速模式第 8–9 步（抽帧可以直接用 `vc-studio still`），粗剪片和工程版本写进成片说明 `final.md` 的“依据”。跟他说一句：视频工作台里能逐帧看、点着画面说要改哪里。
8. **他要改**：画面、动效、文字、时间都在工程里改，按 [references/remotion-project.md](references/remotion-project.md)（画面选中改元素、三层规矩），`vc-studio check` 过了再出下一版。字幕错字照快速模式第 10 步改 `corrections`，重跑 plan 和 captions，工程引用的就是这份字幕。删多了、删少了要重出粗剪片，片长和时间都会变，工程里写死的帧就对不上：重出后 `vc-studio check`、抽帧看接缝和各元件的时间，对不上的逐处改；要整个重建（`vc-studio new CNT-XXXX --from props --force`，会盖掉工作台里改过的，旧的存进 `.versions/`）先问他。

## 改主题（字体、配色、字号）

客户说“标题换个字体”“主色换成橙色”“字幕再大点”，风格不换，只改主题：一处改，整条视频跟着变。

```bash
vc theme fonts                                            # 字体库：编号、名字、用途，出预览图 data/media/_styles/fonts.jpg
vc theme show CNT-XXXX                                    # 现在用的风格、改过哪些字段
vc theme set CNT-XXXX fonts.title=mashan colors.accent=#FF7A1A captions.fontSize=72
vc theme reset CNT-XXXX colors.accent                     # 撤回某几项；不给字段就全撤回
```

- 只改这一条用 `CNT`；他说“以后都这样”用 IP 编号（`vc ip list`），它所有没单独设风格的视频都跟着变。分不清问一句。
- 字段是风格的路径，含义和取值看 `vc-render --print-style-schema`。字体只用字体库编号（`fonts.title`、`fonts.body`；`fonts.label` 还能写 `mono`），让他挑字体时把 `fonts.jpg` 的路径写给他（工作台里会显示成图片）。
- `set` 先校验，不通过不写，输出每个字段的原因；按原因改了值再试。
- `props.json` 里写了 `brand.color` 的，它会盖过主题的强调色：改强调色时把 `brand.color` 一并去掉，不然改了看不出来。
- 快速模式：主题就是风格，第一次改会建一个“<名字>的主题”风格模板指过去；改完照第 7 步渲染下一版。专家模式：改的是工程里的 `theme.json`，Studio 里马上能看到；出片照 [references/remotion-project.md](references/remotion-project.md)。
- 不在 `props.json` 的文字里、工程代码里写死字体和颜色。他满意、想给别的视频也用，`vc theme save CNT-XXXX --name <名字>` 存成风格模板。
- 快速模式只说片子哪里变了，比如“标题换成了毛笔字，整条都改了”。

## 快速模式做不到时

快速模式只能做参数里有的效果。客户要的效果参数里没有（某个特别的转场、手绘动画、一个元素单独的动法）：

1. **先确认真做不到。** 查 `vc-render --print-props-schema`（三种片型都看）和 `--print-style-schema`，再想想 `vc theme` 能不能改出来。能做得接近的，先说能做成什么样。
2. **如实告诉客户**这个效果快速模式做不出来，要把这条视频切到专家模式：请他在工作台里这条视频的面板上点“切到专家模式”。切过去以后在视频工作台里逐帧看、点着画面改，效果不受参数限制。切换由他点，你不替他切、不用命令改模式，也不发起决策。
3. **他切过去以后**（下一条输入的标记是 `[专家模式]`，`vc content show` 的 `mode` 是 `expert`）：已经有 `edit/props.json` 的，工作台多半已经在后台建好工程，`vc-studio check CNT-XXXX` 过了就按 [references/remotion-project.md](references/remotion-project.md) 做他要的效果；还没有工程的，照“专家模式”第 5–6 步写好参数、建工程。还没到剪辑的，照常往下做，到剪辑时按“专家模式”走。

## 专家模式的视频

`mode` 是 `expert` 的视频按上面的“专家模式”做：粗剪给客户看删词表，写好参数后展开成工程，之后在工程里改，用 `vc-studio render` 出成片和封面，不再用 `vc-render`。已经有工程的，或输入里有 `引用：画面` 时，先读 [references/remotion-project.md](references/remotion-project.md)。
