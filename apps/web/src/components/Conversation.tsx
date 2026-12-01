// 中间的对话：页面主体。顶上是对话标题（绑了视频时是一条细的阶段进度，点开“这条视频”面板），中间是对话流，底下是输入台。
// 新对话是空白页：大输入框加几个快捷开头。对话流按这个对话的模式（ui.viewMode）显示：快速只看结果，专家看过程。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api/client.ts';
import type { DecisionAnswer, DecisionRecord, SessionEvent } from '../api/types.ts';
import type { Command, MentionSources } from '../lib/compose.ts';
import { useContentDetail } from '../hooks/useContentDetail.ts';
import { refPanel, sendBody, type Ref } from '../lib/refs.ts';
import { useSessionEvents } from '../hooks/useSessionEvents.ts';
import { agentStates, debugOn, deriveView, pendingDecision } from '../lib/derive.ts';
import { recentVideo } from '../lib/layout.ts';
import { canOpenBench } from '../lib/studio.ts';
import { actions, intentLabel } from '../lib/intents.ts';
import { setTitleStatus, titleStatus } from '../lib/title.ts';
import { mergeQueued, readyToFlush, type Queued } from '../lib/queue.ts';
import { markSeen } from '../lib/seen.ts';
import { useData, type Notice } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { ChatHeader } from './ChatHeader.tsx';
import { ChatView } from './ChatView.tsx';
import { Composer } from './Composer.tsx';
import { Icon } from './Icon.tsx';

export function Conversation({ pick }: { pick: number }) {
  const data = useData();
  const ui = useUi();
  const { refresh, bump, markRunning, uploads } = data;
  const { sessionId, contentId, draftKey, viewMode } = ui;
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 客户切到别的标签页时这一轮做完了：标签页标题写“做完了”，回来看到就去掉
  const [doneUnseen, setDoneUnseen] = useState(false);
  // 这一轮还在跑时客户接着说的话：按会话排着，这一轮结束自动发出
  const [queue, setQueue] = useState<Record<string, Queued>>({});
  const flushing = useRef(new Set<string>());

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.kind === 'error' ? 7000 : 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const onLive = useCallback(
    (id: string, fresh: SessionEvent[]) => {
      let next: boolean | null = null;
      let ended = false;
      let newDecision = false;
      for (const e of fresh) {
        // 原始报错只进浏览器控制台，界面上不展示
        if (e.kind === 'error') console.warn('[video-core] 这一轮出错：', e.text);
        else if (e.kind === 'tool_result' && e.isError) console.debug('[video-core] 操作出错（数字员工会自己处理）：', e.summary);
        if (e.kind === 'user') next = true;
        else if (e.kind === 'turn_end') {
          next = false;
          ended = true;
        } else if (e.kind === 'decision' && e.decisionId) newDecision = true;
      }
      if (next !== null) {
        markRunning(id, next);
        refresh.sessions();
      }
      if (newDecision) refresh.decisions();
      if (ended) {
        if (typeof document !== 'undefined' && document.hidden) setDoneUnseen(true);
        refresh.contents();
        refresh.decisions();
        refresh.materials();
        refresh.usage();
        refresh.styles();
        refresh.ips();
        bump();
      }
    },
    [markRunning, refresh, bump],
  );

  const session = useSessionEvents(sessionId, onLive);
  const running = sessionId ? data.isRunning(sessionId) : false;
  // 点了“停止”到这一轮真的结束之间：按钮写“正在停…”，不让再点
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!running) setStopping(false);
  }, [running, sessionId]);
  const [debug] = useState(debugOn);
  const items = useMemo(() => deriveView(session.events, { mode: viewMode, running, debug }), [session.events, viewMode, running, debug]);
  const pending = useMemo(() => pendingDecision(items, data.decisionMap, running), [items, data.decisionMap, running]);

  useEffect(() => {
    const seen = () => {
      if (!document.hidden) setDoneUnseen(false);
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  useEffect(() => setDoneUnseen(false), [sessionId]);
  // 正在看的对话：每次更新都记成看过（左栏的“新回复”只标在别处做完的）
  const meta = sessionId ? data.sessions?.find((s) => s.id === sessionId) : undefined;
  useEffect(() => {
    if (meta?.updatedAt) markSeen(meta.id, meta.updatedAt);
  }, [meta?.id, meta?.updatedAt]);
  // 别处（终端里）起的一轮：网页停不了，不给停止按钮
  const feishuRun = running && !!meta?.running && meta.stoppable === false;
  useEffect(() => {
    setTitleStatus(titleStatus({ running, pending: !!pending, doneUnseen }));
    return () => setTitleStatus('');
  }, [running, pending, doneUnseen]);

  const crew = useMemo(() => {
    let from = 0;
    session.events.forEach((e, i) => {
      if (e.kind === 'user') from = i;
    });
    return agentStates(session.events.slice(from));
  }, [session.events]);
  const mine = uploads.items.filter((u) => u.tag === draftKey);
  const draft = ui.drafts[draftKey] || '';
  const content = contentId ? data.contentMap.get(contentId) : undefined;
  const [sentAt, setSentAt] = useState(0);
  const { detail } = useContentDetail(contentId || '');
  const sources: MentionSources = useMemo(
    () => ({
      contents: data.contents || [],
      materials: data.materials || [],
      files: detail?.files,
      finals: detail?.finals,
      contentId,
      decisions: data.decisions,
      styles: data.styles,
      ips: data.ips,
    }),
    [data.contents, data.materials, detail, contentId, data.decisions, data.styles, data.ips],
  );
  // 点画面引用：这条视频是当前对话的、能开工作台，就打开工作台跳到那一帧；不然按别的引用一样在面板里看
  const openRef = useCallback(
    (r: Ref) => {
      if (r.type === 'frame' && r.id === contentId && canOpenBench(content, ui.layout)) ui.openBench(r.id, { frame: r.frame });
      else ui.openPanel(refPanel(r, { ips: data.ips }));
    },
    [ui, data.ips, contentId, content],
  );

  const sendText = useCallback(
    async (text: string, fromComposer: boolean, decision?: DecisionAnswer): Promise<boolean> => {
      const own = uploads.items.filter((u) => u.tag === draftKey);
      if (fromComposer && own.some((u) => u.status === 'uploading')) {
        setNotice({ text: '文件还在上传，传完再发', kind: 'info' });
        return false;
      }
      const ready = own.filter((u) => u.status === 'done' && u.material);
      const refs = fromComposer ? ui.refs : [];
      const intent = fromComposer ? ui.intent : null;
      if (!text.trim() && !ready.length && !refs.length && !intent) return false;
      // 这一轮还在跑：先排着，这一轮结束就发（runner 正在跑时收消息会返回 409）
      if (fromComposer && sessionId && running) {
        const item: Queued = { text, refs, intent, attachments: ready.map((u) => u.material!.id), contentId: contentId || null };
        setQueue((q) => ({ ...q, [sessionId]: mergeQueued(q[sessionId], item) }));
        uploads.consume(ready.map((u) => u.key));
        setNotice(null);
        return true;
      }
      setSending(true);
      let id = sessionId;
      try {
        if (!id) {
          id = (await api.createSession(contentId)).id;
          ui.onSessionCreated(id);
          refresh.sessions();
        }
        await api.send(id, sendBody({ text, attachments: ready.map((u) => u.material!.id), decision, contentId, refs, intent }));
        markRunning(id, true);
        uploads.consume(ready.map((u) => u.key));
        setNotice(null);
        refresh.sessions();
        if (decision) refresh.decisions();
        return true;
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        if (status !== 401) setNotice({ text: err instanceof Error ? err.message : String(err), kind: 'error' });
        if (status === 409 && id) markRunning(id, true);
        return false;
      } finally {
        setSending(false);
      }
    },
    [uploads, draftKey, sessionId, contentId, refresh, markRunning, ui, running],
  );

  // 排着的话放回输入框（撤回，或者没发出去）
  const unqueue = useCallback(
    (id: string) => {
      const q = queue[id];
      if (!q) return;
      setQueue((cur) => {
        const { [id]: _drop, ...rest } = cur;
        return rest;
      });
      if (id !== sessionId) return;
      ui.setDraft(draftKey, [q.text, draft].filter((t) => t.trim()).join('\n'));
      for (const r of q.refs) ui.addRef(r, { quiet: true });
      if (q.intent && !ui.intent) ui.setIntent(q.intent);
    },
    [queue, sessionId, ui, draftKey, draft],
  );

  // 这一轮结束了：把排着的发出去
  useEffect(() => {
    for (const id of readyToFlush(queue, data.isRunning, flushing.current)) {
      const q = queue[id];
      flushing.current.add(id);
      api
        .send(id, sendBody({ text: q.text, attachments: q.attachments, contentId: q.contentId, refs: q.refs, intent: q.intent }))
        .then(
          () => {
            setQueue((cur) => {
              const { [id]: _sent, ...rest } = cur;
              return rest;
            });
            markRunning(id, true);
            refresh.sessions();
            if (id === sessionId) setSentAt((n) => n + 1);
          },
          (err) => {
            const status = err instanceof ApiError ? err.status : 0;
            // 还在跑（比如终端里起的一轮）：接着排，等会话列表说停了再发
            if (status === 409) markRunning(id, true);
            else {
              unqueue(id);
              if (status !== 401) setNotice({ text: err instanceof Error ? err.message : String(err), kind: 'error' });
            }
          },
        )
        .finally(() => flushing.current.delete(id));
    }
  }, [queue, data.isRunning, markRunning, refresh, sessionId, unqueue]);

  const onSend = useCallback(async () => {
    if (sending) return;
    const key = draftKey;
    if (await sendText(draft, true)) {
      ui.clearDraft(key);
      // 发出自己的消息：滚到底一次（客户自己的动作）
      setSentAt((n) => n + 1);
    }
  }, [sending, sendText, draft, ui, draftKey]);

  const onAnswer = useCallback((text: string, decision?: DecisionAnswer) => sendText(text, false, decision), [sendText]);
  const openDecision = useCallback((d: DecisionRecord) => ui.openPanel({ id: 'decision', dec: d.id }), [ui]);

  const onStop = useCallback(() => {
    if (!sessionId) return;
    setStopping(true);
    api.stop(sessionId).then(
      (r) => {
        if (r && r.stopping === false) {
          setStopping(false);
          setNotice({ text: '现在没有能停止的一轮（终端里发起的停不了）', kind: 'info' });
        }
        refresh.sessions();
      },
      (err: Error) => {
        setStopping(false);
        setNotice({ text: err.message, kind: 'error' });
      },
    );
  }, [sessionId, refresh]);

  const onCommand = useCallback(
    (action: NonNullable<Command['action']>) => {
      if (action === 'teleprompter') contentId && ui.openPrompter(contentId);
      else if (action === 'upload') ui.pickFiles();
      else ui.openPanel({ id: action });
    },
    [ui, contentId],
  );

  const composer = (variant: 'dock' | 'hero') => (
    <Composer
      variant={variant}
      value={draft}
      onChange={(v) => ui.setDraft(draftKey, v)}
      running={running}
      stopping={stopping}
      otherRun={feishuRun ? '终端里在跑，做完就能接着说' : null}
      sending={sending}
      uploads={mine}
      onPick={(files) => uploads.add(files, contentId || '_inbox', draftKey)}
      onRemoveUpload={uploads.remove}
      onSend={onSend}
      onStop={onStop}
      notice={notice}
      onDismissNotice={() => setNotice(null)}
      placeholder={
        variant === 'hero'
          ? contentId
            ? '说说这条视频接下来要做什么'
            : '把资料拖进来、贴个链接，或者说说想拍什么'
          : pending
            ? '选上面的，或者直接说你的想法'
            : contentId
              ? '说说这条视频要怎么改'
              : '说说要做什么'
      }
      flash={ui.flash}
      nudge={ui.nudge}
      pick={pick}
      sources={sources}
      refs={ui.refs}
      onAddRef={(r) => ui.addRef(r, { quiet: true })}
      onAction={ui.act}
      intent={ui.intent ? { ...ui.intent, label: intentLabel(ui.intent.type, data.intentLabels) } : null}
      onClearIntent={() => ui.setIntent(null)}
      onRemoveRef={ui.removeRef}
      onOpenRef={openRef}
      inVideo={!!contentId}
      onCommand={onCommand}
      onAddKnowledge={(url) => data.addKnowledge(url, contentId)}
      onOpenKnowledge={(id) => ui.openPanel({ id: 'kb', item: id })}
    />
  );

  const recent = recentVideo(data.contents || []);
  const empty = (
    <div className="blank">
      <h1 className={'blank-title' + (content && (content.title || content.id).length > 10 ? ' long' : '')}>
        {content ? <>继续做《{content.title || content.id}》</> : '说说想拍什么'}
      </h1>
      {content && <p className="blank-sub">这里说的话都算在这条视频上。现在是{content.stage}，{content.next ? `下一步：${content.next}` : '等你吩咐'}。</p>}
      {composer('hero')}
      <div className="starts">
        {content ? (
          <>
            <button type="button" className="start" onClick={() => ui.act(actions.continueVideo())}>
              <b>继续下一步</b>
              <span>{content.next || '让数字员工接着做'}</span>
            </button>
            <button type="button" className="start" onClick={() => ui.openPrompter(content.id)}>
              <b>打开提词器</b>
              <span>全屏念口播稿</span>
            </button>
            <button type="button" className="start" onClick={() => ui.openPanel({ id: 'video' })}>
              <b>看这条视频</b>
              <span>阶段、成果、决策</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="start"
              onClick={() => {
                ui.act(actions.findTopics());
                ui.pickFiles();
              }}
            >
              <b>上传资料</b>
              <span>公司介绍、旧视频、录音都行，我来找选题</span>
            </button>
            <button type="button" className="start" onClick={() => ui.act(actions.makeTemplate())}>
              <b>贴对标链接</b>
              <span>抖音、小红书、B 站、YouTube，照着做一条</span>
            </button>
            {recent && (
              <button type="button" className="start" onClick={() => ui.go({ kind: 'video', contentId: recent.id, fresh: false })}>
                <b>继续最近的视频</b>
                <span>{recent.title}</span>
              </button>
            )}
          </>
        )}
      </div>
      {viewMode === 'expert' && <p className="blank-keys"><Icon name="search" size={14} /> ⌘K 跳到任意视频或面板　@ 引用视频和资料　/ 快捷指令</p>}
    </div>
  );

  const hasItems = !!sessionId && (!session.loaded || items.length > 0);
  return (
    <main className={'conv' + (running ? ' busy' : '')} aria-label="对话">
      <ChatHeader running={running} />
      {session.error && <div className="banner">{session.error}</div>}
      {session.conn === 'retrying' && <div className="banner soft">连接断开，正在重连…</div>}
      <ChatView
        sessionId={sessionId}
        items={items}
        mode={viewMode}
        liveFrom={session.liveFrom}
        loaded={session.loaded || !sessionId}
        materials={data.materialMap}
        decisions={data.decisionMap}
        styles={data.styles || []}
        crew={crew}
        onAnswer={onAnswer}
        onOpenDecision={openDecision}
        onOpenRef={openRef}
        intentLabels={data.intentLabels}
        sentAt={sentAt}
        pending={!!pending}
        queued={sessionId && queue[sessionId] ? { ...queue[sessionId], intentLabel: queue[sessionId].intent ? intentLabel(queue[sessionId].intent!.type, data.intentLabels) : null, running, stopping, canStop: !feishuRun } : null}
        onUnqueue={() => sessionId && unqueue(sessionId)}
        onSendNow={onStop}
        empty={empty}
      />
      {hasItems && composer('dock')}
    </main>
  );
}
