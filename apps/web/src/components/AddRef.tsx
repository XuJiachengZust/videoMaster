// 一键加入对话：右侧面板里每样东西旁边的按钮。点了在当前对话的输入框里加一个引用标签（不发出），已经加过的显示“已加入”。
import type { MouseEvent } from 'react';
import { hasRef, type Ref } from '../lib/refs.ts';
import { useUi } from '../state/ui.tsx';
import { Icon } from './Icon.tsx';

/** r 可以是函数：点的那一刻才取（成片带当前播放位置）。compact 只显示图标（列表行里用）。 */
export function AddRef({ r, compact, label = '加入对话' }: { r: Ref | (() => Ref); compact?: boolean; label?: string }) {
  const ui = useUi();
  const get = () => (typeof r === 'function' ? r() : r);
  const on = hasRef(ui.refs, get());
  const title = on ? '已在输入框里（再点一下更新）' : '加入对话：在输入框里加一个引用';
  return (
    <button
      type="button"
      className={'addref' + (compact ? ' icon' : '') + (on ? ' on' : '')}
      title={title}
      aria-label={compact ? title : undefined}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        ui.addRef(get());
      }}
    >
      <Icon name={on ? 'check' : 'plus'} size={compact ? 15 : 14} />
      {!compact && <span>{on ? '已加入' : label}</span>}
    </button>
  );
}
