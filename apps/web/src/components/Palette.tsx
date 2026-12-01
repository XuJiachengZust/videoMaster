// ⌘K：跳到某条视频、某个面板、某个对话，或开新对话；当前是快速模式的视频时能切到专家模式（在视频面板里确认）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { paletteItems, type PaletteItem } from '../lib/palette.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { Icon } from './Icon.tsx';

export function Palette({ onClose }: { onClose(): void }) {
  const data = useData();
  const ui = useUi();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const items = useMemo(() => paletteItems(q, data.contents || [], data.sessions || [], ui.contentId), [q, data.contents, data.sessions, ui.contentId]);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => setActive(0), [q]);

  const run = (it: PaletteItem) => {
    onClose();
    if (it.action === 'to-expert' && ui.contentId) ui.askExpert(ui.contentId);
    else if (it.view) ui.go(it.view, it.panel !== undefined ? { panel: it.panel } : undefined);
    else if (it.panel !== undefined) ui.openPanel(it.panel);
  };

  let group = '';
  return (
    <div className="palette-scrim" onClick={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="跳转" onClick={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={input}
            value={q}
            placeholder="找视频、对话、面板"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const n = items.length || 1;
                setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && items[active]) {
                e.preventDefault();
                run(items[active]);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul className="palette-list" role="listbox">
          {!items.length && <li className="palette-empty">没找到。换个说法试试，比如视频编号 CNT-0003。</li>}
          {items.map((it, i) => {
            const head = it.group !== group ? (group = it.group) : null;
            return (
              <li key={it.key}>
                {head && <div className="palette-group">{head}</div>}
                <button type="button" role="option" aria-selected={i === active} className={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => run(it)}>
                  <span className="pl-label">{it.label}</span>
                  <span className="pl-hint">{it.hint}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
