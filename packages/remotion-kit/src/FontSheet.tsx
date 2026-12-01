// 字体样张（vc-render --font-sheet）：一张 1080×1920 的图，列出字体库每款字体的编号、名字、适合做什么和两句样例。
// 字体文件缺失时那一行照样画（用的是退回的系统字体），并标出“缺字体文件”。
import type React from 'react';
import {AbsoluteFill} from 'remotion';
import {FONT_CATALOG, FONT_IDS, fontFamilyOf, isKitFontAvailable, useKitFonts} from './fonts.ts';

const BIG = '老板做口播的三个误区';
const SMALL = '平均每天吃 12 种以上食物，涨了 37%';
const INK = '#1B1B1F';
const MUTED = '#6E6A63';
const ACCENT = '#E8572A';

export const FontSheet: React.FC = () => {
  useKitFonts(FONT_IDS);
  const label = fontFamilyOf('sans');
  const rowHeight = 205;
  return (
    <AbsoluteFill style={{backgroundColor: '#F4F1EA', fontFamily: label, color: INK}}>
      <div style={{position: 'absolute', left: 64, top: 56, right: 64}}>
        <div style={{fontSize: 64, fontWeight: 900, letterSpacing: 2}}>字体库</div>
        <div style={{marginTop: 8, fontSize: 28, color: MUTED}}>
          8 款开源中文字体，SIL OFL 1.1 授权，可以商用；风格里写编号
        </div>
      </div>
      {FONT_IDS.map((id, index) => {
        const info = FONT_CATALOG[id];
        const missing = !isKitFontAvailable(id);
        return (
          <div
            key={id}
            style={{
              position: 'absolute',
              left: 48,
              right: 48,
              top: 212 + index * rowHeight,
              height: rowHeight - 16,
              boxSizing: 'border-box',
              padding: '14px 30px',
              backgroundColor: '#FFFFFF',
              borderRadius: 22,
              boxShadow: '0 6px 18px rgba(40, 32, 20, 0.08)',
              overflow: 'hidden',
            }}
          >
            <div style={{display: 'flex', alignItems: 'center', gap: 14, fontSize: 26, lineHeight: 1.2, whiteSpace: 'nowrap'}}>
              <span
                style={{
                  fontFamily: fontFamilyOf('mono'),
                  fontSize: 22,
                  fontWeight: 700,
                  color: '#FFFFFF',
                  backgroundColor: INK,
                  borderRadius: 8,
                  padding: '3px 10px',
                }}
              >
                {id}
              </span>
              <span style={{fontWeight: 800}}>{info.name}</span>
              <span style={{color: MUTED, fontSize: 22, overflow: 'hidden', textOverflow: 'ellipsis'}}>{info.use.split('：')[0]}</span>
              {missing ? <span style={{marginLeft: 'auto', color: ACCENT, fontWeight: 800}}>缺字体文件，显示的是系统字体</span> : null}
            </div>
            <div style={{display: 'flex', alignItems: 'baseline', gap: 28, marginTop: 8, whiteSpace: 'nowrap'}}>
              <span style={{fontFamily: fontFamilyOf(id), fontSize: 72, fontWeight: 800, lineHeight: 1.2}}>{BIG}</span>
            </div>
            <div style={{fontFamily: fontFamilyOf(id), fontSize: 30, fontWeight: 500, color: '#3B3A36', marginTop: 2, whiteSpace: 'nowrap'}}>{SMALL}</div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
