// 面板里的长文（脚本、字幕、转写、正文、决策页、成果文件）选中一段：找出它属于哪个来源（[data-quote-path]），变成 quote 引用。
import { basename } from './paths.ts';
import { QUOTE_MAX } from './refs.ts';

export interface QuoteSource {
  path: string;
  label: string;
  text: string;
}

const elementOf = (n: Node | null): Element | null => (!n ? null : n.nodeType === 1 ? (n as Element) : n.parentElement);

/** 选区整段落在同一个 [data-quote-path] 里（且在 root 里面）才算；返回来源和选中的原文。 */
export function selectionQuote(sel: Selection | null, root: Element | null): QuoteSource | null {
  if (!sel || !root || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const text = sel.toString().replace(/\s+\n/g, '\n').trim();
  if (!text) return null;
  const range = sel.getRangeAt(0);
  const a = elementOf(range.startContainer)?.closest('[data-quote-path]');
  const b = elementOf(range.endContainer)?.closest('[data-quote-path]');
  if (!a || a !== b || !root.contains(a)) return null;
  const path = a.getAttribute('data-quote-path') || '';
  if (!path) return null;
  return { path, label: a.getAttribute('data-quote-label') || basename(path), text: text.slice(0, QUOTE_MAX) };
}
