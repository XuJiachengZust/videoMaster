// 运行中：快速模式一行（数字员工在做什么、用了多久），上面是这一轮已经做完的最近几步；专家模式下面展开这一轮协作员工的时间线。
import type { VideoMode } from '../api/types.ts';
import type { AgentState } from '../lib/derive.ts';
import { Elapsed } from './Elapsed.tsx';
import { Icon } from './Icon.tsx';

export function LiveLine({ text, since, mode, crew, done = [] }: { text: string; since: string | null; mode: VideoMode; crew: AgentState[]; done?: string[] }) {
  const running = crew.filter((a) => a.status === 'running').length;
  return (
    <div className="live-run" role="status" aria-live="polite">
      {mode === 'fast' && done.length > 0 && (
        <ol className="live-done" aria-label="这一轮做完的">
          {done.map((s, i) => (
            <li key={`${i}-${s}`}>
              <Icon name="check" size={13} />
              <span>{s}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="live-line">
        <span className="tally" aria-hidden="true" />
        <span className="live-text">{text}</span>
        {mode === 'fast' && running > 0 && <span className="live-crew">{running} 位协作员工在帮忙</span>}
        <Elapsed since={since} className="tc" />
      </div>
      {mode === 'expert' && crew.length > 0 && (
        <ol className="crew-timeline">
          {crew.map((a) => (
            <li key={a.id} className={a.status} style={a.depth ? { marginLeft: Math.min(a.depth, 3) * 16 } : undefined}>
              <span className="node" />
              <span className="who">{a.name}</span>
              <span className="what">{a.status === 'running' ? a.last || '开始干活' : a.summary || a.last || '交回结果'}</span>
              {a.status === 'running' ? <Elapsed since={a.startedAt} className="tc" /> : <span className="tc">{a.steps} 步</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
