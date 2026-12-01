// 画布和安全区。坐标都按 1080×1920。字体见 font-catalog.ts。
// 抖音界面遮挡（见仓库的 template/platforms/douyin.md）：顶部约 220px、底部约 380px，右侧有按钮栏。
import type {StyleSpec} from './style.ts';

export const LAYOUT = {
  width: 1080,
  height: 1920,
  // 文字左右至少留这么宽
  side: 90,
  // 顶部遮挡线、底部遮挡线
  safeTop: 220,
  safeBottom: 1540,
  // 字幕行的左沿和最大宽度（x 108–972），避开右侧按钮栏
  captionLeft: 108,
  captionWidth: 864,
  // 画中画卡片下沿最低到这里
  pipBottom: 1270,
} as const;

export const TEXT_WIDTH = LAYOUT.width - LAYOUT.side * 2;

// 字幕区（含字幕底）的上沿：画中画、插入说明、字卡都放在它上面
export const captionsTop = (style: StyleSpec) => {
  const {captions} = style;
  const pad = captions.background.type === 'none' ? 0 : captions.fontSize * 0.3;
  return captions.y - captions.fontSize * 0.7 - pad;
};

export const msToFrame = (ms: number, fps: number) => Math.round((ms / 1000) * fps);

export const clampFrames = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
