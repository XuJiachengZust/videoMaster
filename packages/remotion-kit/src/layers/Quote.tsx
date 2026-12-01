// 原文摘录卡：像一张纸——顶上一道色条，小标签、发文机构、文件名、分隔线，下面是摘录的原文（文字或截图）和页脚小字，
// 纸下面标出处。说到哪句标哪句：荧光笔从左往右涂、划线和删除线一笔画过去、圈和框沿着字绕一圈；最后可以盖章。
// 样子按风格 quote（标注的线宽、颜色、印章按 marks）；口播包装里放在资料区（scene.ts），quote-cards 片型里放在标题条和字幕之间。
import type React from 'react';
import {AbsoluteFill, Img, Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {quoteLayout, quoteMarkMs, quoteSegments, quoteStampMs, sourceText, type ResolvedQuote} from '../lib/quote.ts';
import {fontFamilyOf} from '../font-catalog.ts';
import {withAlpha} from '../lib/color.ts';
import {clampFrames, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, type Palette} from '../look.ts';
import type {Area, Scene} from '../scene.ts';
import type {Annotation, LayoutMode, QuoteMark} from '../schema.ts';
import type {StyleSpec} from '../style.ts';
import {SourceTag} from './Inserts.tsx';
import {Mark, Stamp, markColor} from './Marks.tsx';

const drawProgress = (style: StyleSpec, frame: number, fps: number) => {
  const frames = msToFrame(style.marks.drawMs, fps);
  if (frame < 0) return 0;
  if (frames <= 0) return 1;
  return interpolate(frame, [0, frames], [0, 1], {...clampFrames, easing: (t) => 1 - (1 - t) ** 2});
};

// 文字上的一处标注：荧光笔、划线、删除线用背景色条（跨行也连着涂），圈和框用描边加锥形遮罩“画”出来
const MarkedText: React.FC<{text: string; mark: QuoteMark; style: StyleSpec; palette: Palette; progress: number}> = ({text, mark, style, palette, progress}) => {
  const type = mark.type ?? 'highlight';
  const color = markColor(style, palette, type, mark.tone);
  const p = Math.max(0, Math.min(1, progress));
  if (type === 'highlight' || type === 'underline' || type === 'strike') {
    const strip = type === 'highlight' ? '72%' : `${Math.max(3, style.marks.width * 0.8)}px`;
    const y = type === 'highlight' ? '88%' : type === 'underline' ? '100%' : '58%';
    const fill = type === 'highlight' && color.startsWith('#') ? withAlpha(color, 0.5) : color;
    return (
      <span
        style={{
          backgroundImage: `linear-gradient(${fill}, ${fill})`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${(p * 100).toFixed(2)}% ${strip}`,
          backgroundPosition: `0 ${y}`,
          paddingBottom: type === 'underline' ? '0.08em' : undefined,
        }}
      >
        {text}
      </span>
    );
  }
  const border = Math.max(3, style.marks.width * 0.75);
  const mask = `conic-gradient(from ${type === 'circle' ? -110 : -90}deg, #000 ${(p * 360).toFixed(1)}deg, transparent ${(p * 360 + 0.5).toFixed(1)}deg)`;
  return (
    <span style={{position: 'relative', display: 'inline-block', whiteSpace: 'nowrap', margin: type === 'circle' ? '0 0.22em' : '0 0.08em'}}>
      {text}
      {p > 0 ? (
        <span
          style={{
            position: 'absolute',
            left: type === 'circle' ? '-0.3em' : '-0.14em',
            right: type === 'circle' ? '-0.3em' : '-0.14em',
            top: type === 'circle' ? '-0.16em' : '0.02em',
            bottom: type === 'circle' ? '-0.12em' : '-0.02em',
            border: `${border}px solid ${color}`,
            borderRadius: type === 'circle' ? '50%' : '0.2em',
            rotate: type === 'circle' ? '-2.5deg' : undefined,
            maskImage: p < 1 ? mask : undefined,
            WebkitMaskImage: p < 1 ? mask : undefined,
            pointerEvents: 'none',
          }}
        />
      ) : null}
    </span>
  );
};

// 一张纸（不含位置）：frame 是从这张卡出现起的帧号
export const QuotePaper: React.FC<{quote: ResolvedQuote; style: StyleSpec; palette: Palette; layout: ReturnType<typeof quoteLayout>; frame: number}> = ({
  quote,
  style,
  palette,
  layout,
  frame,
}) => {
  const {fps} = useVideoConfig();
  const q = style.quote;
  const paper = solid(q.paper, palette) ?? '#FFFFFF';
  const ink = paint(q.ink, palette, {on: paper, text: true});
  const muted = paint(q.muted, palette, {on: paper, text: true});
  const accent = solid(q.accent, palette) ?? paint('accent', palette);
  const font = fontFamilyOf(q.font);
  const inner = layout.width - layout.pad * 2;
  const markFrame = (index: number) => frame - msToFrame(quoteMarkMs(quote, index) - quote.startMs, fps);
  const stampFrame = frame - msToFrame(quoteStampMs(quote) - quote.startMs, fps);
  const hasHead = Boolean(quote.label || quote.org || quote.heading);
  const segments = quote.lines ? quoteSegments(quote.lines, quote.marks as {text?: string}[]) : [];
  return (
    <div
      style={{
        position: 'relative',
        width: layout.width,
        minHeight: layout.paperHeight,
        boxSizing: 'border-box',
        backgroundColor: paper,
        borderRadius: q.radius,
        boxShadow: boxShadow(q.shadow, palette),
        overflow: 'hidden',
      }}
    >
      <div style={{height: layout.bar, backgroundColor: accent}} />
      <div style={{padding: layout.pad, paddingBottom: layout.pad + layout.stampRoom, display: 'flex', flexDirection: 'column'}}>
        {quote.label ? (
          <div
            style={{
              alignSelf: 'flex-start',
              fontFamily: fontOf(style, 'label'),
              fontSize: layout.labelSize,
              fontWeight: 700,
              lineHeight: 1.25,
              letterSpacing: 2,
              color: paint('auto', palette, {on: accent}),
              backgroundColor: accent,
              padding: `${Math.round(layout.labelSize * 0.18)}px ${Math.round(layout.labelSize * 0.5)}px`,
              borderRadius: 8,
              marginBottom: 16,
            }}
          >
            {quote.label}
          </div>
        ) : null}
        {quote.org ? <div style={{fontFamily: font, fontSize: layout.orgSize, fontWeight: 500, lineHeight: 1.4, color: muted, marginBottom: 6}}>{quote.org}</div> : null}
        {quote.heading ? (
          <div style={{fontFamily: font, fontSize: layout.headingSize, fontWeight: 800, lineHeight: 1.35, color: ink, whiteSpace: 'nowrap'}}>{quote.heading}</div>
        ) : null}
        {hasHead ? <div style={{height: 3, margin: '26px 0', backgroundColor: paint(q.muted, palette, {opacity: 0.22})}} /> : null}
        {quote.lines
          ? segments.map((line, i) => (
              <p
                key={i}
                style={{
                  margin: 0,
                  marginTop: i ? layout.bodySize * 0.4 : 0,
                  fontFamily: font,
                  fontSize: layout.bodySize,
                  fontWeight: 700,
                  lineHeight: 1.55,
                  color: ink,
                  textAlign: 'justify',
                  lineBreak: 'strict',
                }}
              >
                {line.map((seg, k) =>
                  seg.mark === null ? (
                    <span key={k}>{seg.text}</span>
                  ) : (
                    <MarkedText
                      key={k}
                      text={seg.text}
                      mark={quote.marks[seg.mark] as QuoteMark}
                      style={style}
                      palette={palette}
                      progress={drawProgress(style, markFrame(seg.mark), fps)}
                    />
                  ),
                )}
              </p>
            ))
          : null}
        {quote.image && layout.image ? (
          <div style={{position: 'relative', width: inner, height: layout.image.height, borderRadius: 6, overflow: 'hidden', outline: `1px solid ${paint(q.muted, palette, {opacity: 0.25})}`}}>
            <Img src={quote.image.url} style={{position: 'absolute', left: 0, top: 0, width: inner, height: layout.image.height}} />
            {(quote.marks as Annotation[]).map((a, i) => (
              <Mark
                key={i}
                kind={a.type}
                box={{left: a.x * inner, top: a.y * layout.image!.height, width: a.w * inner, height: a.h * layout.image!.height}}
                text={a.text}
                tone={a.tone}
                style={style}
                palette={palette}
                frame={markFrame(i)}
              />
            ))}
          </div>
        ) : null}
        {quote.footnote ? (
          <div style={{marginTop: 30, fontFamily: font, fontSize: layout.footSize, lineHeight: 1.4, color: muted}}>{quote.footnote}</div>
        ) : null}
      </div>
      {quote.stamp ? (
        <div style={{position: 'absolute', right: layout.pad * 0.4, bottom: layout.pad * 0.3, width: layout.width * 0.4, height: 150}}>
          <Stamp
            text={quote.stamp.text}
            box={{left: 0, top: 0, width: layout.width * 0.4, height: 150}}
            color={markColor(style, palette, 'stamp', quote.stamp.tone)}
            style={style}
            frame={stampFrame}
          />
        </div>
      ) : null}
    </div>
  );
};

// 放好位置的一张卡（纸 + 下面的出处），在 area 里水平居中、垂直居中；frames 是这张卡的总帧数
export const QuoteCardView: React.FC<{quote: ResolvedQuote; style: StyleSpec; palette: Palette; area: Area; frames: number}> = ({
  quote,
  style,
  palette,
  area,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps, width: canvasWidth} = useVideoConfig();
  const layout = quoteLayout(style, quote, area, canvasWidth - 60);
  const shown = layout.height * layout.scale;
  const top = area.top + Math.max(0, (area.bottom - area.top - shown) / 2);
  const enter = animate(style.quote.enter, style.motion, frame, fps, frames);
  return (
    <div
      style={{
        position: 'absolute',
        left: (canvasWidth - layout.width) / 2,
        top,
        width: layout.width,
        transformOrigin: 'top center',
        scale: String(layout.scale),
        rotate: `${style.quote.rotate}deg`,
        ...enter,
      }}
    >
      <QuotePaper quote={quote} style={style} palette={palette} layout={layout} frame={frame} />
      <div style={{display: 'flex', justifyContent: 'center', marginTop: 16}}>
        <SourceTag text={sourceText(quote.source)} style={style} palette={palette} css={{fontSize: layout.sourceSize, maxWidth: layout.width}} />
      </div>
    </div>
  );
};

// 口播包装里的摘录卡：放进资料区；真人全屏时先盖一层底色（quote.backdrop）把人压下去
const QuoteScene: React.FC<{quote: ResolvedQuote; style: StyleSpec; palette: Palette; area: Area; mode: LayoutMode; frames: number}> = ({
  quote,
  style,
  palette,
  area,
  mode,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const backdrop = mode === 'full' ? solid(style.quote.backdrop, palette) : null;
  const fade = Math.max(1, msToFrame(250, fps));
  const dim = interpolate(frame, [0, fade, frames - fade, frames], [0, 1, 1, 0], clampFrames);
  return (
    <AbsoluteFill>
      {backdrop && style.quote.backdropOpacity > 0 ? (
        <AbsoluteFill style={{backgroundColor: backdrop, opacity: style.quote.backdropOpacity * dim}} />
      ) : null}
      <QuoteCardView quote={quote} style={style} palette={palette} area={area} frames={frames} />
    </AbsoluteFill>
  );
};

export const QuotesLayer: React.FC<{quotes: ResolvedQuote[]; scene: Scene; style: StyleSpec; palette: Palette}> = ({quotes, scene, style, palette}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {quotes.map((quote, index) => {
        const from = msToFrame(quote.startMs, fps);
        const frames = msToFrame(quote.endMs, fps) - from;
        if (frames <= 0) return null;
        return (
          <Sequence key={index} name={`原文摘录 ${index + 1}`} from={from} durationInFrames={frames} premountFor={fps}>
            <QuoteScene quote={quote} style={style} palette={palette} area={scene.areaFor(quote)} mode={scene.modeAt(quote.startMs)} frames={frames} />
          </Sequence>
        );
      })}
    </>
  );
};
