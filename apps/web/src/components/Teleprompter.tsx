// 全屏提词器：取录制指引里的“分段提词稿”（没有就用口播稿），黑底大字，自动往上走。
// 空格开始／暂停，↑↓ 调速度，+− 调字号，M 镜像（配提词器玻璃用），Esc 退出。
import { useEffect, useMemo, useRef, useState } from 'react';
import { parsePrompter } from '../lib/artifacts.ts';
import { useData } from '../state/data.tsx';
import { useFileText } from './FileDoc.tsx';
import { Icon } from './Icon.tsx';

export function Teleprompter({ contentId, onClose }: { contentId: string; onClose(): void }) {
  const data = useData();
  const guide = useFileText(`operations/contents/${contentId}/recording-guide.md`);
  const script = useFileText(`operations/contents/${contentId}/script.md`);
  const segs = useMemo(() => parsePrompter(guide.text ?? null, script.text ?? null), [guide.text, script.text]);
  const loading = (guide.text === undefined && !guide.error) || (script.text === undefined && !script.error);
  const title = data.contentMap.get(contentId)?.title || contentId;
  const box = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(3);
  const [size, setSize] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 760 ? 30 : 46));
  const [mirror, setMirror] = useState(false);
  const pos = useRef(0);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const el = box.current;
      if (el) {
        // 速度 1–9 档：每秒 12–108 像素
        pos.current = Math.min(el.scrollHeight, (pos.current || el.scrollTop) + ((now - last) / 1000) * speed * 12);
        el.scrollTop = pos.current;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) setPlaying(false);
      }
      last = now;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === 'ArrowUp') setSpeed((s) => Math.min(9, s + 1));
      else if (e.key === 'ArrowDown') setSpeed((s) => Math.max(1, s - 1));
      else if (e.key === '+' || e.key === '=') setSize((s) => Math.min(80, s + 4));
      else if (e.key === '-') setSize((s) => Math.max(22, s - 4));
      else if (e.key === 'm' || e.key === 'M') setMirror((m) => !m);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="prompter" role="dialog" aria-modal="true" aria-label={`提词器：${title}`}>
      <div className="prompter-guide" aria-hidden="true" />
      <div className="prompter-scroll" ref={box} onScroll={(e) => !playing && (pos.current = e.currentTarget.scrollTop)} style={{ fontSize: size }}>
        <div className={'prompter-text' + (mirror ? ' mirror' : '')}>
          <div className="prompter-pad" />
          {loading && <p className="prompter-note">正在取稿子…</p>}
          {!loading && !segs.length && <p className="prompter-note">这条视频还没有提词稿。让数字员工先写录制指引。</p>}
          {segs.map((s, i) => (
            <section key={i} className="pt-seg">
              <h3>
                {s.label}
                {s.note && <span>{s.note}</span>}
              </h3>
              {s.beats.map((b, j) => (
                <p key={j}>{b.map((piece, k) => (piece.strong ? <strong key={k}>{piece.text}</strong> : <span key={k}>{piece.text}</span>))}</p>
              ))}
            </section>
          ))}
          <div className="prompter-pad" />
        </div>
      </div>
      <div className="prompter-bar">
        <span className="pt-title">{title}</span>
        <button type="button" className="pt-btn main" onClick={() => setPlaying(!playing)} aria-label={playing ? '暂停' : '开始'}>
          <Icon name={playing ? 'pause' : 'play'} size={20} />
          {playing ? '暂停' : '开始'}
        </button>
        <label className="pt-ctl">
          速度
          <input type="range" min={1} max={9} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
        </label>
        <span className="pt-ctl">
          字号
          <button type="button" className="pt-btn" onClick={() => setSize((s) => Math.max(22, s - 4))} aria-label="字小一点">
            −
          </button>
          <button type="button" className="pt-btn" onClick={() => setSize((s) => Math.min(80, s + 4))} aria-label="字大一点">
            +
          </button>
        </span>
        <button type="button" className={'pt-btn' + (mirror ? ' on' : '')} onClick={() => setMirror(!mirror)} title="镜像（配提词器玻璃用）">
          <Icon name="mirror" size={18} />
        </button>
        <button type="button" className="pt-btn" onClick={onClose} aria-label="退出提词器">
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  );
}
