// 右侧参考面板：一次一个视图，顶上一排切换（这条视频、看板、知识库、风格、决策、账号），文件和决策页单独打开时有返回。
// 面板里的长文选中一段，浮出“引用这段”，加一个 quote 引用标签。
import { itemTitle } from '../lib/knowledge.ts';
import { basename } from '../lib/paths.ts';
import { selectionQuote, type QuoteSource } from '../lib/quote.ts';
import { refOf } from '../lib/refs.ts';
import { useEffect, useRef, useState } from 'react';
import type { Panel, PanelId } from '../lib/route.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { Icon } from './Icon.tsx';
import { DecisionDoc } from './panels/DecisionDoc.tsx';
import { KnowledgeItemPanel, KnowledgePanel } from './panels/Knowledge.tsx';
import { AccountPanel, BoardPanel, DecisionsPanel, DocPanel, StylesPanel } from './panels/Panels.tsx';
import { VideoPanel } from './panels/VideoPanel.tsx';

const TABS: { id: PanelId; label: string }[] = [
  { id: 'video', label: '这条视频' },
  { id: 'board', label: '看板' },
  { id: 'knowledge', label: '知识库' },
  { id: 'styles', label: '风格' },
  { id: 'decisions', label: '决策' },
  { id: 'account', label: 'IP 与用量' },
];

export function panelTitle(panel: Panel, ctx: { contentTitle?: string | null; decisionTitle?: string | null; kbTitle?: string | null }): string {
  switch (panel.id) {
    case 'video':
      return ctx.contentTitle || '这条视频';
    case 'board':
      return '视频看板';
    case 'knowledge':
      return '知识库';
    case 'styles':
      return '风格与模板';
    case 'decisions':
      return '决策记录';
    case 'account':
      return 'IP 与用量';
    case 'doc':
      return basename(panel.path);
    case 'decision':
      return ctx.decisionTitle || panel.dec;
    case 'kb':
      return ctx.kbTitle || '知识库';
  }
}

export function PanelHost({ panel }: { panel: Panel }) {
  const data = useData();
  const ui = useUi();
  const record = panel.id === 'decision' ? data.decisionMap.get(panel.dec) : undefined;
  // video 面板可以带 cid 看别的视频（点对话里的视频引用）
  const videoId = panel.id === 'video' && panel.cid ? panel.cid : ui.contentId;
  // 标签只留主线上的两页（这条视频、知识库）；从账号菜单或 ⌘K 打开别的面板时，它也临时出现在标签里
  const tabs = TABS.filter((t) => (t.id === 'video' ? !!videoId : t.id === 'knowledge' || t.id === panel.id));
  const content = videoId ? data.contentMap.get(videoId) : undefined;
  const transient = panel.id === 'doc' || panel.id === 'decision' || panel.id === 'kb';
  const kbItem = panel.id === 'kb' ? data.materialMap.get(panel.item) : undefined;
  const bodyRef = useRef<HTMLDivElement>(null);
  const title = panelTitle(panel, { contentTitle: content?.title, decisionTitle: record?.title, kbTitle: kbItem ? itemTitle(kbItem) : null });
  let body;
  switch (panel.id) {
    case 'video':
      body = videoId ? (
        <VideoPanel contentId={videoId} tab={panel.tab} onTab={(tab) => ui.openPanel({ id: 'video', tab, ...(panel.cid ? { cid: panel.cid } : {}) })} />
      ) : (
        <p className="muted">这个对话没绑视频。</p>
      );
      break;
    case 'board':
      body = <BoardPanel />;
      break;
    case 'knowledge':
      body = <KnowledgePanel />;
      break;
    case 'styles':
      body = <StylesPanel />;
      break;
    case 'decisions':
      body = <DecisionsPanel />;
      break;
    case 'account':
      body = <AccountPanel />;
      break;
    case 'doc':
      body = <DocPanel path={panel.path} at={panel.at} />;
      break;
    case 'kb':
      body = <KnowledgeItemPanel id={panel.item} />;
      break;
    case 'decision':
      body = record ? (
        <DecisionDoc record={record} contentTitle={record.content ? data.contentMap.get(record.content)?.title : null} />
      ) : (
        <p className="muted">{data.decisions ? `没有 ${panel.dec} 这个决策` : '正在取…'}</p>
      );
  }
  return (
    <aside className="panel" aria-label={`参考面板：${title}`}>
      <div className="panel-top">
        <nav className="panel-tabs" aria-label="面板">
          {tabs.map((t) => (
            <button key={t.id} type="button" aria-pressed={panel.id === t.id || (panel.id === 'kb' && t.id === 'knowledge')} onClick={() => ui.openPanel({ id: t.id })}>
              {t.label}
            </button>
          ))}
        </nav>
        <button type="button" className="tool" aria-label="收起参考面板" title="收起" onClick={() => ui.openPanel(null)}>
          <Icon name="close" />
        </button>
      </div>
      {transient && (
        <div className="panel-crumb">
          <button type="button" className="tool" aria-label={panel.id === 'kb' ? '返回知识库' : '返回'} onClick={() => (panel.id === 'kb' ? ui.openPanel({ id: 'knowledge' }) : history.back())}>
            <Icon name="back" size={16} />
          </button>
          <b title={title}>{title}</b>
        </div>
      )}
      <div className="panel-body" ref={bodyRef}>
        {body}
      </div>
      <QuotePop root={bodyRef} />
    </aside>
  );
}

/** 选中面板里一段长文后浮在选区上方的“引用这段”。 */
function QuotePop({ root }: { root: React.RefObject<HTMLDivElement | null> }) {
  const ui = useUi();
  const [q, setQ] = useState<(QuoteSource & { x: number; y: number }) | null>(null);
  useEffect(() => {
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const sel = document.getSelection();
        const found = selectionQuote(sel, root.current);
        if (!found || !sel) return setQ(null);
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        const box = root.current!.getBoundingClientRect();
        // 选区滚出面板就收起
        if (rect.bottom < box.top || rect.top > box.bottom) return setQ(null);
        setQ({ ...found, x: Math.min(Math.max(rect.left + rect.width / 2, box.left + 60), box.right - 60), y: Math.max(rect.top, box.top + 40) });
      });
    };
    const body = root.current;
    document.addEventListener('selectionchange', update);
    body?.addEventListener('scroll', update, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', update);
      body?.removeEventListener('scroll', update);
    };
  }, [root]);
  if (!q) return null;
  return (
    <button
      type="button"
      className="quote-pop"
      style={{ left: q.x, top: q.y }}
      // 按下时别把选区弄丢
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        ui.addRef(refOf.quote(q.path, q.label, q.text));
        document.getSelection()?.removeAllRanges();
        setQ(null);
      }}
    >
      <Icon name="plus" size={14} />
      引用这段
    </button>
  );
}
