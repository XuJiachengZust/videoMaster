// 几个页面共用的列表：决策行、视频卡片、素材行。
import type { ReactNode } from 'react';
import type { ContentItem, DecisionRecord, Material } from '../api/types.ts';
import { relativeTime, size } from '../lib/format.ts';
import { fileUrl } from '../lib/paths.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { refOf } from '../lib/refs.ts';
import { AddRef } from './AddRef.tsx';
import { Link } from './Link.tsx';
import { StageBar } from './StageBar.tsx';

/** 面板里的一节：标题、数量、右边的动作。 */
export function Block({ title, extra, children, actions }: { title: string; extra?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="block">
      <div className="block-head">
        <h3>
          {title}
          {extra !== undefined && extra !== null && <span className="count">{extra}</span>}
        </h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** 决策一行：点开在右侧抽屉看决策页。 */
export function DecisionRows({ list, showContent = true, showPath = false }: { list: DecisionRecord[]; showContent?: boolean; showPath?: boolean }) {
  const ui = useUi();
  const { contentMap } = useData();
  return (
    <ul className="rows">
      {list.map((d) => {
        const c = d.content ? contentMap.get(d.content) : undefined;
        const waiting = d.status === '待决定';
        return (
          <li key={d.id} className="row-with-ref">
            <button
              type="button"
              className={'row-btn dec-row' + (waiting ? ' wait' : '') + (d.status === '作废' ? ' void' : '')}
              onClick={() => ui.openPanel({ id: 'decision', dec: d.id })}
              title={d.page || '决策页还没生成'}
            >
              <span className="t">{d.title || d.kind}</span>
              <span className="st">{d.status}</span>
              <span className="sub">
                <span className="kind">{d.kind}</span>
                {showContent && <span className="vid">{d.content ? c?.title || d.content : '不挂视频'}</span>}
                <span className="time">{relativeTime(d.decidedAt || d.createdAt || undefined)}</span>
                {showPath && <span className="id">{d.id}</span>}
              </span>
            </button>
            <AddRef r={refOf.decision(d)} compact />
          </li>
        );
      })}
    </ul>
  );
}

/** 视频卡片：标题、编号、阶段进度、状态、下一步。 */
export function VideoCard({ c, compact }: { c: ContentItem; compact?: boolean }) {
  const { ips } = useData();
  const waiting = c.status === '待确认';
  const ip = c.ip ? ips?.find((i) => i.id === c.ip)?.name || c.ip : c.ipName;
  return (
    <div className="vcard-wrap">
      <Link
        to={{ kind: 'video', contentId: c.id, fresh: false }}
        panel={{ id: 'video' }}
        className={'vcard' + (waiting ? ' pending' : '') + (c.status === '取消' ? ' void' : '') + (compact ? ' compact' : '')}
      >
        <span className="vcard-top">
          <span className="id">{c.id}</span>
          {ip && <span className="ip">{ip}</span>}
        </span>
        <span className="title">{c.title || '未定标题'}</span>
        <StageBar content={c} compact />
        <span className="vcard-meta">
          <span className={'tag' + (waiting ? ' wait' : '')}>{compact ? c.status || '—' : [c.stage, c.status].filter(Boolean).join(' · ')}</span>
          {c.updatedAt && <span className="time">{relativeTime(c.updatedAt)}</span>}
        </span>
        {c.next && !compact && <span className="next">下一步：{c.next}</span>}
      </Link>
      <AddRef r={refOf.content(c)} compact />
    </div>
  );
}

const KIND: Record<string, string> = { video: '视频', audio: '音频', image: '图片', doc: '文档', other: '文件' };
const STATUS: Record<string, string> = { queued: '排队', processing: '处理中', done: '已处理', error: '出错', stored: '已保存' };
const STEP_MARK: Record<string, string> = { done: '✓', error: '×', running: '…', skipped: '–' };

/** 素材一行：缩略图、名字、类型、处理状态（专家模式的对话里列出每一步）、归属视频、动作。 */
export function MaterialRow({ m, showScope, steps, action }: { m: Material; showScope?: boolean; steps?: boolean; action?: ReactNode }) {
  const { contentMap } = useData();
  const working = m.status === 'queued' || m.status === 'processing';
  const dot = m.status === 'processing' ? 'dot run' : m.status === 'error' ? 'dot err' : m.status === 'queued' ? 'dot' : 'dot on';
  const scope = m.scope && m.scope !== '_inbox' ? contentMap.get(m.scope) : undefined;
  return (
    <div className="mrow">
      <a className={'thumb' + (working ? ' busy' : '')} href={fileUrl(m.path)} target="_blank" rel="noopener" title={m.path}>
        {m.thumbnail ? <img src={fileUrl(m.thumbnail)} alt="" loading="lazy" /> : <span>{(KIND[m.kind] || '文件').slice(0, 2)}</span>}
      </a>
      <div className="info">
        <div className="name" title={m.name}>
          {m.name}
        </div>
        <div className="meta">
          <span className={dot} />
          {[STATUS[m.status] || m.status, KIND[m.kind] || m.kind, size(m.size)].filter(Boolean).join(' · ')}
          {showScope && (
            <span className="scope">
              {m.scope && m.scope !== '_inbox' ? (
                <Link to={{ kind: 'video', contentId: m.scope, fresh: false }} panel={{ id: 'video', tab: '录制' }}>
                  {scope?.title || m.scope}
                </Link>
              ) : (
                '未归属视频'
              )}
            </span>
          )}
        </div>
        {steps && !!m.steps?.length && (
          <ul className="steps">
            {m.steps.map((s, i) => (
              <li key={i} className={s.status}>
                <span className="s">{STEP_MARK[s.status] || '·'}</span>
                {s.name}
                {s.detail ? `：${s.detail}` : ''}
              </li>
            ))}
          </ul>
        )}
        {m.error && <div className="meta err">{m.error}</div>}
        {working && (
          <div className="shimmer">
            <i />
          </div>
        )}
      </div>
      {action && <div className="mrow-act">{action}</div>}
    </div>
  );
}
