// 元件取样子：主题 + 调用处 style 里的覆盖项，顺便等这份风格用到的字体加载完（标题、正文、标签和摘录卡的字体）。
import type React from 'react';
import {useKitFonts} from '../src/fonts.ts';
import {styleFontIds} from '../src/look.ts';
import {applyOverrides, useTheme, type OverrideFields} from './theme.tsx';

export const useLook = (fields: OverrideFields, style: React.CSSProperties | undefined) => {
  const look = applyOverrides(useTheme(), fields, style);
  useKitFonts(styleFontIds(look.spec, {quote: true}));
  return look;
};
