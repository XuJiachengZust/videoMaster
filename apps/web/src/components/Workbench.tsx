// 视频工作台（专家模式的视频才有，docs/mvp.md“视频工作台”）：右边一大块嵌 runner 起的 Remotion Studio（逐帧看、时间线、属性都是 Studio 自带的），
// 对话收窄在左边照常用。打开时 POST open 拿地址，收起时 POST close；开着时每秒查一次选中，Studio 里新选了一个元件，
// 就在输入框里加一个“画面”引用标签（不自动发送，也不抢焦点）。版本列表只读，放在顶上一个小按钮里。
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { api } from '../api/client.ts';
import type { StudioVersion } from '../api/types.ts';
import { useDismiss } from '../hooks/useDismiss.ts';
import { relativeTime } from '../lib/format.ts';
import { benchChatWidth, nextSelection, sortVersions, STUDIO_POLL_MS, versionFiles, versionName } from '../lib/studio.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { Icon } from './Icon.tsx';

type Phase = 'opening' | 'ready' | 'stopped' | 'failed';

interface Props {
  contentId: string;
  /** 要 Studio 跳到的帧：n 每次加一（同一帧点两次也跳） */
  seek: { frame: number; n: number } | null;
  /** 拖动分隔条：对话栏的新宽度 */
  onResize(width: number, done: boolean): void;
}

const VERSIONS_POLL_MS = 10_000;

function Versions({ contentId }: { contentId: string }) {
  const data = useData();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<StudioVersion[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  // 每轮结束（data.version 变）、打开列表时重拉；runner 在一轮结束、出完对比图之后才存版本，所以工作台开着时每 10 秒再拉一次。
  // 拉不到就不显示这个按钮
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), VERSIONS_POLL_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let alive = true;
    api.studioVersions(contentId).then(
      (v) => alive && setList(sortVersions(v)),
      () => alive && setList(null),
    );
    return () => {
      alive = false;
    };
  }, [contentId, data.version, open, tick]);
  if (!list?.length) return null;
  return (
    <div className="bench-versions" ref={box}>
      <button type="button" className="bench-btn" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)} title="每轮改动后自动存一版">
        版本 <span className="tc">{versionName(list[0].version)}</span>
      </button>
      {open && (
        <div className="bench-pop" role="dialog" aria-label="版本">
          <p className="bench-pop-head">每轮改动后自动存一版，要回到哪一版跟数字员工说</p>
          <ul>
            {list.map((v, i) => (
              <li key={v.version} title={v.files.join('\n') || undefined}>
                <span className="tc">{versionName(v.version)}</span>
                <span className="when">{relativeTime(v.at || undefined)}</span>
                <span className="what">{versionFiles(v)}</span>
                {i === 0 && <span className="now">现在</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function VideoWorkbench({ contentId, seek, onResize }: Props) {
  const ui = useUi();
  const [phase, setPhase] = useState<Phase>('opening');
  const [url, setUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [dragging, setDragging] = useState(false);
  const seen = useRef<number | null | undefined>(undefined);
  const addRef = useRef(ui.addRef);
  addRef.current = ui.addRef;

  // 打开（或复用）Studio
  useEffect(() => {
    let alive = true;
    setPhase('opening');
    setLoaded(false);
    seen.current = undefined;
    api.studioOpen(contentId).then(
      (r) => {
        if (!alive) return;
        setUrl(r.url);
        setPhase('ready');
      },
      (err) => {
        // 原始原因只进控制台；界面上只说没打开、可以再试
        console.warn('[video-core] 工作台没打开：', err);
        if (alive) setPhase('failed');
      },
    );
    return () => {
      alive = false;
    };
  }, [contentId, attempt]);

  // 开着时每秒查一次：还在不在、选中了什么（选中变了就加一个画面引用）
  useEffect(() => {
    if (phase !== 'ready') return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (typeof document === 'undefined' || !document.hidden) {
        try {
          const st = await api.studio(contentId);
          if (!alive) return;
          // 被关掉了（runner 同时最多留两个，或者别处关了）；还在起的接着等
          if (!st.running && !st.starting) {
            setPhase('stopped');
            return;
          }
          if (st.url) setUrl((u) => (u === st.url ? u : st.url));
          const next = nextSelection(seen.current, st, contentId);
          seen.current = next.seen;
          if (next.ref) addRef.current(next.ref, { nudge: true });
        } catch {
          /* 下一秒再查 */
        }
      }
      if (alive) timer = setTimeout(tick, STUDIO_POLL_MS);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [phase, contentId]);

  // 对话里点了画面引用：跳到那一帧
  useEffect(() => {
    if (!seek || phase !== 'ready') return;
    api.studioSeek(contentId, seek.frame).catch((err) => console.warn('[video-core] 工作台跳帧没成：', err));
  }, [seek, phase, contentId]);

  // 输入框里有这条视频的画面引用（还没发出）时，提示换成“说说要怎么改”
  const picked = ui.refs.some((r) => r.type === 'frame' && r.id === contentId);

  // 分隔条：拖的时候盖一层透明的板，鼠标不会掉进 Studio 的 iframe 里
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(true);
    const move = (ev: PointerEvent) => onResize(benchChatWidth(ev.clientX, window.innerWidth), false);
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragging(false);
      onResize(benchChatWidth(ev.clientX, window.innerWidth), true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <section className="bench" aria-label="视频工作台">
      <div className="bench-split" role="separator" aria-orientation="vertical" aria-label="拖动调整对话和工作台的宽度" onPointerDown={onDown} />
      {dragging && <div className="bench-drag" />}
      <header className="bench-head">
        <b>视频工作台</b>
        <span className="bench-hint">{picked ? '选中的画面在输入框里，说说要怎么改' : '在画面上点一个元件，它会出现在输入框里'}</span>
        <Versions contentId={contentId} />
        <button type="button" className="tool" title="重新载入工作台" aria-label="重新载入工作台" disabled={phase !== 'ready'} onClick={() => {
          setLoaded(false);
          setReload((n) => n + 1);
        }}>
          <Icon name="reload" size={16} />
        </button>
        <button type="button" className="tool" title="收起工作台" aria-label="收起工作台" onClick={ui.closeBench}>
          <Icon name="close" size={17} />
        </button>
      </header>
      <div className="bench-stage">
        {phase === 'ready' && url && (
          <iframe
            key={`${url}#${reload}`}
            className={loaded ? 'on' : ''}
            src={url}
            title="视频工作台"
            allow="clipboard-read; clipboard-write; fullscreen; autoplay"
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
          />
        )}
        {(phase === 'opening' || (phase === 'ready' && !loaded)) && (
          <div className="bench-note">
            <span className="tally" />
            正在打开视频工作台…
          </div>
        )}
        {(phase === 'failed' || phase === 'stopped') && (
          <div className="bench-note">
            <span>{phase === 'stopped' ? '工作台已经关上了' : '工作台没打开，可以再试一次'}</span>
            <button type="button" className="btn sm" onClick={() => setAttempt((n) => n + 1)}>
              {phase === 'stopped' ? '重新打开' : '再试一次'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
