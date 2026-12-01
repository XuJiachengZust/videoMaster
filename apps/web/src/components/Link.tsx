import type { MouseEvent, ReactNode } from 'react';
import type { Panel, View } from '../lib/route.ts';
import { useUi } from '../state/ui.tsx';

/** 站内链接：普通点击走前端路由，带修饰键（新标签页打开）照浏览器默认。panel 不给时保留当前面板。 */
export function Link({ to, panel, className, title, children, onClick }: { to: View; panel?: Panel | null; className?: string; title?: string; children: ReactNode; onClick?(): void }) {
  const ui = useUi();
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onClick?.();
    ui.go(to, panel === undefined ? undefined : { panel });
  };
  return (
    <a href={ui.href(to, panel)} className={className} title={title} onClick={go}>
      {children}
    </a>
  );
}
