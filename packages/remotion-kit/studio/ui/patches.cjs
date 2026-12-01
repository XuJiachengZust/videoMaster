// vc-studio open 起的 Studio 的界面补丁：清掉用不上的入口、强调色和字体换成本项目的。
// 只由 patch-loader.cjs 在 open 的打包里套用（见 index.ts）；still、render 的 bundle 和 vc-render 不经过这里，出的画面不受影响。
//
// 为什么是字符串替换：@remotion/studio 4.0.539 给浏览器的 ESM 是 bun 打成的几个大块（dist/esm/index-*.mjs），
// 组件不是单独的模块，NormalModuleReplacementPlugin、alias 换不到组件这一级；颜色已经是 CSS 变量（--remotion-studio-*，
// 由 theme.ts 盖掉），剩下“去掉某个组件、换掉写死的蓝和字体”只能改这几个块的原文。Remotion 版本锁死，
// test/studio-ui.test.ts 逐条核对 find 在装好的包里刚好出现 count 次；升级 Remotion 时这个测试会先挂，照新版改 find。
// 某条没对上时 loader 跳过它、往 stderr 写一行，Studio 照样能开（那一处保持原样）。
'use strict';

// 文件按 node_modules 下的相对路径认（loader 用同样的规则从 resourcePath 算出来）
const MAIN = '@remotion/studio/dist/esm/index-kewagct1.mjs'; // Studio 界面的主块
const SHARED = '@remotion/studio/dist/esm/index-kwxewaaz.mjs'; // 菜单、按钮、出错浮层这些公用件
const COLORS = '@remotion/studio/dist/esm/index-ts7drhwc.mjs'; // 颜色常量
const STUDIO_SHARED = '@remotion/studio-shared/dist/esm/index.mjs'; // 检查器的分区名
const CORE = 'remotion/dist/esm/index.mjs'; // Sequence 等的属性定义（属性名就是这里的 description）
const CORE_NO_REACT = 'remotion/dist/esm/no-react.mjs'; // 同上的另一份
const MEDIA = '@remotion/media/dist/esm/index.mjs'; // <Video>、<Audio> 的属性定义

const SANS = 'fontFamily: "var(--vc-studio-sans, sans-serif)"';
const MONO = 'fontFamily: "var(--vc-studio-mono, monospace)"';
const SELECT = 'var(--vc-studio-select, #ff7a1a)';

// 组件定义 `var X = <开头>` 换成一个什么都不画的组件，原来的留着不调用（hooks 不会跑）
const hide = (file, name, start, why) => ({
  id: `hide-${name}`,
  file,
  find: `var ${name} = ${start}`,
  replace: `var ${name} = () => null;\nvar __vcHidden${name} = ${start}`,
  count: 1,
  why,
});

// 菜单里要拿掉的项（按 id 或文字认）：出片、Remotion 文档和元件库、给 agent 复制上下文、云服务、新建合成和文件夹、
// 时间线空白处的“Add <Solid>／Add asset”、“Add effect...”，“Disable interactivity”（关了就没法在画面上点选，点选是工作台的主路），
// 以及“在 Cursor／编辑器／编程助手／GitHub／新窗口里打开”（客户不手改源码，改动走数字员工和 Studio 自己的控件）。
// 右键菜单（主块的 resolveContextMenuItems）和所有下拉（公用块的 MenuContent）各套一份。
const MENU_FILTER = `
var __vcHiddenMenuIds = new Set(["insert-solid", "insert-asset", "add-effect", "disable-interactivity", "new-root-composition", "new-root-folder", "new-composition-in-folder", "new-folder-in-folder", "new-composition", "new-folder", "render", "render-on-web", "render-command", "ask-ai", "docs", "install-packages", "copy-context-for-agents", "open-asset-in-convert", "open-effect-docs", "manage-element-libraries", "remotion-elements", "open-in-another-app", "open-composition-in-another-app", "open-component-in-another-app", "change-default-apps", "open-in-editor", "open-in-git-source", "show-in-editor", "open-composition-in-git-source", "open-component-in-editor", "open-component-in-git-source", "show-folder-in-editor", "open-git-source", "open-in-github", "open-in-new-window"]);
var __vcHiddenMenuLabels = new Set(["Render...", "Render in browser...", "Render via CLI", "Ask AI", "Docs", "View docs", "Open effect docs", "Install package...", "Copy context for agents", "Annotate with ChatGPT", "Open in Remotion Convert", "Add element library...", "Remotion Elements", "Configure Elements"]);
var __vcHiddenMenuItem = (item) => Boolean(item) && item.type !== "divider" && (__vcHiddenMenuIds.has(item.id) || /^open-(in-coding-agent-.+|.+-docs)$/.test(String(item.id)) || typeof item.label === "string" && __vcHiddenMenuLabels.has(item.label));
var __vcFilterMenu = (items) => {
  if (!Array.isArray(items)) {
    return items;
  }
  const out = [];
  for (const item of items) {
    if (!item || __vcHiddenMenuItem(item)) {
      continue;
    }
    if (item.type === "divider" && (out.length === 0 || out[out.length - 1].type === "divider")) {
      continue;
    }
    out.push(item.subMenu && Array.isArray(item.subMenu.items) ? { ...item, subMenu: { ...item.subMenu, items: __vcFilterMenu(item.subMenu.items) } } : item);
  }
  while (out.length > 0 && out[out.length - 1].type === "divider") {
    out.pop();
  }
  return out;
};
var __vcVisibleMenu = (items) => {
  const out = __vcFilterMenu(items);
  if (!Array.isArray(out) || out.length === 0 || out.length === items.length && out.every((item, i) => item === items[i])) {
    return items;
  }
  return out;
};
`;

const PATCHES = [
  // ---- 顶栏：只留左右栏开关、撤销重做和打包中的转圈 ----
  {
    id: 'toolbar-menus',
    file: MAIN,
    find: 'children: structure.map((s) => {',
    replace: 'children: [].map((s) => {',
    count: 1,
    why: '顶栏的 Remotion logo 和 File／View／Composition／Tools／Help 菜单（菜单结构还在算，只是不画）',
  },
  hide(MAIN, 'SettingsButton', '({ showUpdates }) => {', '设置齿轮（设置里能改 Remotion 配置文件、看更新、装 Agent Skill，都用不上）'),
  {
    id: 'toolbar-project-name',
    file: MAIN,
    find: '      window.remotion_projectName,\n      /* @__PURE__ */ jsx49(Spacing, {\n        x: 0.5\n      }),\n',
    replace: '',
    count: 1,
    why: '顶栏中间的项目名“studio”',
  },
  {
    id: 'toolbar-cwd-label',
    file: MAIN,
    find: '"aria-label": window.remotion_cwd,',
    replace: '"aria-label": undefined,',
    count: 1,
    why: '顶栏中间那块的无障碍标签是工程的绝对路径，不露路径',
  },
  {
    id: 'toolbar-border',
    file: MAIN,
    find: '  color: WHITE,\n  borderBottom: BORDER_BLACK,\n  boxSizing: "border-box",\n  fontSize: 13,\n  height: MENU_TOOLBAR_HEIGHT,',
    replace: '  color: WHITE,\n  borderBottom: "1px solid var(--vc-studio-line, rgba(255, 255, 255, 0.07))",\n  boxSizing: "border-box",\n  fontSize: 13,\n  height: MENU_TOOLBAR_HEIGHT,',
    count: 1,
    why: '顶栏下沿换成半透明白的发丝线（工作台顶栏同款）',
  },
  // 顶栏中间的“studio ▾”、检查器标题旁的“在编辑器／编程助手里打开”（下拉里有 Claude Code、Codex 这类）
  hide(MAIN, 'InspectorOpenInEditor', '({\n  annotationName,', '“在 Cursor／编辑器／编程助手里打开”的按钮和下拉'),
  {
    id: 'inspector-copy-for-agents',
    file: MAIN,
    find: 'contextForAgents ? /* @__PURE__ */ jsx275(ActionTooltip, {\n            label: "Copy context for agents",',
    replace: 'false ? /* @__PURE__ */ jsx275(ActionTooltip, {\n            label: "Copy context for agents",',
    count: 1,
    why: '检查器标题旁的“给 agent 复制上下文”',
  },

  // ---- 出片：走数字员工和 vc-studio render ----
  hide(MAIN, 'RenderButton', 'React300.memo(RenderButtonInner);', '播放条右边的 Render 按钮'),
  hide(MAIN, 'SidebarRenderButton', '({ composition, visible, readOnlyStudio }) => {', '左栏合成列表里悬停出现的渲染按钮'),
  {
    id: 'render-shortcut-guard',
    file: MAIN,
    find: '    const renderButton = document.getElementById("render-modal-button");\n    renderButton.click();',
    replace: '    const renderButton = document.getElementById("render-modal-button");\n    renderButton?.click();',
    count: 1,
    why: 'R 键找 Render 按钮去点；按钮没了不能报错（快捷键也在 index.ts 里关了，这里兜底）',
  },
  hide(MAIN, 'RendersTab', '({ selected, onClick }) => {', '右栏的 Jobs 标签'),
  {
    id: 'options-panel-inspector-only',
    file: MAIN,
    find: 'const [panel, setPanel] = useState120(getSelectedPanel);',
    replace: 'const [panel, setPanel] = useState120("inspector");',
    count: 1,
    why: '右栏只剩检查器：以前存过“停在 Jobs”的也回到检查器',
  },

  // ---- 加东西靠和数字员工对话 ----
  hide(MAIN, 'CompositionActions', '() => {\n  const {\n    canInsertAsset,', '合成检查器里的 Actions 一节（Add Solid／text／asset／composition、Generate with agent、Browse Elements）'),
  hide(MAIN, 'AgentPrompt', '({ action, availableText, promptDetails, skillId }) => {', '各个弹窗里“装 Agent Skill、复制提示词给编程助手”的那块'),
  hide(SHARED, 'CodingAgentButton', '({ label, prompt, size, style }) => {', '“在 Claude Code／Codex 里打开”的按钮（出错浮层、弹窗里）'),
  hide(MAIN, 'OpenIssueButton', '({ link }) => {', '出错浮层里“去 GitHub 提 issue”'),
  {
    id: 'inspector-component-docs',
    file: MAIN,
    find: 'documentationLink ? /* @__PURE__ */ jsxs159(InspectorQuickAction, {',
    replace: 'false ? /* @__PURE__ */ jsxs159(InspectorQuickAction, {',
    count: 1,
    why: '选中元件后检查器里“<Card> ↗”点了去 Remotion 文档（Sequence 缺省的文档链接）；只留元件名',
  },
  {
    id: 'inspector-component-docs-cursor',
    file: MAIN,
    find: 'cursor: documentationLink ? "pointer" : "default"',
    replace: 'cursor: "default"',
    count: 1,
    why: '同上，元件名不再是链接，不显示手形',
  },
  // 元件检查器“操作”一节里会动依赖、下模型或加东西的：包一层动态模糊／HTML-in-canvas（会去 npm 装包）、
  // 提成单独的合成、视频去背景和生成字幕（下载 AI 模型）、把视频的声音拆出来
  hide(MAIN, 'SequenceWrapAction', '({ nodePathInfo, track, sourceActionsDisabled, sourceLocation }) => {', '“动态模糊／HTML-in-canvas”包一层：要 npm 装包，工程的 node_modules 是底座的链接，不能装'),
  hide(MAIN, 'SequencePrecomposeAction', '({ targets, sourceActionsDisabled }) => {', '“Pre-compose”提成单独的合成：加东西靠和数字员工对话'),
  {
    id: 'video-ai-actions',
    file: MAIN,
    find: '      track.sequence.type === "video" ? /* @__PURE__ */ jsx320(InspectorQuickAction, {',
    replace: '      false ? /* @__PURE__ */ jsx320(InspectorQuickAction, {',
    count: 2,
    why: '视频元件的“Remove background”（下载抠像模型）、“Separate audio”（拆出一个音频元件）',
  },
  {
    id: 'generate-captions-action',
    file: MAIN,
    find: '      mediaSequence !== null && mediaMetadata?.hasAudioTrack !== false ? /* @__PURE__ */ jsx320(InspectorQuickAction, {',
    replace: '      false ? /* @__PURE__ */ jsx320(InspectorQuickAction, {',
    count: 1,
    why: '“Generate captions”（下载语音识别模型）；字幕走 vc 的转写',
  },
  {
    id: 'context-menu-filter',
    file: MAIN,
    find: 'var resolveContextMenuItems = async (getItems, event) => {\n  const result = await getItems(event);',
    replace: `${MENU_FILTER}var resolveContextMenuItems = async (getItems, event) => {\n  const result = __vcFilterMenu(await getItems(event));`,
    count: 1,
    why: '所有右键菜单过一遍：拿掉出片、文档、元件库、编程助手、云服务的项，收掉多出来的分隔线；全拿掉了就不弹',
  },
  {
    id: 'dropdown-menu-filter',
    file: SHARED,
    find: 'var MenuContent = ({\n  onHide,\n  values,\n  preselectIndex,\n  onNextMenu,\n  onPreviousMenu,\n  leaveLeftSpace,\n  topItemCanBeUnselected,\n  fixedHeight\n}) => {\n  const keybindings = useKeybinding();',
    replace: `${MENU_FILTER}var MenuContent = ({\n  onHide,\n  values: __vcAllValues,\n  preselectIndex: __vcPreselectIndex,\n  onNextMenu,\n  onPreviousMenu,\n  leaveLeftSpace,\n  topItemCanBeUnselected,\n  fixedHeight\n}) => {\n  const values = __vcVisibleMenu(__vcAllValues);\n  const preselectIndex = typeof __vcPreselectIndex === "number" && values !== __vcAllValues ? values.indexOf(__vcAllValues[__vcPreselectIndex]) : __vcPreselectIndex;\n  const keybindings = useKeybinding();`,
    count: 1,
    why: '所有下拉菜单（左栏“…”、合成的“…”等）同样过一遍；过滤后一项不剩就照原样（MenuContent 不接受空列表）',
  },
  {
    id: 'explorer-search',
    file: MAIN,
    find: '      /* @__PURE__ */ jsxs11("button", {\n        type: "button",\n        style: quickSwitcherTrigger,',
    replace: '      /* @__PURE__ */ jsx28("div", {\n        style: { flex: 1 }\n      }),\n      false && /* @__PURE__ */ jsxs11("button", {\n        type: "button",\n        style: quickSwitcherTrigger,',
    count: 1,
    why: '左栏的“Search...”：打开的快速切换里有“搜 Remotion 文档”和全部菜单命令（含出片）；⌘K 也在 index.ts 里关了',
  },

  // ---- 强调色：选中、时间线选中用信号橙；普通元件条不上色 ----
  {
    id: 'timeline-sequence-neutral',
    file: MAIN,
    find: 'hasCaptionsSchema ? TIMELINE_CAPTIONS_GRADIENT : BLUE,',
    replace: 'hasCaptionsSchema ? TIMELINE_CAPTIONS_GRADIENT : "var(--vc-studio-sequence, #2a2c33)",',
    count: 1,
    why: '时间线上普通元件条原来整条是蓝的；换成中性色，橙色只给选中',
  },
  {
    id: 'timeline-selected-outline',
    file: MAIN,
    find: '              boxShadow: `inset 0 0 0 2px ${WHITE}`,\n              pointerEvents: "none"',
    replace: `              boxShadow: \`inset 0 0 0 2px ${SELECT}\`,\n              pointerEvents: "none"`,
    count: 1,
    why: '时间线上选中的元件条：白框 → 橙框',
  },
  {
    id: 'timeline-selected-transition',
    file: MAIN,
    find: 'boxShadow: selected || containsSelection ? `inset 0 0 0 2px ${WHITE}` : undefined',
    replace: `boxShadow: selected || containsSelection ? \`inset 0 0 0 2px ${SELECT}\` : undefined`,
    count: 1,
    why: '时间线上选中的转场：白框 → 橙框',
  },
  {
    id: 'timeline-selected-trim',
    file: MAIN,
    find: 'const outlineBorder = outlineShapes.length > 0 ? 0 : `2px solid ${WHITE}`;',
    replace: `const outlineBorder = outlineShapes.length > 0 ? 0 : \`2px solid ${SELECT}\`;`,
    count: 1,
    why: '选中元件条两头的裁切框：白 → 橙',
  },
  {
    id: 'timeline-selected-trim-shape',
    file: MAIN,
    find: '              d: shape.path,\n              fill: "none",\n              stroke: WHITE,\n              strokeWidth: 4,',
    replace: `              d: shape.path,\n              fill: "none",\n              stroke: "${SELECT}",\n              strokeWidth: 4,`,
    count: 2,
    why: '带转场的元件条选中时的轮廓、拖两头时的裁切轮廓：白 → 橙',
  },
  {
    id: 'tab-selected-mark',
    file: MAIN,
    find: 'borderTop: selected ? "2px solid " + BLUE : BORDER_TRANSPARENT_2PX,',
    replace: 'borderTop: selected ? "2px solid " + WHITE : BORDER_TRANSPARENT_2PX,\n    fontWeight: selected ? 600 : undefined,',
    count: 1,
    why: '标签页（合成标签、右栏标题）选中标记用 Ink，同网页的标签；橙色不给“当前在哪页”',
  },
  {
    id: 'menu-popover',
    file: SHARED,
    find: 'var menuContainer = {\n  backgroundColor: BACKGROUND,\n  position: "fixed",',
    replace: 'var menuContainer = {\n  backgroundColor: "var(--vc-studio-raised, #131418)",\n  border: "1px solid var(--vc-studio-line, rgba(255, 255, 255, 0.07))",\n  borderRadius: 12,\n  overflow: "hidden",\n  position: "fixed",',
    count: 1,
    why: '右键菜单、下拉：Raised 底、发丝线描边、12px 圆角（网页的弹出菜单同款）',
  },
  {
    id: 'menu-popover-shadow',
    file: SHARED,
    find: 'var SHADOW_TOWARDS_BOTTOM = SHADOW_BLACK_ALPHA_50_TOWARDS_BOTTOM;\nvar SHADOW_TOWARDS_TOP = SHADOW_BLACK_ALPHA_50_TOWARDS_TOP;',
    replace: 'var SHADOW_TOWARDS_BOTTOM = "var(--vc-studio-lift)";\nvar SHADOW_TOWARDS_TOP = "var(--vc-studio-lift)";',
    count: 1,
    why: '浮层投影换成网页的 --lift（上沿一道细高光 + 压暗的投影）',
  },
  {
    id: 'canvas-monitor',
    file: MAIN,
    find: '  position: "relative",\n  backgroundColor: BACKGROUND,\n  ...editorZoomGestures ? { touchAction: "none" } : {}',
    replace: '  position: "relative",\n  backgroundColor: "var(--vc-studio-monitor, #000)",\n  ...editorZoomGestures ? { touchAction: "none" } : {}',
    count: 1,
    why: '画面后面是 Monitor 纯黑（工作台 Studio 区同款），和面板的底色分开',
  },
  {
    id: 'color-picker-white',
    file: COLORS,
    find: 'var COLOR_PICKER_SATURATION_VALUE_GRADIENT = `linear-gradient(to right, ${WHITE_HEX}, ${TRANSPARENT})`;',
    replace: 'var COLOR_PICKER_SATURATION_VALUE_GRADIENT = "linear-gradient(to right, #fff, transparent)";',
    count: 1,
    why: '界面的白换成了 Ink（#eceef2），取色器的饱和度渐变要用真白，不然看到的颜色偏灰',
  },

  // ---- 字体：界面用中文黑体栈，等宽只给时间码和代码 ----
  {id: 'font-sans', file: MAIN, find: 'fontFamily: "sans-serif"', replace: SANS, count: 97, why: '界面字体'},
  {id: 'font-arial', file: MAIN, find: 'fontFamily: "Arial, Helvetica, sans-serif"', replace: SANS, count: 15, why: '时间线、检查器里写死 Arial 的字'},
  {id: 'font-sf-pro', file: MAIN, find: 'fontFamily: "SF Pro, Arial, Helvetica, sans-serif"', replace: SANS, count: 1, why: '播放时的帧率'},
  {id: 'font-arial-short', file: MAIN, find: 'fontFamily: "Arial, Helvetica"', replace: SANS, count: 1, why: '时间线视频条上的小字'},
  {
    id: 'font-timeline-label',
    file: MAIN,
    find: 'var LABEL_FONT_FAMILY = "Arial, Helvetica, sans-serif";',
    replace: 'var LABEL_FONT_FAMILY = "var(--vc-studio-sans, sans-serif)";',
    count: 1,
    why: '时间线左边的元件名',
  },
  {
    id: 'font-timeline-label-measure',
    file: MAIN,
    find: '\t\t\t\tfont-family: Arial, Helvetica, sans-serif;\n\t\t\t\tfont-size: 12px;',
    replace: '\t\t\t\tfont-family: var(--vc-studio-sans, sans-serif);\n\t\t\t\tfont-size: 12px;',
    count: 1,
    why: '量元件名宽度用的隐藏文字，和上面同一种字，不然量出来的宽度不对',
  },
  {id: 'font-mono', file: MAIN, find: 'fontFamily: "monospace"', replace: MONO, count: 35, why: '时间码、代码'},
  {id: 'font-sans-shared', file: SHARED, find: 'fontFamily: "sans-serif"', replace: SANS, count: 6, why: '菜单、按钮的字体'},
  {id: 'font-mono-shared', file: SHARED, find: 'fontFamily: "monospace"', replace: MONO, count: 6, why: '出错浮层的代码'},
  {id: 'font-sf-pro-shared', file: SHARED, find: 'fontFamily: "SF Pro Text, sans-serif"', replace: SANS, count: 2, why: '出错浮层的字'},
];

// ---- 界面文字改中文 ----
// 只改给人看的字：label、children、aria-label、提示文字、属性名（Remotion 的属性定义里的 description）；
// 元件名（<Card>）、源码位置（Main.tsx:16）、数值和单位不动。每条都带上键名或整句上下文，代码里同名的标识符、
// 拿来比较的字符串（比如裁切提示里的“Source end”、字体来源“Google Fonts”）不碰。
const key = (k, en, zh) => [`${k}: ${JSON.stringify(en)}`, `${k}: ${JSON.stringify(zh)}`];
const str = (en, zh) => [JSON.stringify(en), JSON.stringify(zh)];
const desc = (en, zh) => key('description', en, zh);
const label = (en, zh) => key('label', en, zh);
const text = (en, zh) => key('children', en, zh);
const aria = (en, zh) => key('"aria-label"', en, zh);

// 属性名：Remotion 给 Sequence 定义的公共属性（检查器、时间线展开的属性行都显示它）
const FIELD_NAMES = [
  ['Captions', '字幕'], ['Transform origin', '变换中心'], ['Offset', '偏移'], ['Scale', '缩放'], ['Rotation', '旋转'],
  ['Opacity', '不透明度'], ['Color', '颜色'], ['Font family', '字体'], ['Font size', '字号'], ['Line height', '行高'],
  ['Font weight', '字重'], ['Font style', '字形'], ['Text align', '对齐'], ['Letter spacing', '字间距'],
  ['Border width', '边框粗细'], ['Border style', '边框样式'], ['Border color', '边框颜色'], ['Border radius', '圆角'],
  ['Top left radius', '左上圆角'], ['Top right radius', '右上圆角'], ['Bottom right radius', '右下圆角'], ['Bottom left radius', '左下圆角'],
  ['Current color', '文字颜色'], ['Stroke', '描边'], ['Stroke width', '描边粗细'], ['Fill', '填充'], ['Text', '文字'],
  ['Premount For', '提前加载'], ['Crop left', '左边裁掉'], ['Crop right', '右边裁掉'], ['Crop top', '上边裁掉'], ['Crop bottom', '下边裁掉'],
  ['Hidden', '隐藏'], ['From', '从第几帧开始'], ['Duration', '时长'], ['Trim before', '开头剪掉'], ['Loop', '循环'],
  ['Playback rate', '播放速度'], ['Layout', '布局'], ['Fit', '填充方式'], ['Height', '高'], ['Width', '宽'],
  ['Source', '素材'], ['Path', '路径'], ['Pixel density', '像素密度'], ['Disabled', '停用'],
];
const MEDIA_FIELD_NAMES = [['Source', '素材'], ['Volume', '音量'], ['Playback rate', '播放速度'], ['Preserve pitch', '保持音调'], ['Pitch', '音调'], ['Muted', '静音'], ['Loop', '循环']];
// 检查器里属性的分区
const GROUPS = [
  ['source', 'Source', '素材'], ['controls', 'Controls', '属性'], ['transforms', 'Transform', '位置和变换'], ['text', 'Text', '文字'],
  ['background', 'Background', '背景'], ['border', 'Border', '边框'], ['border-radius', 'Border radius', '圆角'], ['crop', 'Crop', '裁切'], ['layout', 'Layout', '布局'],
];

// [文件, [原文, 中文], 原文出现的次数]；FIELD_NAMES 的次数在两份 remotion 里各自核对（见下面 FIELD_COUNTS）
const FIELD_COUNTS = {
  [CORE]: {Color: 3, 'Pixel density': 2, Source: 3},
  // no-react 那份只有 Sequence 用到的几项，没有的记 0（跳过）
  [CORE_NO_REACT]: Object.fromEntries(['Captions', 'Font family', 'Font size', 'Line height', 'Font weight', 'Font style', 'Text align', 'Letter spacing', 'Text', 'Loop', 'Fit', 'Height', 'Width', 'Source', 'Path', 'Pixel density', 'Disabled'].map((en) => [en, 0])),
};
const ZH = [
  ...[CORE, CORE_NO_REACT].flatMap((file) => FIELD_NAMES.map(([en, zh]) => [file, desc(en, zh), FIELD_COUNTS[file][en] ?? 1])).filter(([, , count]) => count > 0),
  ...MEDIA_FIELD_NAMES.map(([en, zh]) => [MEDIA, desc(en, zh), 2]),
  ...GROUPS.map(([id, en, zh]) => [STUDIO_SHARED, [`{ id: "${id}", label: "${en}" }`, `{ id: "${id}", label: "${zh}" }`], 1]),

  // 右栏标题
  [MAIN, ['        return "Asset";\n      }\n      return composition === null ? "Selection" : "Composition";', '        return "素材";\n      }\n      return composition === null ? "已选中" : "整个画面";'], 1],
  [MAIN, ['? "Sequences" : "Selection";', '? "多个元件" : "已选中";'], 1],
  [MAIN, ['    if (isSequenceSectionSelection(selection)) {\n      return "Sequence";', '    if (isSequenceSectionSelection(selection)) {\n      return "元件";'], 1],
  [MAIN, ['      case "keyframe":\n        return "Keyframe";\n      case "easing":\n        return "Easing";\n      case "guide":\n        return "Guide";', '      case "keyframe":\n        return "关键帧";\n      case "easing":\n        return "变化曲线";\n      case "guide":\n        return "参考线";'], 1],
  // 检查器的分区和整个画面的基本信息
  [MAIN, label('Actions', '操作'), 5],
  [MAIN, label('Metadata', '基本信息'), 1],
  [MAIN, ['label: readOnlyStudio ? "Props" : "Default Props",', 'label: "参数",'], 1],
  [MAIN, label('Visual Controls', '可调项'), 1],
  [MAIN, label('Effects', '效果'), 2],
  [MAIN, ['  durationInFrames: "Duration",\n  fps: "Frame rate",\n  height: "Height",\n  width: "Width"', '  durationInFrames: "时长",\n  fps: "帧率",\n  height: "高",\n  width: "宽"'], 1],
  [MAIN, text('Dimensions', '尺寸'), 1],
  [MAIN, label('Dimensions', '尺寸'), 2],
  [MAIN, text('Frame rate', '帧率'), 1],
  [MAIN, ['video.push({ label: "Frame rate",', 'video.push({ label: "帧率",'], 1],
  [MAIN, text('Duration', '时长'), 1],
  [MAIN, label('Duration', '时长'), 2],
  [MAIN, aria('Choose dimension preset', '选常用尺寸'), 1],
  [MAIN, aria('Choose frame rate preset', '选常用帧率'), 1],
  [MAIN, aria('Choose duration preset', '选常用时长'), 1],
  [MAIN, label('Square', '方形'), 1],
  [MAIN, label('Timecode', '时间码'), 1],
  [MAIN, label('Frames', '帧数'), 1],
  [MAIN, ['=== 1 ? "frame" : "frames"', '=== 1 ? "帧" : "帧"'], 3],
  [MAIN, ['invalidMessage: "Enter a duration such as 5s, 1:30, or 150f.",', 'invalidMessage: "填时长，比如 5s、1:30 或 150f",'], 1],
  [MAIN, ['label: timelineEnd === null ? "Match timeline" : `Match timeline (', 'label: timelineEnd === null ? "和时间线一样长" : `和时间线一样长 ('], 1],
  [MAIN, ['label: `Match current time (', 'label: `到播放头为止 ('], 1],
  // 位置和变换
  [MAIN, str('Align left', '靠左'), 2],
  [MAIN, str('Align center horizontally', '水平居中'), 2],
  [MAIN, str('Align right', '靠右'), 2],
  [MAIN, str('Align top', '靠上'), 2],
  [MAIN, str('Align center vertically', '垂直居中'), 2],
  [MAIN, str('Align bottom', '靠下'), 2],
  [MAIN, ['"3D controls are required by the current transform values" : show3DTransformControls ? "Hide 3D controls" : "Show 3D controls";', '"现在的变换用到了 3D，3D 控件不能收起" : show3DTransformControls ? "收起 3D 控件" : "显示 3D 控件";'], 1],
  [MAIN, ['? "A static border radius is required to use individual corners" : "All four corners must have the same static value" : borderRadiusUsesShorthand ? "Use individual corner radii" : "Use one border radius value";', '? "圆角要先是一个固定值，才能分开调四个角" : "四个角要是同一个固定值，才能合成一个" : borderRadiusUsesShorthand ? "四个角分开调" : "四个角一起调";'], 1],
  [MAIN, aria('Offset X', '横向偏移'), 1],
  [MAIN, aria('Offset Y', '纵向偏移'), 1],
  [MAIN, aria('Offset Z', '前后偏移'), 1],
  [MAIN, ['`Offset ${["X", "Y", "Z"][axis]}`', '`偏移 ${["X", "Y", "Z"][axis]}`'], 1],
  [MAIN, aria('Scale X', '横向缩放'), 1],
  [MAIN, aria('Scale Y', '纵向缩放'), 1],
  [MAIN, aria('Scale Z', '前后缩放'), 1],
  [MAIN, ['linked ? "Unlink scale axes" : "Link scale axes";', 'linked ? "横竖分开调" : "横竖一起调";'], 1],
  [MAIN, aria('Transform origin X', '变换中心（横向）'), 1],
  [MAIN, aria('Transform origin Y', '变换中心（纵向）'), 1],
  [MAIN, aria('Transform origin Z', '变换中心（前后）'), 1],
  [MAIN, ['isCssRotation ? "Rotation Z" : "Rotation angle"', 'isCssRotation ? "旋转" : "旋转角度"'], 1],
  [MAIN, ['"aria-label": `Rotation ${rotationLabel}`', '"aria-label": `旋转 ${rotationLabel}`'], 1],
  // 关键帧、属性值
  [MAIN, ['hasKeyframeAtCurrentFrame ? "Remove keyframe" : "Add keyframe";', 'hasKeyframeAtCurrentFrame ? "去掉这个关键帧" : "在这里加关键帧";'], 1],
  [MAIN, str('Previous keyframe', '上一个关键帧'), 2],
  [MAIN, str('Next keyframe', '下一个关键帧'), 2],
  [MAIN, ['  if (value === undefined) {\n    return "unset";\n  }\n  switch (fieldSchema.type) {', '  if (value === undefined) {\n    return "未设置";\n  }\n  switch (fieldSchema.type) {'], 1],
  [MAIN, ['`Default (${formatted})`', '`默认 (${formatted})`'], 2],
  [MAIN, ['return "Mixed";', 'return "不一样";'], 1],
  [MAIN, text('Mixed', '不一样'), 1],
  [MAIN, text('Mixed · ', '不一样 · '), 1],
  [MAIN, aria('Set a value for all selected sequences', '给选中的元件统一设一个值'), 1],
  [MAIN, ['"aria-description": "Type to set all values; drag to adjust each value",', '"aria-description": "输入数字统一设；拖动各自调",'], 1],
  // 检查器的空状态和提示
  [MAIN, text('Source controls unavailable', '源码里改不了这个元件'), 1],
  [MAIN, text('Sequence inspector unavailable', '这个元件现在看不了'), 2],
  [MAIN, text('Studio server disconnected', '工作台已经断开'), 3],
  [MAIN, text('Inspector unavailable', '这里现在看不了'), 1],
  [MAIN, text('Sequence controls unavailable', '这些元件现在看不了'), 1],
  [MAIN, text('No shared controls', '选中的元件没有共同的属性'), 1],
  [MAIN, str('Studio is read-only', '现在只能看，不能改'), 5],
  // 元件的“操作”
  [MAIN, text('Split', '在这里切开'), 2],
  [MAIN, text('Split selected', '切开选中的'), 1],
  [MAIN, text('Duplicate', '复制一份'), 1],
  [MAIN, text('Delete', '删除'), 2],
  [MAIN, text('Unwrap', '拆掉外层'), 1],
  [MAIN, str('Unwrap: remove this element and keep its children', '拆掉外层：去掉这一层，里面的内容留着'), 1],
  [MAIN, ['label: isFrozen ? "Unfreeze" : "Freeze",', 'label: isFrozen ? "取消定格" : "定格这一帧",'], 1],
  // 时间线、右键菜单
  [MAIN, label('Duplicate', '复制一份'), 1],
  [MAIN, label('Duplicate selected', '复制选中的'), 1],
  [MAIN, label('Split', '在这里切开'), 1],
  [MAIN, str('Split at the playhead', '在播放头这里切开'), 1],
  [MAIN, label('Unwrap', '拆掉外层'), 1],
  [MAIN, ['label: isProgrammaticallyDuplicated ? "Delete all" : "Delete",', 'label: isProgrammaticallyDuplicated ? "全部删除" : "删除",'], 1],
  [MAIN, ['label: `Delete ${selectedItemCount} items`,', 'label: `删除这 ${selectedItemCount} 个`,'], 1],
  [MAIN, label('Delete', '删除'), 2],
  [MAIN, key('confirmLabel', 'Delete', '删除'), 3],
  [MAIN, key('confirmLabel', 'Duplicate', '复制一份'), 2],
  [MAIN, label('Rename...', '改名…'), 2],
  [MAIN, ['label: isProgrammaticallyDuplicated ? "Crop all" : "Crop",', 'label: isProgrammaticallyDuplicated ? "全部裁切" : "裁切",'], 2],
  [MAIN, ['label: isProgrammaticallyDuplicated ? "Rotate all" : "Rotate",', 'label: isProgrammaticallyDuplicated ? "全部旋转" : "旋转",'], 2],
  [MAIN, ['      label: copyImageLabel,', '      label: copyImageLabel === "Copy image" ? "复制图片" : "复制这一帧",'], 1],
  [MAIN, label('Show asset', '查看素材'), 1],
  [MAIN, label('Copy SVG', '复制 SVG'), 1],
  [MAIN, ['`${count} other programmatically duplicated ${count === 1 ? "instance is" : "instances are"} hidden`', '`还有 ${count} 个同样的副本没列出来`'], 1],
  [MAIN, ['`${isCollapsed ? "Expand" : "Collapse"} children of ${sequence.displayName}`', '`${isCollapsed ? "展开" : "收起"}「${sequence.displayName}」`'], 1],
  [MAIN, ['"aria-label": `${isExpanded ? "Collapse" : "Expand"} ${label}`', '"aria-label": `${isExpanded ? "收起" : "展开"}${label}`'], 1],
  [MAIN, ['"aria-label": `${expanded ? "Collapse" : "Expand"} ${label}`', '"aria-label": `${expanded ? "收起" : "展开"}${label}`'], 1],
  [MAIN, str('Drag to roll edit', '拖动调整两段的分界'), 1],
  [MAIN, str('Drag to adjust source start', '拖动调整素材从哪开始'), 2],
  [MAIN, str('Drag to trim source start', '拖动剪掉素材开头'), 1],
  [MAIN, str('Drag to trim start', '拖动剪掉开头'), 1],
  [MAIN, str('Drag to trim start without ripple', '拖动剪掉开头（后面的不跟着动）'), 1],
  [MAIN, str('Drag to change duration', '拖动改时长'), 1],
  [MAIN, label('Zoom out', '缩小'), 1],
  [MAIN, aria('Zoom out timeline', '缩小时间线'), 1],
  [MAIN, label('Zoom in', '放大'), 1],
  [MAIN, aria('Zoom in timeline', '放大时间线'), 1],
  [MAIN, ['`Timeline zoom (${roundedZoom}px/frame)`', '`时间线缩放 (${roundedZoom}px/帧)`'], 2],
  [MAIN, label('Toggle time format', '切换时间／帧数'), 1],
  [MAIN, aria('Show timeline ticks as frames', '刻度按帧数显示'), 1],
  // 合成标签页、左栏
  [MAIN, label('Close', '关闭'), 1],
  [MAIN, label('Close Others', '关闭其他'), 1],
  [MAIN, ['"aria-label": `Close ${label} tab`', '"aria-label": `关闭「${label}」`'], 1],
  [MAIN, text('Compositions', '画面'), 2],
  [MAIN, text('Assets', '素材'), 2],
  [MAIN, ['const moreActionsTitle = mode === "assets" ? "More asset actions" : "More composition actions";', 'const moreActionsTitle = "更多操作";'], 1],
  [MAIN, label('More actions', '更多操作'), 4],
  [MAIN, aria('More actions', '更多操作'), 4],
  [MAIN, key('tooltipLabel', 'More actions', '更多操作'), 1],
  [MAIN, label('Sort', '排序'), 1],
  [MAIN, label('As registered', '按代码里的顺序'), 1],
  [MAIN, label('Alphabetically', '按名字'), 1],
  [MAIN, ['label: `Copy file location`,', 'label: `复制文件位置`,'], 2],
  [MAIN, ['label: `Copy ID`,', 'label: `复制 ID`,'], 2],
  [MAIN, ['label: `Rename...`,', 'label: `改名…`,'], 2],
  [MAIN, ['label: `Duplicate...`,', 'label: `复制一份…`,'], 1],
  [MAIN, ['label: `Delete...`,', 'label: `删除…`,'], 2],
  [MAIN, label('Delete...', '删除…'), 1],
  [MAIN, label('Upload...', '上传…'), 2],
  [MAIN, label('Copy folder path', '复制文件夹路径'), 1],
  [MAIN, label('Copy absolute path', '复制完整路径'), 2],
  [MAIN, ['`Show in ${fileManagerName}`', '`在 ${fileManagerName} 里显示`'], 4],
  [MAIN, ['            "To add assets, place a file in the",\n            " ",\n            /* @__PURE__ */ jsx437("code", {\n              style: inlineCodeSnippet,\n              children: "public"\n            }),\n            " folder of your project or drag and drop a file here."', '            "这里还没有素材。要用新的图片、视频，跟数字员工说。"'], 1],
  [MAIN, ['            "To add assets, create a folder called",\n            " ",\n            /* @__PURE__ */ jsx437("code", {\n              style: inlineCodeSnippet,\n              children: "public"\n            }),\n            " in the root of your project and place a file in it."', '            "这里还没有素材。要用新的图片、视频，跟数字员工说。"'], 1],
  // 顶栏
  [MAIN, ['`${expanded ? "Close" : "Open"} compositions` : `${expanded ? "Collapse" : "Expand"} ${side} sidebar`', '`${expanded ? "关上" : "打开"}画面列表` : `${expanded ? "收起" : "展开"}${side === "left" ? "左栏" : "右栏"}`'], 1],
  [MAIN, label('Undo', '撤销'), 1],
  [MAIN, aria('Undo', '撤销'), 1],
  [MAIN, label('Redo', '重做'), 1],
  [MAIN, aria('Redo', '重做'), 1],
  // 播放条
  [MAIN, ['  if (previewSize.size === "auto") {\n    return "Fit";', '  if (previewSize.size === "auto") {\n    return "适应窗口";'], 1],
  [MAIN, ['var accessibilityLabel = "Zoom";', 'var accessibilityLabel = "画面大小";'], 1],
  [MAIN, text('Reset zoom', '恢复大小'), 1],
  [MAIN, label('In point', '起点'), 1],
  [MAIN, aria('In point', '起点'), 1],
  [MAIN, label('Out point', '终点'), 1],
  [MAIN, aria('Out point', '终点'), 1],
  [MAIN, key('"aria-description"', 'Right click to clear', '右键清掉'), 2],
  [MAIN, str('Go to beginning', '回到开头'), 2],
  [MAIN, label('Previous frame', '上一帧'), 1],
  [MAIN, aria('Go back 1 frame', '上一帧'), 1],
  [MAIN, ['label: playing ? "Pause" : "Play",', 'label: playing ? "暂停" : "播放",'], 1],
  [MAIN, ['"aria-label": playing ? "Pause" : "Play",', '"aria-label": playing ? "暂停" : "播放",'], 1],
  [MAIN, label('Next frame', '下一帧'), 1],
  [MAIN, aria('Go forward 1 frame', '下一帧'), 1],
  [MAIN, ['var accessibilityLabel2 = "Loop";', 'var accessibilityLabel2 = "循环播放";'], 1],
  [MAIN, label('Loop', '循环播放'), 1],
  [MAIN, ['const accessibilityLabel = muted ? "Unmute video" : "Mute video";', 'const accessibilityLabel = muted ? "取消静音" : "静音";'], 1],
  [MAIN, label('Mute', '静音'), 1],
  [MAIN, ['var accessibilityLabel3 = "Playback rate";', 'var accessibilityLabel3 = "播放速度";'], 1],
  [MAIN, ['const accessibilityLabel = "Show transparency as checkerboard";', 'const accessibilityLabel = "透明的地方显示棋盘格";'], 1],
  [MAIN, label('Checkerboard', '棋盘格'), 1],
  [MAIN, ['const accessibilityLabel = editorSnapping ? "Disable snapping" : "Enable snapping";', 'const accessibilityLabel = editorSnapping ? "关掉吸附" : "打开吸附";'], 1],
  [MAIN, label('Snapping', '吸附'), 1],
  [MAIN, label('Outlines', '元件轮廓'), 2],
  [MAIN, ['label: showCompositionControls ? "Rulers and Guides" : "Rulers",', 'label: showCompositionControls ? "标尺和参考线" : "标尺",'], 1],
  [MAIN, label('Pixel Grid', '像素网格'), 3],
  [MAIN, label('View options', '显示选项'), 2],
  [MAIN, aria('View options', '显示选项'), 1],
  [MAIN, ['const accessibilityLabel = "Enter fullscreen preview";', 'const accessibilityLabel = "全屏预览";'], 1],
  [MAIN, label('Fullscreen', '全屏'), 3],
  [MAIN, label('Preview Size', '画面大小'), 1],
  [MAIN, label('Playback Rate', '播放速度'), 1],
  [MAIN, label('Transparency as checkerboard', '透明的地方显示棋盘格'), 2],
  [MAIN, label('Guides', '参考线'), 1],
  [MAIN, label('Rulers', '标尺'), 1],
  // 素材预览里视频的属性（另一份定义）
  [MAIN, desc('Loop', '循环'), 2],
  [MAIN, desc('Playback rate', '播放速度'), 2],
  // 提示
  [MAIN, ['showNotification("Remotion saves automatically", 2000);', 'showNotification("改动会自动保存", 2000);'], 1],
  [MAIN, str('Copied file location to clipboard', '已复制文件位置'), 2],
  [MAIN, str('Copied composition ID', '已复制 ID'), 1],
  [MAIN, str('Copied to clipboard', '已复制'), 1],
  [MAIN, str('Copied SVG to clipboard', '已复制 SVG'), 1],
  [MAIN, aria('Pick color from screen', '从画面上取色'), 2],
];
const ZH_PATCHES = ZH.map(([file, [find, replace], count], i) => ({id: `zh-${String(i + 1).padStart(3, '0')}`, file, find, replace, count, why: '界面文字改中文'}));
PATCHES.push(...ZH_PATCHES);
PATCHES.push({
  id: 'zoom-label-width',
  file: MAIN,
  find: '  return /* @__PURE__ */ jsx41(TimelineCombobox, {\n    "aria-label": accessibilityLabel,\n    tooltipDelay: 800,',
  replace: '  return /* @__PURE__ */ jsx41(TimelineCombobox, {\n    "aria-label": accessibilityLabel,\n    labelWidth: 54,\n    tooltipDelay: 800,',
  count: 1,
  why: '播放条的画面大小：“适应窗口”四个字，原来的标签宽度（32px，放 Fit／100%）放不下',
});

const countOf = (source, find) => {
  let n = 0;
  for (let at = source.indexOf(find); at !== -1; at = source.indexOf(find, at + find.length)) n++;
  return n;
};

// 模块在 node_modules 下的相对路径（'@remotion/studio/dist/esm/index-kewagct1.mjs' 这样），补丁按它认文件
const moduleKey = (resourcePath) => String(resourcePath).split(/[\\/]node_modules[\\/]/).pop().split(/[\\/]/).join('/');
const PATCHED_FILES = [...new Set(PATCHES.map((patch) => patch.file))];

// 套这个文件的补丁；对不上的跳过，交给 onMiss
const applyPatches = (source, file, onMiss = () => {}) => {
  let out = source;
  for (const patch of PATCHES) {
    if (patch.file !== file) continue;
    const found = countOf(out, patch.find);
    if (found !== patch.count) {
      onMiss(patch, found);
      continue;
    }
    out = out.split(patch.find).join(patch.replace);
  }
  return out;
};

module.exports = {PATCHES, PATCHED_FILES, applyPatches, countOf, moduleKey};
