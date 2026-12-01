// 对话流：客户的话、数字员工的回复（交付物做成可以直接操作的卡）、拍板卡、专家模式下的操作和协作员工。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DecisionAnswer, DecisionRecord, Material, StyleRecord, VideoMode } from '../api/types.ts';
import { artifactPaths, bindArtifacts, type CardItem } from '../lib/artifacts.ts';
import { attachmentInfo } from '../lib/attachments.ts';
import type { AgentState, ViewItem } from '../lib/derive.ts';
import { duration } from '../lib/format.ts';
import { normalizeIntent } from '../lib/intents.ts';
import type { Queued } from '../lib/queue.ts';
import { normalizeRefs, refChip, refKey, type Ref } from '../lib/refs.ts';
import { followAfterScroll, nearBottom, scrollMemory } from '../lib/scroll.ts';
import { Icon } from './Icon.tsx';
import { FinalCard, GuideCard, ScriptCard } from './ArtifactCards.tsx';
import { CompareCard } from './CompareCard.tsx';
import { DecisionCard } from './DecisionCard.tsx';
import { LiveLine } from './LiveLine.tsx';
import { Markdown } from './Markdown.tsx';
import { OpsGroup } from './OpsGroup.tsx';
import { PathText } from './PathText.tsx';

interface Props {
  sessionId: string | null;
  items: ViewItem[];
  /** 这个对话的显示模式（ui.viewMode）：只影响运行行 */
  mode: VideoMode;
  /** seq 大于它的是实时到达的，做进场动效。 */
  liveFrom: number;
  loaded: boolean;
  materials: Map<string, Material>;
  decisions: Map<string, DecisionRecord>;
  styles: StyleRecord[];
  /** 当前这一轮里的协作员工（专家模式的时间线） */
  crew: AgentState[];
  onAnswer(text: string, decision?: DecisionAnswer): Promise<boolean>;
  onOpenDecision(record: DecisionRecord): void;
  /** 点客户消息里的引用标签：在右侧面板打开 */
  onOpenRef?(ref: Ref): void;
  /** 动作的显示名（GET /api/intents） */
  intentLabels?: Map<string, string>;
  /** 客户自己发出一条消息时加一：滚到底一次 */
  sentAt?: number;
  /** 对话停在等你拍板（往上翻时浮出的按钮先带客户回到那张卡） */
  pending?: boolean;
  /** 这一轮还在跑时客户接着说的话（这一轮结束自动发出） */
  queued?: (Queued & { intentLabel: string | null; running: boolean; stopping: boolean; canStop: boolean }) | null;
  /** 撤回排着的话（放回输入框） */
  onUnqueue?(): void;
  /** 停下这一轮，马上发排着的话 */
  onSendNow?(): void;
  empty: ReactNode;
}

// 协作员工中途出错由数字员工自己处理，界面上不标红，只说“结束了”
const AGENT_STATUS: Record<string, string> = { running: '开始干活', done: '交回结果', error: '结束了' };

function RefChips({ refs, onOpenRef }: { refs: Ref[]; onOpenRef?(ref: Ref): void }) {
  return (
    <div className="refs">
      {refs.map((r) => {
        const c = refChip(r);
        return (
          <span key={refKey(r)} className={'chip ref ' + r.type} title={c.title}>
            <span className="kind">{c.kind}</span>
            {onOpenRef ? (
              <button type="button" className="name" onClick={() => onOpenRef(r)}>
                {c.text}
              </button>
            ) : (
              <span className="name">{c.text}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}

/** 排着的话：浅一层的客户气泡，下面一行说什么时候发，可以撤回或者停下这一轮马上发。 */
function QueuedMessage({ q, onUnqueue, onSendNow, onOpenRef }: { q: NonNullable<Props['queued']>; onUnqueue?(): void; onSendNow?(): void; onOpenRef?(ref: Ref): void }) {
  const files = q.attachments.length;
  return (
    <div className="msg user queued enter">
      <div className="bubble">
        {(q.text.trim() || q.intentLabel) && (
          <div className="text">
            {q.intentLabel && <span className="intent-chip">{q.intentLabel}</span>}
            {q.text.trim()}
          </div>
        )}
        {files > 0 && <div className="atts"><span className="att">{files} 个文件</span></div>}
      </div>
      {q.refs.length > 0 && <RefChips refs={q.refs} onOpenRef={onOpenRef} />}
      <div className="queued-bar" role="status">
        <span>{!q.running ? '正在发…' : q.stopping ? '正在停下这一轮，停了就发' : '排着，这一轮做完就发'}</span>
        {q.running && !q.stopping && (
          <>
            {q.canStop && (
              <button type="button" className="link" onClick={onSendNow}>
                停下，先说这个
              </button>
            )}
            <button type="button" className="link" onClick={onUnqueue}>
              撤回
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Item({ item, animate, props }: { item: ViewItem | CardItem; animate: boolean; props: Props }) {
  const enter = animate ? ' enter' : '';
  switch (item.type) {
    case 'user': {
      const e = item.event;
      const intent = normalizeIntent(e.intent, props.intentLabels);
      const refs = normalizeRefs(e.refs);
      return (
        <div className={'msg user' + enter}>
          <div className="bubble">
            {(e.text || intent) && (
              <div className="text">
                {intent && <span className="intent-chip">{intent.label}</span>}
                {e.text}
              </div>
            )}
            {!!e.attachments?.length && (
              <div className="atts">
                {e.attachments.map((a, i) => {
                  const info = attachmentInfo(a, props.materials);
                  return (
                    <span key={`${info.key}-${i}`} className="att" title={info.path || info.name}>
                      {info.name}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          {refs.length > 0 && <RefChips refs={refs} onOpenRef={props.onOpenRef} />}
          {e.source === 'feishu' && <div className="from">来自终端</div>}
        </div>
      );
    }
    case 'assistant': {
      const card = 'artifacts' in item ? (item as CardItem) : null;
      const skip = card ? [...artifactPaths(card.artifacts), ...(card.skip || [])].join('\n') : undefined;
      return (
        <div className={'msg assistant' + enter}>
          <div className="who">数字员工</div>
          <Markdown text={item.event.text} skip={skip} />
          {card?.artifacts.map((a) =>
            a.kind === 'script' ? (
              <ScriptCard key={a.path} a={a} bound={card.bound} onAnswer={props.onAnswer} />
            ) : a.kind === 'guide' ? (
              <GuideCard key={a.path} a={a} />
            ) : (
              <FinalCard key={a.path} a={a} bound={card.bound} onAnswer={props.onAnswer} />
            ),
          )}
        </div>
      );
    }
    case 'decision':
      return (
        <DecisionCard
          event={item.event}
          answer={item.answer}
          record={item.event.decisionId ? props.decisions.get(item.event.decisionId) : undefined}
          styles={props.styles}
          animate={animate}
          onAnswer={props.onAnswer}
          onOpenPage={props.onOpenDecision}
        />
      );
    case 'error':
      // 整轮没做完：一句平和的话；原始报错只在调试开关打开时显示（同时进浏览器控制台）
      return <div className={'msg turn failed' + enter}>{item.text}</div>;
    case 'stopped':
      return <div className={'msg turn' + enter}>{item.text}</div>;
    case 'system':
      return (
        <div className={'msg system' + enter}>
          <PathText text={item.text} />
        </div>
      );
    case 'ops':
      return <OpsGroup item={item} animate={animate} />;
    case 'agent': {
      const e = item.event;
      return (
        <div className={'msg crew-line ' + (e.status === 'error' ? 'done' : e.status) + (e.parentId ? ' nested' : '') + enter}>
          <span className="node" />
          <span className="who">{e.name}</span>
          <span className="st">{AGENT_STATUS[e.status] || e.status}</span>
          {e.summary && (
            <span className="sum">
              <PathText text={e.summary} />
            </span>
          )}
        </div>
      );
    }
    case 'turn_end': {
      // 被拦下的操作数不展示（数字员工自己会换办法）；花费不在对话里说，用量在账号面板
      const e = item.event;
      const parts = ['这一轮做完了', duration(e.durationMs)];
      return (
        <div className={'msg turn' + enter}>
          <span>{parts.filter(Boolean).join('，')}</span>
        </div>
      );
    }
    case 'compare':
      return (
        <div className={'msg assistant compare' + enter}>
          <CompareCard event={item.event} />
        </div>
      );
    case 'progress':
      return <LiveLine text={item.text} since={item.since} mode={props.mode} crew={props.crew} done={item.done} />;
  }
}

export function ChatView(props: Props) {
  const { items, liveFrom, sessionId, loaded, decisions, sentAt } = props;
  const logRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  // 跟随：客户停在最底部时新内容出来跟着到底；一往上翻就停，直到他自己滚回底部或点“回到最新”
  const follow = useRef(true);
  const userAt = useRef(0);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const shown = useMemo(() => bindArtifacts(items, decisions), [items, decisions]);
  const lastKey = shown.length ? `${shown[shown.length - 1].key}:${shown.length}` : '';
  const showEmpty = !sessionId || (loaded && !items.length);

  const toBottom = useCallback((smooth?: boolean) => {
    const log = logRef.current;
    if (!log) return;
    if (smooth && typeof log.scrollTo === 'function') log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
    else log.scrollTop = log.scrollHeight;
  }, []);

  // 换会话：回到这个会话上次看的位置（第一次打开在最底下）；离开时记下位置。打开面板、往输入框加标签都不动滚动位置。
  const restore = useRef<number | null>(null);
  const seenKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const saved = sessionId ? scrollMemory.get(sessionId) : undefined;
    follow.current = saved ? saved.follow : true;
    restore.current = saved && !saved.follow ? saved.top : null;
    seenKey.current = null;
    setAway(restore.current !== null);
    setFresh(false);
    return () => {
      const l = logRef.current;
      if (sessionId && l) scrollMemory.set(sessionId, { top: l.scrollTop, follow: follow.current });
    };
  }, [sessionId]);

  // 新内容：跟随时到底；不跟随时不动，亮出“有新内容”。换到一个会话后第一次拿到内容时回到上次的位置。
  useLayoutEffect(() => {
    if (!loaded || showEmpty || lastKey === seenKey.current) return;
    const first = seenKey.current === null;
    seenKey.current = lastKey;
    const log = logRef.current;
    if (first && restore.current !== null && log) {
      log.scrollTop = restore.current;
      restore.current = null;
      return;
    }
    if (follow.current) toBottom();
    else if (!first) setFresh(true);
  }, [lastKey, loaded, showEmpty, toBottom]);

  // 自己发出消息：滚到底一次，恢复跟随
  const seenSent = useRef(sentAt);
  useLayoutEffect(() => {
    if (sentAt === seenSent.current) return;
    seenSent.current = sentAt;
    follow.current = true;
    setAway(false);
    setFresh(false);
    toBottom();
  }, [sentAt, toBottom]);

  // 卡片、图片、视频加载完撑高，或者输入框、面板改变了可视高度：跟随时贴底；不跟随时交给浏览器的滚动锚定，保持正在看的那一屏
  useEffect(() => {
    const log = logRef.current;
    const inner = innerRef.current;
    if (!log || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (follow.current) toBottom();
    });
    ro.observe(inner);
    ro.observe(log);
    return () => ro.disconnect();
  }, [showEmpty, toBottom]);

  // 只有客户自己的滚动（滚轮、触摸、键盘、拖滚动条）才改变跟随；内容变高、滚动锚定、程序滚到底都不算
  const markUser = () => {
    userAt.current = Date.now();
  };
  const onWheel = (e: React.WheelEvent) => {
    markUser();
    if (e.deltaY < 0 && follow.current) {
      follow.current = false;
      setAway(true);
    }
  };
  const onScroll = () => {
    const log = logRef.current;
    if (!log) return;
    const next = followAfterScroll({ follow: follow.current, user: Date.now() - userAt.current < 400, atBottom: nearBottom(log) });
    if (next !== follow.current) {
      follow.current = next;
      setAway(!next);
      if (next) setFresh(false);
    } else if (next && !nearBottom(log)) toBottom();
  };

  // 等你拍板的卡（拍板卡、并进交付物卡的确认）带 data-pending；往上翻、卡不在视野里时，浮出的按钮带客户回到那张卡
  const [pendingVisible, setPendingVisible] = useState(false);
  const pendingEl = () => {
    const list = logRef.current?.querySelectorAll<HTMLElement>('[data-pending]');
    return list && list.length ? list[list.length - 1] : null;
  };
  const checkPending = () => {
    const log = logRef.current;
    const el = pendingEl();
    if (!log || !el) return setPendingVisible(false);
    const a = el.getBoundingClientRect();
    const b = log.getBoundingClientRect();
    setPendingVisible(a.bottom > b.top && a.top < b.bottom);
  };
  const toPending = () => {
    const el = pendingEl();
    if (!el) return;
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  if (showEmpty) return <div className="log empty-log">{props.empty}</div>;
  return (
    <div className="log-wrap">
      <div
        className="log"
        ref={logRef}
        onScroll={() => {
          onScroll();
          if (props.pending) checkPending();
        }}
        onWheel={onWheel} onTouchStart={markUser} onTouchMove={markUser} onKeyDown={markUser} onPointerDown={markUser}>
        <div className="log-inner" ref={innerRef}>
          {!loaded && <p className="muted loading">正在取对话…</p>}
          {shown.map((item) =>
            // 协作员工开始干活由底下的时间线显示，对话里只留交回结果的那一行
            item.type === 'agent' && item.event.status === 'running' ? null : <Item key={item.key} item={item} animate={item.seq > liveFrom && item.type !== 'progress'} props={props} />,
          )}
          {props.queued && <QueuedMessage q={props.queued} onUnqueue={props.onUnqueue} onSendNow={props.onSendNow} onOpenRef={props.onOpenRef} />}
        </div>
      </div>
      {away &&
        (props.pending && !pendingVisible ? (
          <button type="button" className="jump-latest fresh" onClick={toPending}>
            <span className="tally" />
            等你拍板
            <Icon name="down" size={14} />
          </button>
        ) : (
          <button
            type="button"
            className={'jump-latest' + (fresh ? ' fresh' : '')}
            onClick={() => {
              follow.current = true;
              setAway(false);
              setFresh(false);
              toBottom(true);
            }}
          >
            {fresh && <span className="tally" />}
            {fresh ? '有新内容' : '回到最新'}
            <Icon name="down" size={14} />
          </button>
        ))}
    </div>
  );
}
