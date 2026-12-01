// 带描边、外描边、阴影的文字。外描边用叠两层的办法：底层描粗边当外圈，上层描细边，互不打架。
import type React from 'react';
import {strokeCss, type Palette} from '../look.ts';
import type {ColorRef} from '../style.ts';

type Props = {
  look: {stroke: {color: ColorRef; width: number}; outline: {color: ColorRef; width: number}; shadow: 'none' | 'soft' | 'hard' | 'glow'};
  palette: Palette;
  // 描边宽度是按这个字号给的
  refFontSize: number;
  color: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
};

export const StyledText: React.FC<Props> = ({look, palette, refFontSize, color, style, children}) => {
  const {front, back} = strokeCss(look, palette, refFontSize);
  return (
    <div style={{position: 'relative', ...style}}>
      {back ? (
        <div aria-hidden style={{position: 'absolute', inset: 0, ...back}}>
          {children}
        </div>
      ) : null}
      <div style={{position: 'relative', color, ...front}}>{children}</div>
    </div>
  );
};
