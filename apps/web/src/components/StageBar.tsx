import type { ContentItem } from '../api/types.ts';
import { stageSteps } from '../lib/stages.ts';

/** 阶段进度：选题 → 脚本 → 录制 → 剪辑 → 成片 → 已交付。 */
export function StageBar({ content, compact }: { content: Pick<ContentItem, 'stage' | 'status'>; compact?: boolean }) {
  const steps = stageSteps(content);
  if (compact)
    return (
      <span className="mini6" aria-label={`${content.stage || ''} · ${content.status || ''}`}>
        {steps.map((s) => (
          <i key={s.name} className={s.state} title={s.name} />
        ))}
      </span>
    );
  return (
    <ol className="steps6">
      {steps.map((s, i) => (
        <li key={s.name} className={s.state}>
          <i />
          <span className="n">{String(i + 1).padStart(2, '0')}</span>
          <b>{s.name}</b>
          <small>{s.state === 'wait' ? '待确认' : s.state === 'now' ? content.status || '进行中' : s.state === 'stopped' ? content.status : s.state === 'done' ? '完成' : ''}</small>
        </li>
      ))}
    </ol>
  );
}
