// 关系图（props.diagrams）：人、数字员工、文件、普通节点和带箭头的连线；节点一个个出来，线从起点画到终点，再出说明。
// 放在资料区（scene.areaFor）：真人全屏时垫一块底（diagram.panel），头像、分屏版式时直接画在背景上。样子按风格 diagram。
import type React from 'react';
import {Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {luminance} from '../lib/color.ts';
import {diagramLayers, layoutDiagram, widestRow} from '../lib/diagram.ts';
import {textUnits} from '../lib/text.ts';
import {diagramTimes} from '../lib/timing.ts';
import {clampFrames, msToFrame} from '../layout.ts';
import {animate, boxShadow, fontOf, paint, solid, type Palette} from '../look.ts';
import type {Area, Scene} from '../scene.ts';
import type {DiagramInput, LayoutMode} from '../schema.ts';
import type {StyleSpec} from '../style.ts';

type Kind = NonNullable<DiagramInput['nodes'][number]['kind']>;

const Icon: React.FC<{kind: Kind; size: number; color: string; cut: string}> = ({kind, size, color, cut}) => (
  <svg width={size} height={size} viewBox="0 0 24 24">
    {kind === 'person' ? (
      <>
        <circle cx="12" cy="8.6" r="4.3" fill={color} />
        <path d="M3.8 21c0-4.6 3.7-7.6 8.2-7.6s8.2 3 8.2 7.6z" fill={color} />
      </>
    ) : kind === 'ai' ? (
      <>
        <path d="M12 3.2v3.2" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="12" cy="3" r="1.6" fill={color} />
        <rect x="4" y="7.2" width="16" height="12.6" rx="3.6" fill={color} />
        <circle cx="9" cy="13.4" r="1.9" fill={cut} />
        <circle cx="15" cy="13.4" r="1.9" fill={cut} />
        <path d="M2 12v3.4M22 12v3.4" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      </>
    ) : (
      <>
        <path d="M6.5 2.8h7.6l4.4 4.4v13a1 1 0 0 1-1 1H6.5a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1z" fill={color} />
        <path d="M14 2.8v4.6h4.6" fill="none" stroke={cut} strokeWidth="1.2" />
        <path d="M8.5 11.5h7M8.5 14.6h7M8.5 17.7h4.6" stroke={cut} strokeWidth="1.4" strokeLinecap="round" />
      </>
    )}
  </svg>
);

export const DiagramView: React.FC<{diagram: DiagramInput; style: StyleSpec; palette: Palette; frames: number; area: Area; mode: LayoutMode}> = ({
  diagram,
  style,
  palette,
  frames,
  area,
  mode,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const d = style.diagram;
  const panelHex = mode === 'full' ? solid(d.panel, palette) : null;
  const pad = panelHex ? 40 : 12;
  const box = {left: 60, top: area.top, width: 960, height: area.bottom - area.top};
  const titleSize = Math.min(Math.round(d.fontSize * 1.3), 58);
  const titleH = diagram.title ? titleSize * 1.6 : 0;
  const graph = {left: pad, top: pad + titleH, width: box.width - pad * 2, height: box.height - pad * 2 - titleH};
  // 节点大小：每列宽放得下图标，每行高放得下图标和下面一行名字。自动排时上下排、左右排哪个节点大用哪个
  const sizeFor = (columns: number, rows: number) =>
    Math.min(d.nodeSize, graph.width / (columns * 1.35), (graph.height / rows - d.fontSize * 1.35) / 1.2);
  const manual = diagram.nodes.every((n) => n.x !== undefined);
  const {layers, breadth} = diagramLayers(diagram.nodes, diagram.links);
  const across = !manual && sizeFor(layers, breadth) > sizeFor(breadth, layers);
  const positions = layoutDiagram(diagram.nodes, diagram.links, across ? 'across' : 'down');
  const grid = manual ? widestRow(positions.values()) : across ? {widest: layers, rows: breadth} : {widest: breadth, rows: layers};
  const size = Math.max(56, sizeFor(grid.widest, grid.rows));
  const column = graph.width / grid.widest;
  const labelSize = (label: string) => Math.max(22, Math.min(d.fontSize, (column * 0.92) / Math.max(textUnits(label), 1)));
  const times = diagramTimes(style, diagram);
  const since = (ms: number) => frame - msToFrame(ms - diagram.startMs, fps);
  // 浅色字直接压在画面或背景上时加一点投影
  const textShadow = !panelHex && luminance(solid(d.textColor, palette) ?? '#FFFFFF') > 0.4 ? '0 2px 10px rgba(0, 0, 0, 0.6)' : undefined;
  const exit = d.enter.exitMs > 0 ? interpolate(frame, [frames - msToFrame(d.enter.exitMs, fps), frames], [1, 0], clampFrames) : 1;
  const panelIn = interpolate(frame, [0, 8], [0, 1], clampFrames);

  // 节点中心（图标中心）：留出图标和下面名字的地方
  const center = (id: string) => {
    const p = positions.get(id) ?? {x: 0.5, y: 0.5};
    const label = size * 0.2 + d.fontSize * 1.35;
    return {
      x: graph.left + Math.min(Math.max(p.x * graph.width, size / 2 + 8), graph.width - size / 2 - 8),
      y: graph.top + Math.min(Math.max(p.y * graph.height, size / 2 + 6), graph.height - size / 2 - label),
    };
  };
  const radius = (kind: Kind) => (kind === 'plain' ? size * 0.36 : size / 2);
  const kindOf = (id: string): Kind => diagram.nodes.find((n) => n.id === id)?.kind ?? 'plain';

  const lineHex = paint(d.lineColor, palette);
  const labelBg = solid(d.labelBackground, palette);

  return (
    <div style={{position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height, opacity: exit}}>
      {panelHex ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: 28,
            backgroundColor: paint(d.panel, palette, {opacity: d.panelOpacity}),
            boxShadow: boxShadow('soft', palette),
            opacity: panelIn,
            scale: String(0.96 + 0.04 * panelIn),
          }}
        />
      ) : null}
      {diagram.title ? (
        <div
          style={{
            position: 'absolute',
            left: pad,
            right: pad,
            top: pad,
            fontFamily: fontOf(style, 'title'),
            fontSize: titleSize,
            fontWeight: 900,
            lineHeight: 1.3,
            color: paint(d.textColor, palette, {on: panelHex, text: true}),
            textAlign: 'center',
            whiteSpace: 'nowrap',
            textShadow,
            ...animate(d.enter, style.motion, frame, fps),
          }}
        >
          {diagram.title}
        </div>
      ) : null}
      <svg width={box.width} height={box.height} style={{position: 'absolute', left: 0, top: 0, overflow: 'visible'}}>
        {diagram.links.map((link, i) => {
          const a = center(link.from);
          const b = center(link.to);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          const head = d.lineWidth * 2.4 + 12;
          const start = {x: a.x + ux * (radius(kindOf(link.from)) + 10), y: a.y + uy * (radius(kindOf(link.from)) + 10)};
          const end = {x: b.x - ux * (radius(kindOf(link.to)) + 12), y: b.y - uy * (radius(kindOf(link.to)) + 12)};
          const drawFrames = Math.max(1, msToFrame(d.drawMs, fps));
          const p = interpolate(since(times.links[i]!), [0, drawFrames], [0, 1], {...clampFrames, easing: (t) => 1 - (1 - t) ** 2});
          if (p <= 0) return null;
          const tip = {x: start.x + (end.x - start.x) * p, y: start.y + (end.y - start.y) * p};
          const shaft = {x: tip.x - ux * head * 0.6, y: tip.y - uy * head * 0.6};
          const arrow = [
            `${tip.x},${tip.y}`,
            `${tip.x - ux * head - uy * head * 0.55},${tip.y - uy * head + ux * head * 0.55}`,
            `${tip.x - ux * head + uy * head * 0.55},${tip.y - uy * head - ux * head * 0.55}`,
          ].join(' ');
          return (
            <g key={i}>
              <line
                x1={start.x}
                y1={start.y}
                x2={shaft.x}
                y2={shaft.y}
                stroke={lineHex}
                strokeWidth={d.lineWidth}
                strokeLinecap="round"
                strokeDasharray={link.dashed ? `${d.lineWidth * 3} ${d.lineWidth * 2.6}` : undefined}
              />
              <polygon points={arrow} fill={lineHex} />
            </g>
          );
        })}
      </svg>
      {diagram.links.map((link, i) => {
        if (!link.label) return null;
        const a = center(link.from);
        const b = center(link.to);
        const t = since(times.links[i]!) - msToFrame(d.drawMs * 0.6, fps);
        if (t < 0) return null;
        const fs = Math.max(20, Math.min(d.fontSize * 0.72, 34));
        return (
          <div
            key={`label-${i}`}
            style={{
              position: 'absolute',
              left: (a.x + b.x) / 2,
              top: (a.y + b.y) / 2,
              translate: '-50% -50%',
              fontFamily: fontOf(style, 'body'),
              fontSize: fs,
              fontWeight: 700,
              lineHeight: 1.3,
              color: paint(d.labelColor, palette, {on: labelBg, text: true}),
              backgroundColor: labelBg ?? undefined,
              padding: labelBg ? `${Math.round(fs * 0.18)}px ${Math.round(fs * 0.5)}px` : 0,
              borderRadius: 999,
              whiteSpace: 'nowrap',
              opacity: interpolate(t, [0, 5], [0, 1], clampFrames),
              textShadow: labelBg ? undefined : '0 2px 8px rgba(0, 0, 0, 0.6)',
            }}
          >
            {link.label}
          </div>
        );
      })}
      {diagram.nodes.map((node, i) => {
        const at = since(times.nodes[i]!);
        if (at < 0) return null;
        const c = center(node.id);
        const kind = node.kind ?? 'plain';
        const enter = animate(d.enter, style.motion, at, fps);
        const font = labelSize(node.label);
        if (kind === 'plain') {
          const chipBg = solid(d.nodeColor, palette) ?? '#333333';
          return (
            <div
              key={node.id}
              style={{
                position: 'absolute',
                left: c.x,
                top: c.y,
                translate: '-50% -50%',
                fontFamily: fontOf(style, 'body'),
                fontSize: font,
                fontWeight: 800,
                lineHeight: 1.3,
                color: paint('auto', palette, {on: chipBg}),
                backgroundColor: chipBg,
                padding: `${Math.round(font * 0.4)}px ${Math.round(font * 0.7)}px`,
                borderRadius: Math.round(font * 0.5),
                whiteSpace: 'nowrap',
                boxShadow: boxShadow('soft', palette),
                ...enter,
              }}
            >
              {node.label}
            </div>
          );
        }
        const fill = solid(kind === 'ai' ? d.aiColor : d.nodeColor, palette) ?? '#333333';
        const ink = paint('auto', palette, {on: fill});
        return (
          <div
            key={node.id}
            style={{
              position: 'absolute',
              left: c.x - column / 2,
              top: c.y - size / 2,
              width: column,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: size * 0.12,
              ...enter,
            }}
          >
            <div
              style={{
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: fill,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: kind === 'ai' ? `0 0 0 ${Math.round(size * 0.06)}px ${paint(d.aiColor, palette, {opacity: 0.28})}, 0 0 ${Math.round(size * 0.5)}px ${paint(d.aiColor, palette, {opacity: 0.45})}` : boxShadow('soft', palette),
              }}
            >
              <Icon kind={kind} size={size * 0.6} color={ink} cut={fill} />
            </div>
            <div
              style={{
                fontFamily: fontOf(style, 'body'),
                fontSize: font,
                fontWeight: 800,
                lineHeight: 1.25,
                color: paint(d.textColor, palette, {on: panelHex, text: true}),
                whiteSpace: 'nowrap',
                textShadow,
              }}
            >
              {node.label}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const DiagramsLayer: React.FC<{diagrams: DiagramInput[]; scene: Scene; style: StyleSpec; palette: Palette; aRollFrames: number}> = ({
  diagrams,
  scene,
  style,
  palette,
  aRollFrames,
}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {diagrams.map((diagram, index) => {
        const from = msToFrame(diagram.startMs, fps);
        const frames = Math.min(msToFrame(diagram.endMs, fps), aRollFrames) - from;
        if (frames <= 0) return null;
        return (
          <Sequence key={index} name={`关系图 ${index + 1}`} from={from} durationInFrames={frames} premountFor={fps}>
            <DiagramView
              diagram={diagram}
              style={style}
              palette={palette}
              frames={frames}
              area={scene.areaFor(diagram)}
              mode={scene.modeAt(diagram.startMs)}
            />
          </Sequence>
        );
      })}
    </>
  );
};
