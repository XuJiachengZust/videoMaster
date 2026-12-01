// 对话顶上：抽屉按钮（窄屏）、对话标题；绑了视频时是标题 + 状态 + 一条细的阶段进度，点一下打开“这条视频”面板；右边是面板开关。
// 同一条视频有几个对话时，前面多一个“这条视频的 N 个对话”菜单：列出这些对话（标题和时间），最后一项是开新对话。
// 模式是每条视频各自的，所以绑了视频时顶栏常驻一个“快速｜专家”开关：不打开面板也看得到、切得了（docs/mvp.md“视频的模式：快速和专家”）。
import { useCallback, useRef, useState } from 'react';
import type { SessionMeta, StudioReadiness } from '../api/types.ts';
import { useDismiss } from '../hooks/useDismiss.ts';
import { useModeSwitch } from '../hooks/useModeSwitch.ts';
import { useStudioReady } from '../hooks/useStudioReady.ts';
import { relativeTime } from '../lib/format.ts';
import { inVideo } from '../lib/layout.ts';
import { sessionName } from '../lib/paths.ts';
import { stageSteps } from '../lib/stages.ts';
import { canOpenBench } from '../lib/studio.ts';
import { EXPERT_CONFIRM, EXPERT_LOCKED } from '../lib/viewmode.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { Icon } from './Icon.tsx';

export function StageStrip({ stage, status }: { stage: string | null; status: string | null }) {
  const steps = stageSteps({ stage, status });
  return (
    <span className="strip" aria-label={`${stage || ''} ${status || ''}`}>
      {steps.map((s) => (
        <span key={s.name} className={'seg ' + s.state}>
          <i />
          <span className="lbl">{s.name}</span>
        </span>
      ))}
    </span>
  );
}

/** 这条视频的几个对话：一个按钮，点开往下弹列表。 */
function SessionMenu({ list, contentId }: { list: SessionMeta[]; contentId: string }) {
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  return (
    <div className="sess-menu" ref={box}>
      <button type="button" className="sess-menu-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="long">这条视频的 </span>
        {list.length} 个对话
        <Icon name="chevron" size={13} />
      </button>
      {open && (
        <div className="sess-menu-list" role="menu">
          {list.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitemradio"
              aria-checked={s.id === ui.sessionId}
              onClick={() => {
                close();
                ui.go({ kind: 'chat', sessionId: s.id });
              }}
            >
              <span className="t">{sessionName(s.title)}</span>
              <span className="m">{s.id === ui.sessionId ? <Icon name="check" size={14} /> : relativeTime(s.updatedAt || s.createdAt)}</span>
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            className="new"
            onClick={() => {
              close();
              ui.go({ kind: 'video', contentId, fresh: true });
            }}
          >
            <Icon name="plus" size={14} />
            这条视频开新对话
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 顶栏的“快速｜专家”开关。切到专家先在下面弹一句确认；已经有工程（或正在准备）的专家视频锁在专家，悬停说明为什么；
 * 切不成的原因安静地写在下面（点别处收起）。
 */
function ModeSwitch({ contentId, expert, studio }: { contentId: string; expert: boolean; studio: StudioReadiness | null }) {
  const { busy, why, switchTo, clearWhy } = useModeSwitch(contentId);
  const [ask, setAsk] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setAsk(false);
    clearWhy();
  }, [clearWhy]);
  useDismiss(ask || !!why, close, box);
  const locked = expert && (studio === 'ready' || studio === 'preparing');
  return (
    <div className="mode-switch" ref={box}>
      <div className="mode-seg" role="radiogroup" aria-label="这条视频的模式">
        <button
          type="button"
          role="radio"
          aria-checked={!expert}
          disabled={busy || locked}
          title={locked ? EXPERT_LOCKED : '快速模式：只看结果，数字员工用设置好的工具出片'}
          onClick={() => {
            if (expert) void switchTo('fast');
          }}
        >
          快速
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={expert}
          disabled={busy}
          title="专家模式：看每一步，到剪辑时在视频工作台里逐帧精修"
          onClick={() => {
            if (!expert) setAsk(true);
          }}
        >
          专家
        </button>
      </div>
      {ask && !expert && (
        <div className="mode-pop" role="dialog" aria-label="切到专家模式">
          <p>
            <b>切到专家模式？</b>
            {EXPERT_CONFIRM}
          </p>
          <div className="vp-confirm-act">
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={async () => {
                if (await switchTo('expert')) setAsk(false);
              }}
            >
              {busy ? '正在切…' : '切到专家模式'}
            </button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={close}>
              先不切
            </button>
          </div>
          {why && <p className="mode-why">{why}</p>}
        </div>
      )}
      {why && !ask && (
        <p className="mode-pop mode-why" role="status">
          {why}
        </p>
      )}
    </div>
  );
}

export function ChatHeader({ running }: { running: boolean }) {
  const data = useData();
  const ui = useUi();
  const content = ui.contentId ? data.contentMap.get(ui.contentId) : undefined;
  const meta = ui.sessionId ? data.sessions?.find((s) => s.id === ui.sessionId) : undefined;
  const siblings = ui.contentId ? (data.sessions || []).filter((s) => inVideo(s, ui.contentId!)) : [];
  const drawer = !ui.railDocked;
  const panelOpen = !!ui.panel;
  // 专家模式的视频、工程建好了：对话头上一个“工作台”开关（手机上不给；还没工程时视频面板里说什么时候能开）
  const studio = useStudioReady(content?.id ?? null, content?.mode === 'expert', content?.studio);
  const benchOn = !!content && ui.bench === content.id;
  const benchable = !!content && canOpenBench(content, ui.layout) && (studio === 'ready' || benchOn);
  return (
    <header className={'chat-head' + (content ? ' has-video' : '')}>
      {drawer && (
        <button type="button" className="tool" aria-label="打开对话列表" onClick={() => ui.setRailOpen(true)}>
          <Icon name="menu" />
        </button>
      )}
      {content ? (
        <button type="button" className="video-head" onClick={() => ui.togglePanel({ id: 'video' })} aria-expanded={ui.panel?.id === 'video'} title="打开这条视频">
          <span className="vh-title">
            <b>{content.title || '未定标题'}</b>
            {content.status === '待确认' && <span className="vh-wait">等你拍板</span>}
          </span>
          <StageStrip stage={content.stage} status={content.status} />
        </button>
      ) : (
        <div className="plain-head">
          <b>{ui.sessionId ? sessionName(meta?.title) : '新视频'}</b>
          {meta?.source === 'feishu' && <span className="tag">终端</span>}
          {running && <span className="tally" aria-label="正在处理" />}
        </div>
      )}
      <div className="head-tools">
        {content && <ModeSwitch contentId={content.id} expert={content.mode === 'expert'} studio={studio} />}
        {content && (siblings.length > 1 || (!ui.sessionId && siblings.length > 0)) && <SessionMenu list={siblings} contentId={content.id} />}
        {benchable && (
          <button
            type="button"
            className={'bench-toggle' + (benchOn ? ' on' : '')}
            aria-pressed={benchOn}
            title={benchOn ? '收起视频工作台' : '打开视频工作台：逐帧看、点选画面细改'}
            onClick={() => (benchOn ? ui.closeBench() : ui.openBench(content!.id))}
          >
            <Icon name="studio" size={15} />
            工作台
          </button>
        )}
        <button type="button" className={'tool' + (panelOpen ? ' on' : '')} title={panelOpen ? '收起参考面板' : '打开参考面板'} aria-label="参考面板" aria-pressed={panelOpen} onClick={() => ui.openPanel(panelOpen ? null : content ? { id: 'video' } : { id: 'board' })}>
          <Icon name="panel" />
        </button>
      </div>
    </header>
  );
}
