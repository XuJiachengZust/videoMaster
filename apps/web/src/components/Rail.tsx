// 左栏：围着“资料 → 视频”这条主线，只放两样东西——视频和知识库。
// 上面“新视频”；中间每条视频一行（标题 + 一个状态词，点了进它最近的对话），已交付和不归属视频的对话收起来；
// 底部知识库、“更多”菜单（风格与模板、决策记录、视频看板、IP 和用量，都还能从 ⌘K 进）。
// 没有模式开关：快速／专家是每条视频各自的，在“这条视频”面板里切。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionMeta } from '../api/types.ts';
import { useDismiss } from '../hooks/useDismiss.ts';
import { relativeTime } from '../lib/format.ts';
import { railGroups, type RailGroup } from '../lib/layout.ts';
import { sessionName } from '../lib/paths.ts';
import { isUnseen, seedSeen } from '../lib/seen.ts';
import type { PanelId } from '../lib/route.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { Icon, type IconName } from './Icon.tsx';
import { Link } from './Link.tsx';

function SessionRow({ s }: { s: SessionMeta }) {
  const data = useData();
  const ui = useUi();
  const on = data.isRunning(s.id);
  const cur = ui.sessionId === s.id;
  // 在别处做完、还没回来看
  const fresh = isUnseen(s, { running: on, current: cur });
  return (
    <Link to={{ kind: 'chat', sessionId: s.id }} className={'sess' + (cur ? ' cur' : '') + (fresh ? ' fresh' : '')} onClick={() => ui.setRailOpen(false)}>
      <span className="sess-t">{sessionName(s.title)}</span>
      <span className="sess-m">
        {on ? <span className="tally" aria-label="正在处理" /> : fresh ? <span className="dot" aria-hidden="true" /> : null}
        {s.source === 'feishu' ? '终端 ' : ''}
        {on ? '处理中' : fresh ? '新回复' : relativeTime(s.updatedAt || s.createdAt)}
      </span>
    </Link>
  );
}

/** 一条视频一个状态词：正在做 ＞ 等你拍板 ＞ 新回复 ＞ 阶段。 */
function videoStatus(g: RailGroup, fresh: boolean): { text: string; cls: string } {
  if (g.running) return { text: '正在做', cls: 'run' };
  if (g.pending || g.content.status === '待确认') return { text: '等你拍板', cls: 'wait' };
  if (fresh) return { text: '新回复', cls: 'fresh' };
  return { text: g.content.stage || '', cls: '' };
}

function VideoRow({ g }: { g: RailGroup }) {
  const ui = useUi();
  const data = useData();
  const cur = ui.contentId === g.content.id;
  const fresh = !g.running && g.sessions.some((s) => isUnseen(s, { running: data.isRunning(s.id), current: ui.sessionId === s.id }));
  const st = videoStatus(g, fresh);
  return (
    <li>
      <Link to={{ kind: 'video', contentId: g.content.id, fresh: false }} className={'vid' + (cur ? ' cur' : '') + (fresh ? ' fresh' : '')} title={g.content.title || g.content.id} onClick={() => ui.setRailOpen(false)}>
        {g.running ? <span className="tally" aria-hidden="true" /> : fresh ? <span className="dot" aria-hidden="true" /> : null}
        <span className="vid-t">{g.content.title || g.content.id}</span>
        {g.content.mode === 'expert' && (
          <span className="vid-mode" title="专家模式">
            专家
          </span>
        )}
        {st.text && <span className={'vid-s ' + st.cls}>{st.text}</span>}
      </Link>
    </li>
  );
}

const MENU: { id: PanelId; label: string; icon: IconName }[] = [
  { id: 'styles', label: '风格与模板', icon: 'swatch' },
  { id: 'decisions', label: '决策记录', icon: 'stamp' },
  { id: 'board', label: '视频看板', icon: 'board' },
  { id: 'account', label: 'IP 与用量', icon: 'user' },
];

/** 账号菜单：不常用的面板收在这里，往上弹出。 */
function AccountMenu() {
  const ui = useUi();
  const data = useData();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // 不挂在视频上的待拍板（比如选默认风格）在视频行里看不到，数字挂在菜单按钮上
  const loosePending = (data.decisions || []).filter((d) => d.status === '待决定' && !d.content).length;
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  return (
    <div className="acct" ref={box}>
      {open && (
        <div className="acct-menu" role="menu" aria-label="更多">
          {MENU.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitem"
              className={'pl' + (ui.panel?.id === m.id ? ' on' : '')}
              onClick={() => {
                setOpen(false);
                ui.togglePanel({ id: m.id });
              }}
            >
              <Icon name={m.icon} size={17} />
              <span>{m.label}</span>
              {m.id === 'decisions' && loosePending > 0 && <em>{loosePending}</em>}
            </button>
          ))}
        </div>
      )}
      <button type="button" className="acct-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="menu" size={17} />
        <span>更多</span>
        {loosePending > 0 && <em>{loosePending}</em>}
        <Icon name="chevron" size={13} />
      </button>
    </div>
  );
}

export function Rail() {
  const data = useData();
  const ui = useUi();
  const [showDone, setShowDone] = useState(false);
  const [showLoose, setShowLoose] = useState(false);
  useEffect(() => {
    if (data.sessions) seedSeen(data.sessions);
  }, [data.sessions]);
  const groups = useMemo(() => railGroups(data.contents || [], data.sessions || [], data.decisions || [], data.isRunning), [data.contents, data.sessions, data.decisions, data.isRunning]);
  const doneHasCurrent = groups.done.some((g) => g.content.id === ui.contentId);
  const looseHasCurrent = groups.loose.some((s) => s.id === ui.sessionId);
  const looseLive = groups.loose.some((s) => data.isRunning(s.id));
  const kbOn = ui.panel?.id === 'knowledge' || ui.panel?.id === 'kb';
  return (
    <nav className="rail" aria-label="视频列表">
      <div className="rail-top">
        <span className="wordmark">VideoMaster</span>
        <button type="button" className="tool" title="跳转（⌘K）" aria-label="跳转" onClick={ui.openPalette}>
          <Icon name="search" />
        </button>
      </div>
      <Link to={{ kind: 'new' }} panel={null} className={'new-chat' + (ui.view.kind === 'new' ? ' cur' : '')} onClick={() => ui.setRailOpen(false)}>
        <Icon name="plus" />
        新视频
      </Link>
      <div className="rail-scroll">
        <div className="rail-sec">
          <span>视频</span>
        </div>
        {data.contents === undefined && <p className="muted rail-empty">正在取视频…</p>}
        {data.contents && !data.contents.length && <p className="muted rail-empty">还没有视频。点“新视频”，把资料交给数字员工。</p>}
        <ul className="vids">
          {groups.active.map((g) => (
            <VideoRow key={g.content.id} g={g} />
          ))}
        </ul>
        {groups.done.length > 0 && (
          <>
            <button type="button" className="rail-sub" aria-expanded={showDone || doneHasCurrent} onClick={() => setShowDone(!showDone)}>
              <Icon name="chevron" size={13} />
              已交付 {groups.done.length} 条
            </button>
            {(showDone || doneHasCurrent) && (
              <ul className="vids done">
                {groups.done.map((g) => (
                  <VideoRow key={g.content.id} g={g} />
                ))}
              </ul>
            )}
          </>
        )}
        {groups.loose.length > 0 && (
          <>
            <button type="button" className="rail-sub" aria-expanded={showLoose || looseHasCurrent} onClick={() => setShowLoose(!showLoose)}>
              <Icon name="chevron" size={13} />
              其他对话 {groups.loose.length} 个
              {looseLive && <span className="tally" aria-label="有对话正在处理" />}
            </button>
            {(showLoose || looseHasCurrent) && groups.loose.map((s) => <SessionRow key={s.id} s={s} />)}
          </>
        )}
      </div>
      <div className="rail-foot">
        <button type="button" className={'pl kb-link' + (kbOn ? ' on' : '')} onClick={() => ui.togglePanel({ id: 'knowledge' })}>
          <Icon name="book" size={17} />
          <span>知识库</span>
          <small>资料都在这里</small>
        </button>
        <AccountMenu />
      </div>
    </nav>
  );
}
