// vc-studio open 起的 Studio 的配色和字体（apps/web/DESIGN.md 第四版“夜场放映室”）。
// 由 index.ts 作为额外的 webpack 入口挂进 open 的打包，赶在 Studio 界面挂载之前往 <head> 里加一段样式；still、render 不带它。
//
// Studio 4.0.539 的颜色都是 :where(:root) 上的 --remotion-studio-* 变量（特意写成零优先级，留给主题盖），这里在 :root 上重设；
// patches.cjs 里换掉的写死颜色、字体改成读下面的 --vc-studio-* 变量。只设变量、只挑 Studio 自己的类名，不碰画面：
// 合成画面也渲染在这个页面里，所以不给 body、html 设字体（画面里没写字体的字会继承），也不用通配选择器。

// 网页工作台的 token（apps/web/src/styles.css），名字照抄
const TOKENS = {
  canvas: '#060709',
  shelf: '#0c0d10',
  raised: '#131418',
  raised2: '#1b1c21',
  line: 'rgba(255, 255, 255, 0.07)',
  line2: 'rgba(255, 255, 255, 0.14)',
  line3: 'rgba(255, 255, 255, 0.3)',
  faint: '#5d626b',
  muted: '#8a8f98',
  ink2: '#c0c5ce',
  ink: '#eceef2',
  monitor: '#000',
  signal: '#ff7a1a',
  signalHover: '#ff8f40',
  signalInk: '#ff9a52',
  danger: '#ff6b5e',
  sans: "'PingFang SC', 'HarmonyOS Sans SC', 'MiSans', 'Microsoft YaHei', 'Noto Sans SC', -apple-system, 'Segoe UI', sans-serif",
  mono: "'SF Mono', ui-monospace, 'JetBrains Mono', Menlo, Consolas, monospace",
} as const;

const signal = (alpha: number) => `rgba(255, 122, 26, ${alpha})`;
const t = TOKENS;

// patches.cjs 用到的变量
const OWN: Record<string, string> = {
  '--vc-studio-sans': t.sans,
  '--vc-studio-mono': t.mono,
  '--vc-studio-line': t.line,
  '--vc-studio-raised': t.raised,
  '--vc-studio-lift': 'inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 24px 56px -20px rgba(0, 0, 0, 0.85), 0 2px 8px rgba(0, 0, 0, 0.45)',
  '--vc-studio-select': t.signal,
  '--vc-studio-monitor': t.monitor,
  // 时间线上普通元件条（原来整条蓝）：比轨道底亮两档的中性灰
  '--vc-studio-sequence': '#2a2c33',
};

// Studio 自己的变量（名字见 @remotion/studio/dist/helpers/studio-css-variables.js）；没列的（白的透明度阶梯、代码高亮）照旧
const REMOTION: Record<string, string> = {
  // 底色阶梯：面板 Shelf、输入框 Raised；字 Ink → Muted → Faint
  white: t.ink,
  background: t.shelf,
  'background-transparent': 'rgba(12, 13, 16, 0)',
  'input-background': t.raised,
  'tab-hover-background': t.raised2,
  'light-color': t.ink2,
  'light-text': t.muted,
  'ruler-color': t.faint,
  'light-gray': t.ink2,
  'keyboard-shortcut-key-color': t.ink2,
  'line-color': t.raised2,
  'focus-color': t.line3,
  'notification-background': t.raised,
  'render-status-background': t.raised,
  'server-disconnected-background': t.raised,
  // 唯一的强调色：信号橙（选中框、播放头、数值、开关、拖放提示）
  blue: t.signal,
  'blue-hovered': t.signalHover,
  'blue-disabled': '#5c3214',
  'timeline-blue': t.signal,
  'timeline-playhead-color': t.signal,
  'timeline-drop-blue-alpha-12': signal(0.12),
  'timeline-drop-blue-alpha-16': signal(0.16),
  'timeline-drop-blue-alpha-75': signal(0.75),
  'timeline-marquee-blue-alpha-16': signal(0.16),
  'timeline-marquee-blue-alpha-75': signal(0.75),
  'easing-selected-background': signal(0.18),
  'selected-guide': t.signal,
  'unselected-guide': signal(0.45),
  'selected-outline-snap-color': t.signalInk,
  'info-blue': t.signalInk,
  'info-blue-background': signal(0.1),
  'info-blue-border-color': signal(0.4),
  'error-link-color': t.signalInk,
  'warning-color': t.signalInk,
  'fail-color': t.danger,
  'font-family-error-color': t.danger,
  // 时间线：轨道底比面板暗一档；选中的行是一层很淡的橙（Signal wash 叠在 Shelf 上的实色），选中的元件名是橙底深字
  'timeline-background-color': '#08090b',
  'timeline-track-separator': t.canvas,
  'timeline-negative-start-background-color': '#15161a',
  'timeline-negative-start-border-color': '#23252b',
  'timeline-selected-background-color': '#21160f',
  'timeline-selected-label-background-color': t.signal,
  // 音视频、字幕条原来是绿、紫、橙的渐变：界面几乎无色，颜色交给画面
  'timeline-audio-gradient': 'linear-gradient(#25282f, #1f2127 60%)',
  'timeline-video-gradient': 'linear-gradient(to top, #24262d, #2c2f37)',
  'timeline-captions-gradient': 'linear-gradient(to top, #24262d, #2c2f37)',
};

export const studioThemeCss = (): string => {
  const vars = [
    ...Object.entries(OWN).map(([name, value]) => `  ${name}: ${value};`),
    ...Object.entries(REMOTION).map(([name, value]) => `  --remotion-studio-${name}: ${value};`),
  ].join('\n');
  return `:root {
${vars}
  color-scheme: dark;
}
/* Remotion 打包环境给界面根节点（.css-reset，画面不在它下面）设的 Arial、纯白：换成中文黑体栈和 Ink */
html .css-reset,
html .css-reset *:not(code, pre, kbd, samp) {
  font-family: ${t.sans};
}
html .css-reset,
html .css-reset * {
  color: ${t.ink};
}
html .__remotion-info-button-container code {
  color: ${t.signalInk};
}
/* 滚动条：原来悬停时是黑色，在暗底上看不见；换成半透明白 */
html .__remotion-vertical-scrollbar:hover::-webkit-scrollbar-thumb,
html .__remotion-horizontal-scrollbar:hover::-webkit-scrollbar-thumb {
  background-color: ${t.line2};
  border-radius: 999px;
}
html .__remotion-vertical-scrollbar:hover::-webkit-scrollbar-thumb:hover,
html .__remotion-horizontal-scrollbar:hover::-webkit-scrollbar-thumb:hover {
  background-color: ${t.line3};
}
/* 面板之间的分隔条：原来是黑线，换成发丝线；拖的时候亮一档 */
html .remotion-splitter-vertical {
  background: linear-gradient(to right, transparent 25%, ${t.line} 25%, ${t.line} 75%, transparent 75%);
}
html .remotion-splitter-horizontal {
  background: linear-gradient(to bottom, transparent 25%, ${t.line} 25%, ${t.line} 75%, transparent 75%);
}
html .remotion-splitter-vertical:hover {
  background: linear-gradient(to right, transparent 25%, ${t.line3} 25%, ${t.line3} 75%, transparent 75%);
}
html .remotion-splitter-horizontal:hover {
  background: linear-gradient(to bottom, transparent 25%, ${t.line3} 25%, ${t.line3} 75%, transparent 75%);
}
`;
};

if (typeof document !== 'undefined' && !document.getElementById('vc-studio-theme')) {
  const style = document.createElement('style');
  style.id = 'vc-studio-theme';
  style.textContent = studioThemeCss();
  document.head.appendChild(style);
}
