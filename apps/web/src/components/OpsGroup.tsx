import { useState } from 'react';
import { toolLine, type OpEntry, type ViewItem } from '../lib/derive.ts';
import { PathText } from './PathText.tsx';

type Ops = Extract<ViewItem, { type: 'ops' }>;

function Entry({ e, live }: { e: OpEntry; live?: boolean }) {
  const liveCls = live ? ' live' : '';
  switch (e.kind) {
    case 'tool': {
      const line = toolLine(e.name, e.summary);
      return (
        <li className={'op k-tool' + liveCls}>
          <span className="op-line">
            <b>{line.label}</b> <PathText text={line.text} />
          </span>
          {e.result && e.result.summary && (
            <span className="op-result">
              <PathText text={e.result.summary} />
            </span>
          )}
        </li>
      );
    }
    case 'result':
      return (
        <li className={'op k-result' + liveCls}>
          <span className="op-result">
            <PathText text={e.summary} />
          </span>
        </li>
      );
    case 'activity':
      return (
        <li className={'op k-activity' + liveCls}>
          <span className="op-line">
            <b>{e.agentName}</b> <PathText text={e.text} />
          </span>
        </li>
      );
    case 'status':
      return (
        <li className={'op k-status' + liveCls}>
          <span className="op-line">{e.text}</span>
        </li>
      );
  }
}

/** 专家模式：一串连续的操作（主 agent 工具、子代理动态、进度）收成一组，可展开。中间出错的操作不标、不计数（数字员工自己会处理）。 */
export function OpsGroup({ item, animate }: { item: Ops; animate: boolean }) {
  const [open, setOpen] = useState(false);
  const steps = item.entries.filter((e) => e.kind === 'tool' || e.kind === 'activity').length;
  const last = item.entries[item.entries.length - 1];
  return (
    <div className={'ops' + (open ? ' open' : '') + (animate ? ' enter' : '')}>
      <button type="button" className="ops-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="chev" aria-hidden="true">▸</span>
        <span>{steps ? `操作 · ${steps} 步` : '进度'}</span>
      </button>
      <ul className="ops-list">
        {open ? item.entries.map((e, i) => <Entry key={e.seq} e={e} live={item.live && i === item.entries.length - 1} />) : last && <Entry e={last} live={item.live} />}
      </ul>
    </div>
  );
}
