import { useMemo } from 'react';
import { refOf } from '../../lib/refs.ts';
import { AddRef } from '../AddRef.tsx';
import type { DecisionRecord } from '../../api/types.ts';
import { renderMarkdown, splitFrontMatter } from '../../lib/markdown.ts';
import { dirname, fileUrl } from '../../lib/paths.ts';
import { useFileText } from '../FileDoc.tsx';

// 头部已经显示的字段，front matter 里就不再重复
const SHOWN = new Set(['id', '编号', 'kind', 'type', '类型', 'content', '所属视频', 'status', '状态', 'title', '标题']);
const LABEL: Record<string, string> = { opened: '发起时间', created: '发起时间', decided: '决定时间', closed: '决定时间', source: '来源', actor: '谁', session: '会话' };

/** 决策页：从 /api/files 取 Markdown 渲染，页面里的成片、封面照样内嵌。 */
/** 决策页：从 /api/files 取 Markdown 渲染，页面里的成片、封面照样内嵌。 */
export function DecisionDoc({ record, contentTitle }: { record: DecisionRecord; contentTitle?: string | null }) {
  const page = record.page;
  const { text, error } = useFileText(page, record.status === '待决定' ? 0 : 1);
  const parsed = useMemo(() => {
    if (text === undefined) return null;
    const { meta, body } = splitFrontMatter(text);
    // 正文第一行的大标题和头部标题相同时去掉
    const m = /^\s*#\s+(.+)\n/.exec(body);
    const rest = m && m[1].trim() === record.title.trim() ? body.slice(m[0].length) : body;
    return { meta: meta.filter(([k]) => !SHOWN.has(k)).map(([k, v]) => [LABEL[k] || k, v] as [string, string]), body: rest };
  }, [text, record.title]);
  const html = useMemo(() => (parsed && page ? renderMarkdown(parsed.body, { base: dirname(page) }) : ''), [parsed, page]);
  const waiting = record.status === '待决定';
  return (
    <div className="doc">
      <div className="doc-meta">
        <span className={'tag' + (waiting ? ' wait' : '')}>{record.status || '—'}</span>
        <span>{record.kind}</span>
        {record.content && <span>{contentTitle || record.content}</span>}
        <span className="id">{record.id}</span>
        {page && (
          <a href={fileUrl(page)} target="_blank" rel="noopener" title={page}>
            原文
          </a>
        )}
        <AddRef r={refOf.decision(record)} />
      </div>
      {parsed && parsed.meta.length > 0 && (
        <dl className="fm">
          {parsed.meta.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {!page && <p className="muted">决策页还没生成</p>}
      {page && error && <p className="muted">{error === '文件还没生成' ? '决策页还没生成' : error}</p>}
      {page && !parsed && !error && <p className="muted">正在取决策页…</p>}
      {parsed && <div className="md" data-quote-path={page || undefined} data-quote-label={`决策页 ${record.id}`} dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  );
}
