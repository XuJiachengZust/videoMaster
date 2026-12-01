# 专家模式的工程：结构、三层规矩、命令和画面选中

这条视频是专家模式（`vc content show` 的 `mode` 是 `expert`），或输入里有 `引用：画面` 时读这一份；快速模式的视频用 `vc-render`，用不到它。模式由客户在视频面板里切；工程怎么建（到剪辑时先写好包装参数再展开），见 [video-edit](../SKILL.md) 的“专家模式”。

Remotion 底座在 video-core 仓库里：全局一份 Remotion 和官方扩展包、字体库、底座元件，所有视频共用。所以工程里**不装依赖**：不跑 npm、npx，不建也不改 `package.json`，不另起 Studio（视频工作台起），不用上游的命令渲染。写 Remotion 代码时可以查 [remotion-best-practices](../../remotion-best-practices/SKILL.md)（它再按需要指到里面的 `remotion-markup`、`remotion-interactivity`、`remotion-captions` 等几份 `REFERENCE.md`），其中装依赖、起 Studio、渲染的步骤一律换成本文的 `vc-studio` 命令；上游例子里写死的字体、颜色、字号，在这里要改成从主题取。

改前重新读文件，只做精确替换：客户在 Studio 的属性面板里拖改，也会写回这些源文件；别的会话也可能在改。

## 工程里有什么

工程在 `data/media/CNT-XXXX/studio/`，由 `vc-studio new` 建：

| 路径 | 是什么 | 怎么动它 |
| --- | --- | --- |
| `project.json` | 工程信息：底座和 Remotion 的版本、从哪来（`props` 包装参数展开、`blank` 空工程、`adopt` 老工程改过来）、主合成名 | 不改 |
| `theme.json` | 这条视频的主题 `{name, base, overrides}`，格式和风格模板一样：字体、配色、字号、描边、动效节奏 | 用 `vc theme set CNT-XXXX ...` 改 |
| `src/index.ts` | 生成的入口：注册 Root、接视频工作台 | 不改 |
| `src/Root.tsx` | 只注册合成（时长、尺寸、帧率） | 加合成、改总时长时改 |
| `src/scenes/*.tsx` | 场景：只摆元件 | 改 |
| `src/elements/*.tsx` | 本片自己的元件，底座没有的才写 | 改 |
| `assets/` | 本片素材；也可以用相对路径指 `../edit/` 里的（粗剪片 `../edit/cut/a-roll.mp4`、客户材料 `../edit/assets/`） | 放文件 |
| `node_modules` | 指向底座的链接，`vc-studio` 每次自动建，不是安装 | 不碰 |
| `.versions/NNN/` | 每轮改动后的快照（`src/` 和 `theme.json`） | 不手改，用 `vc-studio restore` |
| `.compare/` | 工作台出的改前改后对比图 | 不碰 |

## 三层：主题、场景、元件

| 层 | 放什么 | 不放什么 |
| --- | --- | --- |
| 主题 `theme.json` | 全片统一的东西：字体（字体库编号）、颜色、字号、描边、动效快慢 | 只属于某一处的值 |
| 场景 `src/scenes/*.tsx` | 摆元件：每个实例单独一处调用，文字、出现和消失的帧、位置、大小写具体值 | 样式、动画逻辑、常量、算式，不用 `.map` 批量生成 |
| 元件（底座的，和本片 `src/elements/` 里的） | 长什么样、怎么动：用 `Interactive.withSchema` 写，每个字段有缺省值和中文说明，样式一律从 `useTheme()` 取 | 写死的字体名、颜色值、字号 |

这样分是为了两件事：客户说“标题都换个字体”时只改主题一处，全片跟着变；客户在工作台里点中一个元件，属性面板里能直接看到、拖改它的字段，你也能顺着引用行找到唯一的那一处调用。

**规矩**（`vc-studio check` 会查）：

- 场景和元件里不出现字体名、颜色值、字号这类字面量。单个实例确实要和主题不一样，只写在调用处的 `style` 里，这算“覆盖了主题”：这一处以后不跟主题走，改完跟客户说一句。
- 字体只用字体库编号（`vc theme fonts` 看有哪些）。元件里用 `fontFamilyOf(<编号>)` 取 CSS 字体、`useKitFonts([<编号>, ...])` 等字体加载完再出帧；编号从主题来，不写在场景里。
- 素材路径相对工程，文件要在。不联网取资源：网络图片、在线字体、CDN 上的脚本都不行，要用的图请客户上传，复制进 `assets/`。
- 只 import 底座里有的包（`remotion` 和官方的 `@remotion/*` 扩展包等，工程的 `node_modules` 就是底座的）。底座没有的不装，换个写法，或告诉客户这个做不到。
- 场景里的值写具体值，不抽常量、不写算式：写 `from={90}`，不写 `from={3 * fps}` 或 `from={START}`。Studio 才能点选、拖改，引用行里的“文件:行”也才对得上。
- 不改 `src/index.ts`、`project.json`、`node_modules`、`.versions/`、`.compare/`。

## 先用底座元件，不够再写本片元件

`vc-studio new --from props` 生成的场景就是用底座元件拼的（从 `@vc/kit/elements` 引，以生成的场景为准）：要加一个字卡、一处标注、一段插图，看场景里已有的同类调用怎么 import、怎么写，照着加一个实例。底座有哪些元件、每个元件有哪些字段、什么意思，用 `vc-studio elements` 查（加 `--json` 拿完整的 schema；客户在属性面板里看到的说明就是它）。底座在 video-core 仓库里，不去翻它的源码，也不去工作区外面找。`useTheme`、`fontFamilyOf`、`useKitFonts` 这些也都从底座引，不自己实现。

底座没有、这条片子又要用的，在 `src/elements/` 写本片元件：

- 照 [remotion-interactivity](../../remotion-best-practices/remotion-interactivity/REFERENCE.md) 用 `Interactive.withSchema({..., wrapInSequence: true})` 写，接收 `style` 并传给最外层；每个字段给 `default` 和中文 `description`。
- 颜色、字号、字体从 `useTheme()` 取，字体再经 `fontFamilyOf`、`useKitFonts`；动画（`interpolate`、`spring`、`Sequence`）写在元件里面，时间从调用处传进来。
- 写法、动效、字幕、转场等看 [remotion-markup](../../remotion-best-practices/remotion-markup/REFERENCE.md)、[remotion-captions](../../remotion-best-practices/remotion-captions/REFERENCE.md)。口播的字幕用 `vc cut captions` 出的 `captions.json`（修字已经带上）；没经过粗剪的片子，用 `vc teardown --transcribe-only` 转写出的 `words.json`，去掉 `isGap` 项就是 `Caption[]`。
- 写完在场景里用一处调用把它摆上去，跑 `vc-studio check`。

## 命令

在工作区根目录跑；结果是 stdout 最后一行的 JSON，提示写在 stderr，失败时退出码非 0。

```bash
vc-studio check CNT-XXXX                                   # 规矩检查加打包一遍；不通过时 stderr 每行“文件:行 问题”
vc-studio still CNT-XXXX --frame 361 --out data/media/CNT-XXXX/final/check-v002/361.png   # 出一帧自己看
vc-studio render CNT-XXXX --out data/media/CNT-XXXX/final/成片-v002.mp4 --cover data/media/CNT-XXXX/final/封面-v002.jpg
vc-studio versions CNT-XXXX                                # 存过的版本 [{version, at, files}]
vc-studio restore CNT-XXXX <版本>                          # 回到某一版（会先把现在的存一版）
vc-studio snapshot CNT-XXXX                                # 手动存一版；工作台每轮结束后会自动存
```

- **每次改完都跑 `vc-studio check`**，过了才算改完；不过就按它说的那一行改，改到过为止。Studio 开着时改了文件会自己刷新，不用重启。
- `vc-studio open` 由工作台起和停，你不跑；`vc-studio new`、`adopt` 只在专家模式的视频还没有工程时用（见 video-edit 的“专家模式”）。
- 客户说“回到刚才那版”“上一版好”：`vc-studio versions` 找到那一版，`vc-studio restore`，再 `check`。

## 画面选中改元素

客户在视频工作台里点选画面，输入里会有一行：

```
引用：画面 CNT-0008 第 361 帧 · <CardTitle> 字卡标题 · src/scenes/Hook.tsx:42 · 截图 <路径>
```

依次是：哪条视频、第几帧（这条视频主合成里的帧号）、点中的元件（尖括号里是元件名，后面是它的说明）、这个实例在源码里的位置（相对 `studio/`），有截图时最后是同一帧截图的路径。

1. **看清是哪一处**：打开源码位置那一行，就是这个实例的调用；对照截图确认是客户点中的那个（看不了图时对照元件名和文字）。元件长什么样写在它的定义里（底座或 `src/elements/`），要改样子先分清是改这一处还是改所有同类。
2. **只改他说的那一处**：文字、时间、位置、大小改调用处的值；帧号 = 秒数 × 帧率（`Root.tsx` 里注册的 fps）。时间可能写在调用处的 `from`／`durationInFrames`、元件的帧参数、外层 `Sequence` 三处，先找清楚再改。
3. **他要的其实是全片统一的**（“所有标题都换成毛笔字”“强调色都换成橙色”）：改主题，`vc theme set CNT-XXXX fonts.title=mashan`，不去逐处写 `style`。只要这一处不一样，才写在调用处的 `style` 里，并告诉他这一处不再跟主题走。
4. **保持能点选**：改完仍是一个实例一处调用、值是具体值，不抽常量、不写算式。
5. **跑 `vc-studio check`**，过了再回复。
6. **说改了什么**，专家模式说哪个文件哪一行、从什么改成什么，例如“Hook.tsx:42 字卡标题从第 12 帧改到第 21 帧出现，晚 0.3 秒”；按快速模式说话时（输入标记是快速模式）只说片子哪里变了，如“标题晚了 0.3 秒出来”。工作台会自动让 Studio 回到这一帧，并在对话里放改前改后的对比图：你不用自己出对比图，也不用让 Studio 跳帧。

不做：

- 没有画面引用、客户也没说清是哪个元素时，不猜着改，先问是哪一个。
- 点中的是 Canvas、WebGL、Lottie 里的内容时，源码位置只到它们的容器，说明这一点，再按客户的描述改。
- 不顺手“整理”他没提的代码、场景和元件。

## 出片和交付

- 成片用 `vc-studio render` 出到 `data/media/CNT-XXXX/final/成片-vNNN.mp4`、`封面-vNNN.jpg`，版本号接着 `final/` 里已有的往下编，不覆盖已经请客户确认过的版本。成功时最后一行是 `{out, durationMs, frames}`。
- 自查、写 `final.md`、发起成片确认照 [video-edit](../SKILL.md) “快速模式”第 8–9 步；`final.md` 的“依据”写工程目录和这次出片对应的版本（`vc-studio versions` 里最新的那一版）。抽帧可以直接用 `vc-studio still`。
- 专家模式的视频只在工作台里改和出片。

## 老工程

`data/media/CNT-XXXX/remotion/` 下以前各自装依赖的老工程，不在里面装依赖、跑 npx。要接着改，这条视频得是专家模式：还是快速模式的，先请客户在视频面板里点“切到专家模式”。是专家模式、`studio/` 里还没有工程时：

```bash
vc-studio adopt CNT-XXXX
```

`studio/` 里已经有工程（切换时工作台按包装参数建好的）就不再 adopt，老工程留着作参考。

`adopt` 会删掉它自己的 `node_modules`、把主题搬进 `theme.json`，并报出写死的字体和颜色：照“三层”把它们挪进主题或元件，`vc-studio check` 过了再继续。
