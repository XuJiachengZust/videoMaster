// 对话里的“改前／改后”（compare 事件，docs/mvp.md“改完回到这一帧、给对比图”）：专家模式点选画面改完一处，runner 出同一帧的两张图。
// 两张并排，点开看大图（Esc、点空白处收起）；是当前对话的视频、能开工作台时，可以在工作台里跳到这一帧。两种模式都显示。
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CompareEvent } from '../api/types.ts';
import { fileUrl } from '../lib/paths.ts';
import { canOpenBench } from '../lib/studio.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { Icon } from './Icon.tsx';

const SIDES = [
  { key: 'before', label: '改前' },
  { key: 'after', label: '改后' },
] as const;

/** 大图：两张并排铺满窗口，Esc 或点空白处收起。挂到 body 上（对话里的进场动效会让 fixed 定位跟着消息走）。 */
export function CompareLightbox({ event, onClose }: { event: Pick<CompareEvent, 'before' | 'after' | 'frame'>; onClose(): void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="改前改后大图" onClick={onClose}>
      <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
        <span>{typeof event.frame === 'number' ? <>第 {event.frame} 帧</> : '改前改后'}</span>
        <button type="button" className="tool" aria-label="收起大图" title="收起（Esc）" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="lb-pair">
        {SIDES.map((s) => (
          <figure key={s.key} onClick={(e) => e.stopPropagation()}>
            <img src={fileUrl(event[s.key])} alt={s.label} />
            <figcaption>{s.label}</figcaption>
          </figure>
        ))}
      </div>
    </div>,
    document.body,
  );
}

export function CompareCard({ event }: { event: CompareEvent }) {
  const ui = useUi();
  const data = useData();
  const [big, setBig] = useState(false);
  const cid = event.content;
  const content = cid ? data.contentMap.get(cid) : undefined;
  const inBench = !!cid && cid === ui.contentId && canOpenBench(content, ui.layout) && typeof event.frame === 'number';
  return (
    <article className="art compare-card">
      <header className="art-head">
        <span className="art-kind">改前／改后</span>
        <span className="art-title">{typeof event.frame === 'number' ? `第 ${event.frame} 帧` : '这一处'}</span>
        <span className="art-tools">
          {inBench && (
            <button type="button" className="btn sm ghost" title="在视频工作台里跳到这一帧" onClick={() => ui.openBench(cid!, { frame: event.frame! })}>
              在工作台里看
            </button>
          )}
          <button type="button" className="tool" title="看大图" aria-label="看大图" onClick={() => setBig(true)}>
            <Icon name="expand" size={16} />
          </button>
        </span>
      </header>
      <div className="cmp-pair">
        {SIDES.map((s) => (
          <button key={s.key} type="button" className="cmp-shot" title="看大图" onClick={() => setBig(true)}>
            <span className="cmp-img">
              <img src={fileUrl(event[s.key])} alt={s.label} loading="lazy" />
              <span className="cmp-label">{s.label}</span>
            </span>
          </button>
        ))}
      </div>
      {big && <CompareLightbox event={event} onClose={() => setBig(false)} />}
    </article>
  );
}
