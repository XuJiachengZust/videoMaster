// <Canvas> 一条视频的底：黑底铺满画面（和快速模式的 TalkingHead 一样），等主题用到的字体加载完。场景最外层用它包住所有元件（它不是可点选的元件）。
import type React from 'react';
import {useKitFonts} from '../src/fonts.ts';
import {styleFontIds} from '../src/look.ts';
import {FILL} from './runtime.tsx';
import {useTheme} from './theme.tsx';

export const Canvas: React.FC<{children?: React.ReactNode}> = ({children}) => {
  const {spec} = useTheme();
  useKitFonts(styleFontIds(spec, {quote: true}));
  return <div style={{...FILL, overflow: 'hidden', backgroundColor: '#000'}}>{children}</div>;
};
