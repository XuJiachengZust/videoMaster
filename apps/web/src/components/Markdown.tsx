import { memo, useContext, useMemo } from 'react';
import { renderMarkdown } from '../lib/markdown.ts';
import { UiCtx } from '../state/ui.tsx';

/**
 * 数字员工的回复。HTML 已清洗；同一段文字不重设 innerHTML，播放中的视频不会被打断。skip 里的文件交给卡片显示。
 * 工作区文件的链接（data-path）点了在右侧面板打开，不跳页；按住 ⌘／Ctrl 点照旧在新标签页开原文件。
 */
export const Markdown = memo(function Markdown({ text, skip }: { text: string; skip?: string }) {
  const ui = useContext(UiCtx);
  const html = useMemo(() => renderMarkdown(text, skip ? { skipMedia: new Set(skip.split('\n')) } : {}), [text, skip]);
  return (
    <div
      className="md"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest?.('a[data-path]') as HTMLAnchorElement | null;
        if (!a || !ui || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        ui.openPanel({ id: 'doc', path: a.dataset.path! });
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
