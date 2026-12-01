// 外壳：左栏（按视频分组的对话）、中间对话（主体）、右侧参考面板（按需打开）；⌘K、提词器、整页拖文件上传。
// 当前对话按哪种模式显示在这里算一次（lib/viewmode.ts：绑的视频是专家模式才按专家），放进 ui.viewMode；没有全局开关。
// 专家模式的视频可以开视频工作台：左边对话、右边 Studio，左栏收成抽屉、参考面板盖在 Studio 上。
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { api } from './api/client.ts';
import { Conversation } from './components/Conversation.tsx';
import { Palette } from './components/Palette.tsx';
import { PanelHost } from './components/PanelHost.tsx';
import { Particles } from './components/Particles.tsx';
import { Rail } from './components/Rail.tsx';
import { Teleprompter } from './components/Teleprompter.tsx';
import { VideoWorkbench } from './components/Workbench.tsx';
import { chrome, latestSession, layoutFor, type Layout } from './lib/layout.ts';
import { benchChatWidth, canOpenBench } from './lib/studio.ts';
import type { Action, Intent } from './lib/intents.ts';
import { addRef as addRefTo, removeRef as removeRefFrom, type Ref } from './lib/refs.ts';
import { effectivePanel, hrefFor, navigate, onNavigate, parseRoute, samePanel, type Panel, type Route, type View } from './lib/route.ts';
import { setTitleBase } from './lib/title.ts';
import { viewModeFor } from './lib/viewmode.ts';
import { DataProvider, useData } from './state/data.tsx';
import { UiCtx, type Ui } from './state/ui.tsx';

export function App() {
  return <Workbench />;
}

function Workbench() {
  const [route, setRoute] = useState(() => parseRoute(location));
  useEffect(() => onNavigate(() => setRoute(parseRoute(location))), []);
  return (
    <DataProvider>
      <Shell route={route} />
    </DataProvider>
  );
}

function useLayout(): Layout {
  const [layout, setLayout] = useState<Layout>(() => layoutFor(typeof window === 'undefined' ? 1440 : window.innerWidth));
  useEffect(() => {
    const on = () => setLayout(layoutFor(window.innerWidth));
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return layout;
}

const BENCH_KEY = 'vc-bench';
const BENCH_W_KEY = 'vc-bench-chat';

/** 浏览器存储只放这台电脑上的小偏好（工作台开着哪条、对话栏多宽），读写失败当没有。 */
function readStore(store: 'local' | 'session', key: string): string | null {
  try {
    return (store === 'local' ? localStorage : sessionStorage).getItem(key);
  } catch {
    return null;
  }
}
function writeStore(store: 'local' | 'session', key: string, value: string | null) {
  try {
    const s = store === 'local' ? localStorage : sessionStorage;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    /* 存不了就只在这次有效 */
  }
}

function Shell({ route }: { route: Route }) {
  const data = useData();
  const layout = useLayout();
  const { uploads } = data;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [refsBy, setRefsBy] = useState<Record<string, Ref[]>>({});
  const [intentBy, setIntentBy] = useState<Record<string, Intent | null>>({});
  const [flash, setFlash] = useState(0);
  const [nudge, setNudge] = useState(0);
  const [pick, setPick] = useState(0);
  // 视频工作台：开着哪条视频（刷新后还开着）、要跳到哪一帧、对话栏多宽
  const [benchFor, setBenchFor] = useState<string | null>(() => readStore('session', BENCH_KEY));
  const [seek, setSeek] = useState<{ frame: number; n: number } | null>(null);
  const [chatW, setChatW] = useState<number | null>(() => {
    const v = Number(readStore('local', BENCH_W_KEY));
    return v > 0 ? v : null;
  });
  const [palette, setPalette] = useState(false);
  const [prompter, setPrompter] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [dragging, setDragging] = useState(0);
  // 拖到知识库面板上时由面板自己收（存进知识库），整页的“松手上传”让开
  const [overKb, setOverKb] = useState(false);
  const dragDepth = useRef(0);

  const view = route.view;
  // 当前对话：会话编号和它绑的视频
  const sessionId = view.kind === 'chat' ? view.sessionId : view.kind === 'video' && !view.fresh ? latestSession(data.sessions || [], view.contentId) : null;
  const contentId = view.kind === 'video' ? view.contentId : view.kind === 'chat' ? (data.sessions?.find((s) => s.id === view.sessionId)?.content ?? null) : null;
  const draftKey = sessionId || `new:${contentId || ''}`;
  const content = contentId ? data.contentMap.get(contentId) : undefined;
  const meta = sessionId ? data.sessions?.find((s) => s.id === sessionId) : undefined;
  // 这个对话按哪种模式显示：只看它绑的视频（不是网页起的会话一律快速）
  const viewMode = viewModeFor(content, meta);
  // 工作台只开当前对话的视频，而且要是专家模式、窗口够宽
  const bench = benchFor && benchFor === contentId && canOpenBench(content, layout) ? benchFor : null;
  const look = chrome(layout, !!bench);
  const panel = effectivePanel(route.panel, viewMode, contentId, { side: look.panel === 'side', defaultVideo: view.kind === 'video' });
  // ⌘K 里点了“切到专家模式”的视频：面板打开后问一句
  const [expertAsk, setExpertAsk] = useState<string | null>(null);

  // 旧地址里的 ?mode=（以前的全局模式）和 #session= 去掉；模式不进地址。顺手清掉以前记在本机的模式
  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.delete('mode');
    url.hash = '';
    const next = url.pathname + url.search;
    if (next !== location.pathname + location.search || location.hash) history.replaceState(null, '', next);
  }, [route]);
  useEffect(() => {
    try {
      localStorage.removeItem('vc-mode');
    } catch {
      /* 读写不了就算了 */
    }
  }, []);

  useEffect(() => {
    setTitleBase(content?.title ? `${content.title} · VideoMaster` : 'VideoMaster');
  }, [content?.title]);

  const href = useCallback((v: View, p?: Panel | null) => hrefFor(v, p === undefined ? route.panel : p), [route.panel]);
  const go = useCallback(
    (v: View, opts?: { panel?: Panel | null; replace?: boolean }) => {
      setRailOpen(false);
      navigate(hrefFor(v, opts?.panel === undefined ? route.panel : opts.panel), { replace: opts?.replace });
    },
    [route.panel],
  );
  const openPanel = useCallback(
    (p: Panel | null) => {
      if (samePanel(p, panel)) return;
      setRailOpen(false);
      navigate(hrefFor(view, p));
    },
    [view, panel],
  );
  const togglePanel = useCallback((p: Panel) => openPanel(panel?.id === p.id ? null : p), [openPanel, panel]);
  const setDraft = useCallback((key: string, text: string) => setDrafts((d) => ({ ...d, [key]: text })), []);
  // 窄屏上面板盖住了输入框：加标签、选文件时先收起面板，让客户看见要发的东西
  const revealComposer = useCallback(() => {
    if (look.panel !== 'side' && panel) navigate(hrefFor(view, null));
    setRailOpen(false);
  }, [look.panel, panel, view]);
  const refs = useMemo(() => refsBy[draftKey] || [], [refsBy, draftKey]);
  const intent = intentBy[draftKey] || null;
  const addRef = useCallback(
    (ref: Ref, opts?: { quiet?: boolean; nudge?: boolean }) => {
      const added = addRefTo(refsBy[draftKey] || [], ref);
      setRefsBy((m) => ({ ...m, [draftKey]: addRefTo(m[draftKey] || [], ref).list }));
      // 工作台里选中的画面：输入框亮一下就好，焦点留在 Studio
      if (opts?.nudge) setNudge((n) => n + 1);
      else if (!opts?.quiet) {
        revealComposer();
        setFlash((n) => n + 1);
      }
      return added.added;
    },
    [refsBy, draftKey, revealComposer],
  );
  const removeRef = useCallback((key: string) => setRefsBy((m) => ({ ...m, [draftKey]: removeRefFrom(m[draftKey] || [], key) })), [draftKey]);
  const setIntent = useCallback((i: Intent | null) => setIntentBy((m) => ({ ...m, [draftKey]: i })), [draftKey]);
  const act = useCallback(
    (a: Action) => {
      setIntentBy((m) => ({ ...m, [draftKey]: a.intent }));
      setRefsBy((m) => ({ ...m, [draftKey]: a.refs.reduce((list, r) => addRefTo(list, r).list, m[draftKey] || []) }));
      revealComposer();
      setFlash((n) => n + 1);
    },
    [draftKey, revealComposer],
  );
  const clearDraft = useCallback((key: string) => {
    setDrafts((d) => ({ ...d, [key]: '' }));
    setRefsBy((m) => ({ ...m, [key]: [] }));
    setIntentBy((m) => ({ ...m, [key]: null }));
  }, []);
  const pickFiles = useCallback(() => {
    revealComposer();
    setPick((n) => n + 1);
  }, [revealComposer]);
  const onSessionCreated = useCallback((id: string) => navigate(hrefFor({ kind: 'chat', sessionId: id }, route.panel), { replace: true }), [route.panel]);
  const openBench = useCallback(
    (cid: string, opts?: { frame?: number }) => {
      if (cid !== contentId) return;
      setBenchFor(cid);
      writeStore('session', BENCH_KEY, cid);
      if (typeof opts?.frame === 'number') setSeek((s) => ({ frame: opts.frame!, n: (s?.n || 0) + 1 }));
      // 面板会盖在 Studio 上：打开工作台时先收起（地址里不写，关了工作台回到缺省）
      if (route.panel !== undefined) navigate(hrefFor(view, undefined));
      setRailOpen(false);
    },
    [contentId, route.panel, view],
  );
  const askExpert = useCallback(
    (cid: string) => {
      if (cid !== contentId) return;
      setExpertAsk(cid);
      openPanel({ id: 'video' });
    },
    [contentId, openPanel],
  );
  const clearExpertAsk = useCallback(() => setExpertAsk(null), []);
  // 收起：停掉这条视频的 Studio（切到别的对话时不停，runner 同时最多留两个，再回来能直接复用）
  const closeBench = useCallback(() => {
    if (benchFor) api.studioClose(benchFor).catch(() => {});
    setBenchFor(null);
    setSeek(null);
    writeStore('session', BENCH_KEY, null);
  }, [benchFor]);
  const resizeBench = useCallback((w: number, done: boolean) => {
    setChatW(w);
    if (done) writeStore('local', BENCH_W_KEY, String(w));
  }, []);

  // ⌘K / Ctrl+K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ui: Ui = useMemo(
    () => ({
      view,
      sessionId,
      contentId,
      viewMode,
      draftKey,
      panel,
      layout,
      go,
      href,
      openPanel,
      togglePanel,
      drafts,
      setDraft,
      flash,
      nudge,
      refs,
      intent,
      addRef,
      removeRef,
      act,
      setIntent,
      clearDraft,
      pickFiles,
      openPalette: () => setPalette(true),
      openPrompter: (id: string) => setPrompter(id),
      railOpen,
      setRailOpen,
      railDocked: look.rail === 'docked',
      bench,
      openBench,
      closeBench,
      onSessionCreated,
      expertAsk,
      askExpert,
      clearExpertAsk,
    }),
    [view, sessionId, contentId, viewMode, draftKey, panel, layout, go, href, openPanel, togglePanel, drafts, setDraft, flash, nudge, refs, intent, addRef, removeRef, act, setIntent, clearDraft, pickFiles, railOpen, look.rail, bench, openBench, closeBench, onSessionCreated, expertAsk, askExpert, clearExpertAsk],
  );

  if (data.authLost) {
    // 令牌对不上（换了 RUNNER_TOKEN、删了工作区里的 web-token，或开的是别的工作台）：用启动时打印的链接重新打开
    return (
      <div className="gate">
        <span className="wordmark">VideoMaster</span>
        <h1>链接失效了</h1>
        <p className="muted">请用工作台启动时在终端里打印的链接重新打开</p>
      </div>
    );
  }

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const busy = (data.sessions || []).some((s) => data.isRunning(s.id));

  return (
    <UiCtx.Provider value={ui}>
      <div
        className={`app layout-${layout} view-${viewMode}${panel && look.panel === 'side' ? ' with-panel' : ''}${bench ? ' with-bench' : ''}${busy ? ' busy' : ''}`}
        style={bench ? ({ '--bench-chat': `${benchChatWidth(chatW, typeof window === 'undefined' ? 1440 : window.innerWidth)}px` } as React.CSSProperties) : undefined}
        onDragEnter={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          dragDepth.current += 1;
          setDragging(dragDepth.current);
        }}
        onDragOver={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          const inKb = !!(e.target as Element).closest?.('.kb');
          if (inKb !== overKb) setOverKb(inKb);
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          setDragging(dragDepth.current);
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(0);
          setOverKb(false);
          if ((e.target as Element).closest?.('.kb')) return;
          const files = Array.from(e.dataTransfer.files || []);
          if (files.length) uploads.add(files, contentId || '_inbox', draftKey);
        }}
      >
        {/* 光尘层：没进对话（空白页）时密、连线，进了对话变稀；有对话在跑时飘得快、变暖 */}
        <Particles hero={!sessionId} busy={busy} />
        {look.rail === 'docked' ? (
          <Rail />
        ) : (
          railOpen && (
            <div className="drawer-wrap">
              <div className="scrim" onClick={() => setRailOpen(false)} />
              <div className="drawer">
                <Rail />
              </div>
            </div>
          )
        )}
        <Conversation pick={pick} />
        {bench && <VideoWorkbench contentId={bench} seek={seek} onResize={resizeBench} />}
        {panel &&
          (look.panel === 'side' ? (
            <PanelHost panel={panel} />
          ) : (
            <div className={'panel-wrap ' + look.panel}>
              <div className="scrim" onClick={() => openPanel(null)} />
              <PanelHost panel={panel} />
            </div>
          ))}
        {palette && <Palette onClose={() => setPalette(false)} />}
        {prompter && <Teleprompter contentId={prompter} onClose={() => setPrompter(null)} />}
        {dragging > 0 && !overKb && (
          <div className="dropzone" aria-hidden="true">
            <div className="dz-card">
              <b>松手上传</b>
              <span>{contentId ? `传到《${content?.title || contentId}》，随下一条消息发给数字员工` : '随下一条消息发给数字员工'}</span>
            </div>
          </div>
        )}
      </div>
    </UiCtx.Provider>
  );
}
