// 知识库面板：贴链接导入（后台流水线，不经过数字员工，直接 POST）、上传、按来源筛选和搜索；
// 条目详情在面板里打开：元数据、封面、联系表、字幕／转写／正文全文；动作按钮只往输入框加动作标签和这条资料的引用。
import { useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react';
import { api } from '../../api/client.ts';
import type { KnowledgeText, Material } from '../../api/types.ts';
import { size } from '../../lib/format.ts';
import {
  authorLabel,
  currentStep,
  cueTime,
  dateLabel,
  detailFacts,
  detailTexts,
  detectLink,
  filterKnowledge,
  canReplace,
  isReference,
  sortKnowledge,
  importResultText,
  isImporting,
  coverShape,
  isVideoItem,
  itemTitle,
  lengthLabel,
  needsUpload,
  parseCues,
  parseTimedLines,
  SOURCES,
  sourceCounts,
  siteOf,
  sourceOf,
  stateLabel,
  statItems,
  textFormat,
  usedByLabels,
  type SourceFilter,
} from '../../lib/knowledge.ts';
import { renderMarkdown } from '../../lib/markdown.ts';
import { basename, dirname, fileUrl, mediaKind } from '../../lib/paths.ts';
import { actions } from '../../lib/intents.ts';
import { refOf } from '../../lib/refs.ts';
import { AddRef } from '../AddRef.tsx';
import { IpBlock } from './Panels.tsx';
import { useData } from '../../state/data.tsx';
import { useUi, useViewMode } from '../../state/ui.tsx';
import { useFileText } from '../FileDoc.tsx';
import { Icon } from '../Icon.tsx';
import { Link } from '../Link.tsx';
import { UploadButton } from '../UploadButton.tsx';

const STEP_MARK: Record<string, string> = { done: '✓', error: '×', running: '…', processing: '…', skipped: '–' };

/** 顶部的“贴链接”：平台视频或网页文章，提交即 POST /api/knowledge。 */
function LinkImport() {
  const data = useData();
  const ui = useUi();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'ok' | 'error'; text: string; id?: string } | null>(null);
  const link = detectLink(text, typeof location === 'undefined' ? undefined : location.hostname);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!link) {
      setResult({ kind: 'error', text: text.trim() ? '没认出链接。贴平台视频的分享链接或网页地址' : '先贴一个链接' });
      return;
    }
    if (link.kind === 'unsupported') {
      setResult({ kind: 'error', text: `${link.platform}的视频不能直接导入，保存到手机后点下面“上传文件”` });
      return;
    }
    setBusy(true);
    try {
      const r = await data.addKnowledge(link.url);
      setResult({ kind: 'ok', text: importResultText(r), id: r.id });
      setText('');
    } catch (err) {
      setResult({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="kb-import" onSubmit={submit}>
      <div className="kb-paste">
        <Icon name="link" size={17} />
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
          placeholder="贴抖音、小红书、B 站、YouTube 或文章链接"
          aria-label="贴链接导入知识库"
          enterKeyHint="go"
        />
        <button type="submit" className="btn sm primary" disabled={busy || !text.trim()}>
          {busy ? '导入中' : '导入'}
        </button>
      </div>
      {link && !result && (
        <p className="kb-detected">
          {link.kind === 'video' ? `${link.platform}视频` : link.kind === 'article' ? (link.site === '公众号' ? '公众号文章' : `网页文章 · ${link.site}`) : `${link.platform}不能直接导入`}
        </p>
      )}
      {result && (
        <p className={'kb-result ' + result.kind} role="status">
          {result.kind === 'ok' && <Icon name="check" size={14} />}
          {result.text}
          {result.id && (
            <button type="button" className="more" onClick={() => ui.openPanel({ id: 'kb', item: result.id! })}>
              查看
            </button>
          )}
        </p>
      )}
    </form>
  );
}

function Cover({ m, className }: { m: Material; className?: string }) {
  const src = m.cover || m.thumbnail || (mediaKind(m.path) === 'image' ? m.path : null);
  const src0 = sourceOf(m);
  const ext = (m.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toUpperCase();
  const label = m.origin === 'article' ? '文' : src0 === '上传' ? ext.slice(0, 4) || '文件' : src0;
  return (
    <span className={`kb-cover ${coverShape(m)}` + (isImporting(m) ? ' busy' : '') + (className ? ` ${className}` : '')} aria-hidden="true">
      {src ? <img src={fileUrl(src)} alt="" loading="lazy" /> : <span className="kb-cover-label">{label}</span>}
    </span>
  );
}

/**
 * “需要上传”的条目：视频链接导不进来的，补传的视频挂到这一条上（replaces），传的时候显示进度，传完这条回到处理中；
 * 文章导不进来的照旧单独上传（新的一条）。
 */
function ReplaceUpload({ m, scope, className }: { m: Material; scope: string | null; className: string }) {
  const { uploads } = useData();
  const replace = canReplace(m);
  const up = uploads.items.find((u) => u.replaces === m.id && u.status !== 'done');
  if (up?.status === 'uploading') return <span className="kb-uploading">正在上传 {up.size ? Math.round((up.loaded / up.size) * 100) : 0}%</span>;
  return (
    <>
      {up?.status === 'error' && <span className="kb-upload-err">{up.error}</span>}
      <UploadButton scope={scope || '_inbox'} tag="library" replaces={replace ? m.id : undefined} accept={replace ? 'video/*' : undefined} className={className}>
        <Icon name="upload" size={15} />
        {replace ? '上传视频' : '上传文件'}
      </UploadButton>
    </>
  );
}

function KbRow({ m }: { m: Material }) {
  const data = useData();
  const ui = useUi();
  const src = sourceOf(m);
  const used = usedByLabels(m, data.contentMap, data.styles);
  const scope = m.scope && /^CNT-/.test(m.scope) ? m.scope : null;
  const state = stateLabel(m);
  const step = isImporting(m) ? currentStep(m) : null;
  const byline = [src === '上传' ? null : src, authorLabel(m), lengthLabel(m), m.origin === 'upload' ? size(m.size) : dateLabel(m.publishedAt)].filter((x): x is string => !!x);
  return (
    <li className={'kb-row' + (needsUpload(m) ? ' need' : isImporting(m) ? ' busy' : m.status === 'error' ? ' err' : '')}>
      <button type="button" className="kb-main" onClick={() => ui.openPanel({ id: 'kb', item: m.id })}>
        <Cover m={m} />
        <span className="kb-text">
          <span className="kb-title">{itemTitle(m)}</span>
          <span className="kb-by">
            {byline.map((b, i) => (
              <span key={i}>{b}</span>
            ))}
          </span>
          {(scope || used.length > 0) && (
            <span className="kb-use">
              {scope && <span>归属 {data.contentMap.get(scope)?.title ? `《${data.contentMap.get(scope)!.title}》` : scope}</span>}
              {used.length > 0 && <span>用在 {used.map((u) => (u.kind === 'style' ? `模板「${u.label}」` : u.kind === 'video' ? `《${u.label}》` : u.label)).join('、')}</span>}
            </span>
          )}
          {state && (
            <span className="kb-state">
              {isImporting(m) && <span className="tally" />}
              {state}
              {step?.detail ? `：${step.detail}` : ''}
            </span>
          )}
        </span>
      </button>
      <AddRef r={refOf.knowledge(m)} compact />
      {needsUpload(m) && (
        <div className="kb-need">
          <p>{m.message || m.error || '这个链接导不进来，把视频保存到手机或录屏后上传'}</p>
          <ReplaceUpload m={m} scope={scope} className="btn sm" />
        </div>
      )}
    </li>
  );
}

export function KnowledgePanel() {
  const data = useData();
  const { uploads } = data;
  const [over, setOver] = useState(false);
  const [source, setSource] = useState<SourceFilter>('全部');
  const [q, setQ] = useState('');
  const [searched, setSearched] = useState<{ q: string; items: Material[] } | null>(null);
  // 补传给“需要上传”条目的，进度显示在那一条上，不在这里
  const library = uploads.items.filter((u) => u.tag === 'library' && !u.replaces);
  const all = useMemo(() => data.materials || [], [data.materials]);

  useEffect(() => {
    const done = uploads.items.filter((u) => u.tag === 'library' && u.status === 'done' && u.material && data.materials?.some((m) => m.id === u.material!.id));
    if (done.length) uploads.consume(done.map((u) => u.key));
  }, [data.materials, uploads]);

  // 关键词交给 GET /api/knowledge?q=（能搜到全文）；接口还没有时前端按标题、作者、链接筛
  const query = q.trim();
  useEffect(() => {
    if (!query || data.knowledgeFallback) return;
    let alive = true;
    const t = setTimeout(() => {
      api.knowledge({ q: query }).then(
        (r) => alive && setSearched(r.fallback ? null : { q: query, items: r.items }),
        () => alive && setSearched(null),
      );
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, data.knowledgeFallback, data.materials]);

  const server = query && searched?.q === query ? searched.items : null;
  const counts = useMemo(() => sourceCounts(server || filterKnowledge(all, { source: '全部', q: query })), [server, all, query]);
  const shown = useMemo(() => filterKnowledge(server || all, { source, q: query, serverSearched: !!server }), [server, all, source, query]);

  // 不拦冒泡：外壳要靠 drop 收起整页的拖放提示（它看到落在 .kb 里就不再上传）
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) uploads.add(files, '_inbox', 'library');
  };

  return (
    <div
      className={'kb' + (over ? ' over' : '')}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <LinkImport />
      <div className="kb-upload">
        <UploadButton scope="_inbox" tag="library" className="btn sm ghost">
          <Icon name="upload" size={15} />
          上传文件
        </UploadButton>
        <span className="muted">文档、录音、旧视频都行，也可以拖进来</span>
      </div>
      {library.map((u) => (
        <div key={u.key} className={'uprow ' + u.status}>
          <span className="name">{u.name}</span>
          <span className="pct">{u.status === 'error' ? u.error : u.status === 'done' ? '已上传' : `${u.size ? Math.round((u.loaded / u.size) * 100) : 0}%`}</span>
          <span className="bar">
            <i style={{ transform: `scaleX(${u.size ? u.loaded / u.size : 0})` }} />
          </span>
        </div>
      ))}

      <div className="kb-find">
        <label className="kb-search">
          <Icon name="search" size={16} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜标题、作者、字幕和正文" aria-label="搜索知识库" />
        </label>
        {/* 资料少的时候不用筛 */}
        {(data.materials?.length || 0) > 6 && (
          <nav className="kb-sources" aria-label="按来源筛选">
            {(['全部', ...SOURCES] as SourceFilter[])
              .filter((s) => s === '全部' || s === source || counts[s] > 0)
              .map((s) => (
                <button key={s} type="button" aria-pressed={source === s} onClick={() => setSource(s)}>
                  {s}
                  <span className="n">{counts[s]}</span>
                </button>
              ))}
          </nav>
        )}
      </div>

      {data.materials === undefined ? (
        <p className="muted">正在取…</p>
      ) : shown.length ? (
        <ul className="kb-list">
          {shown.map((m) => (
            <KbRow key={m.id} m={m} />
          ))}
        </ul>
      ) : (
        <p className="kb-empty">{query ? `没搜到“${query}”` : source !== '全部' ? `还没有来自${source}的资料` : '知识库还是空的。贴一个对标视频或文章链接，或者上传公司资料'}</p>
      )}

      {source === '全部' && !query && <IpBlock />}
    </div>
  );
}

/* ---------- 条目详情 ---------- */

/** 详情：先用列表里的记录，再取 GET /api/knowledge/<编号>（带全文）；导入中跟着列表的进度重取。 */
function useKnowledgeItem(id: string): { item: Material | null; error: string | null } {
  const data = useData();
  const base = data.materialMap.get(id) || null;
  const [detail, setDetail] = useState<{ id: string; item: Material } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sig = base ? `${base.status}|${base.steps.map((s) => s.status).join(',')}|${(base.texts || []).length}` : '';
  useEffect(() => {
    let alive = true;
    api.knowledgeItem(id).then(
      (item) => {
        if (!alive) return;
        setDetail({ id, item });
        setError(null);
      },
      (err: Error) => alive && setError(err.message),
    );
    return () => {
      alive = false;
    };
  }, [id, sig, data.version]);
  const fromDetail = detail?.id === id ? detail.item : null;
  // 列表的状态更新得更勤：导入中用列表的状态和步骤，其余用详情（带全文）
  const item = fromDetail && base ? { ...fromDetail, status: base.status, steps: base.steps, usedBy: base.usedBy?.length ? base.usedBy : fromDetail.usedBy } : fromDetail || base;
  return { item, error: item ? null : error };
}

function TextBody({ t, title, quotePath, quoteLabel }: { t: KnowledgeText; title?: string | null; quotePath: string; quoteLabel: string }) {
  const data = useData();
  const inline = typeof t.text === 'string' ? t.text : null;
  const { text: fetched, error } = useFileText(inline === null && t.path ? t.path : null, data.version);
  const text = inline ?? fetched;
  const fmt = textFormat({ path: t.path, text });
  const timed = useMemo(() => {
    if (!text || fmt !== 'cues') return { intro: [] as string[], cues: [] as ReturnType<typeof parseCues> };
    const srt = parseCues(text);
    return srt.length ? { intro: [], cues: srt } : parseTimedLines(text);
  }, [text, fmt]);
  const cues = timed.cues;
  const html = useMemo(() => {
    if (!text || fmt !== 'markdown') return '';
    let body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
    // 正文第一行的大标题和条目标题一样时不再重复
    const h1 = /^\s*#\s+(.+)\n/.exec(body);
    if (h1 && title && h1[1].trim() === title.trim()) body = body.slice(h1[0].length);
    return renderMarkdown(body, t.path ? { base: dirname(t.path) } : {});
  }, [text, fmt, t.path, title]);
  if (error && !text) return <p className="muted">{error}</p>;
  if (text === undefined || text === null) return <p className="muted">正在取…</p>;
  if (!text.trim()) return <p className="muted">这份是空的</p>;
  const wrap = (node: React.ReactNode) => (
    <div data-quote-path={quotePath || undefined} data-quote-label={quoteLabel}>
      {node}
    </div>
  );
  if (fmt === 'cues')
    return wrap(
      cues.length ? (
        <>
          {timed.intro.length > 0 && (
            <div className="cue-intro">
              {timed.intro.map((l, i) => (
                <p key={i}>{l}</p>
              ))}
            </div>
          )}
          <ol className="cues">
            {cues.map((c, i) => (
              <li key={i}>
                <span className="tc">{cueTime(c.start)}</span>
                <span className="cue-text">{c.text}</span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <pre className="plain">{text}</pre>
      ),
    );
  if (fmt === 'markdown') return wrap(<div className="md kb-article" dangerouslySetInnerHTML={{ __html: html }} />);
  return wrap(
    <div className="kb-plain">
      {text
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p, i) => (
          <p key={i}>{p}</p>
        ))}
    </div>,
  );
}

function AssignPicker({ m, onDone }: { m: Material; onDone(): void }) {
  const data = useData();
  const ui = useUi();
  const list = (data.contents || []).filter((c) => c.status !== '取消' && c.stage !== '已交付' && c.id !== m.scope);
  return (
    <div className="kbd-assign" role="listbox" aria-label="归到哪条视频">
      {list.length ? (
        list.map((c) => (
          <button
            key={c.id}
            type="button"
            role="option"
            aria-selected={false}
            onClick={() => {
              ui.act(actions.assignToVideo(m, c));
              onDone();
            }}
          >
            <span className="id">{c.id}</span>
            <span className="t">{c.title || c.id}</span>
            <span className="st">{c.stage}</span>
          </button>
        ))
      ) : (
        <p className="muted">没有进行中的视频</p>
      )}
    </div>
  );
}

export function KnowledgeItemPanel({ id }: { id: string }) {
  const data = useData();
  const ui = useUi();
  const { item: m, error } = useKnowledgeItem(id);
  // 专家模式的对话里列出处理的每一步（导入中的两种模式都列）
  const detailed = useViewMode() === 'expert';
  const [tab, setTab] = useState(0);
  const [assign, setAssign] = useState(false);
  useEffect(() => {
    setTab(0);
    setAssign(false);
  }, [id]);
  if (!m) return <p className="muted">{error || (data.materials ? '知识库里没有这条' : '正在取…')}</p>;

  const video = isVideoItem(m);
  const tall = coverShape(m) === 'tall';
  // 导入中、导不进来的还没有内容可用，先不给动作
  const ready = !isImporting(m) && !needsUpload(m) && m.status !== 'error';
  const texts = detailTexts(m);
  const t = texts[Math.min(tab, texts.length - 1)];
  const stats = statItems(m.stats);
  const used = usedByLabels(m, data.contentMap, data.styles);
  const scope = m.scope && /^CNT-/.test(m.scope) ? m.scope : null;
  // 上传的原文件；链接导入的视频平时已删，重新导入还没删时详情接口给 video
  const original = m.origin === 'upload' && m.path ? m.path : m.customerUpload?.file || m.videoPath || null;
  const originalKind = original ? mediaKind(original) : null;
  const step = currentStep(m);

  return (
    <div className="kbd">
      <header className={'kbd-head' + (tall && originalKind !== 'video' ? ' side' : '')}>
        {originalKind === 'video' ? (
          <div className="monitor small kbd-player">
            <video src={fileUrl(original!)} poster={m.thumbnail ? fileUrl(m.thumbnail) : undefined} controls preload="metadata" playsInline />
          </div>
        ) : m.cover || m.thumbnail || originalKind === 'image' ? (
          <a className={'kbd-cover' + (tall ? ' tall' : '')} href={fileUrl(m.cover || m.thumbnail || original!)} target="_blank" rel="noopener">
            <img src={fileUrl(m.cover || m.thumbnail || original!)} alt="封面" />
          </a>
        ) : null}
        <div className="kbd-title">
          <span className="kbd-src">{m.origin === 'article' && siteOf(m) === '公众号' ? '公众号' : sourceOf(m)}</span>
          <h2>{itemTitle(m)}</h2>
          {m.uploader && <p className="kbd-by">{m.uploader}</p>}
          {stats.length > 0 && (
            <p className="kbd-stats">
              {stats.map((s) => (
                <span key={s.label}>
                  {s.label} <b>{s.value}</b>
                </span>
              ))}
            </p>
          )}
        </div>
      </header>

      {m.videoDeleted && <p className="kbd-note">原视频已删除，只保留文字和画面截图。要再看画面（比如拆模板看动效），跟数字员工说“重新导入这条”。</p>}

      {needsUpload(m) && (
        <div className="kbd-need">
          <b>这条导不进来，需要你上传</b>
          <p>{m.message || m.error || '把视频保存到手机或录屏后上传'}</p>
          <ReplaceUpload m={m} scope={scope} className="btn sm primary" />
        </div>
      )}
      {m.status === 'error' && !needsUpload(m) && <p className="kbd-err">{m.error || m.message || '处理出错了'}</p>}

      {(isImporting(m) || (detailed && m.steps.length > 0)) && (
        <section className="kbd-steps" aria-label="处理步骤">
          <h3>
            {isImporting(m) && <span className="tally" />}
            {isImporting(m) ? (step ? `正在${step.name.replace(/^正在/, '')}` : '排队中') : '处理步骤'}
          </h3>
          <ol>
            {m.steps.map((s, i) => (
              <li key={i} className={s.status}>
                <span className="s">{STEP_MARK[s.status] || '·'}</span>
                <span>{s.name}</span>
                {s.detail && <span className="d">{s.detail}</span>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {ready && (
        <div className="kbd-actions">
          <AddRef r={refOf.knowledge(m)} />
          <button type="button" className="btn sm primary" onClick={() => ui.act(actions.findTopics(m))}>
            找选题
          </button>
          {video && (
            <button type="button" className="btn sm" onClick={() => ui.act(actions.makeTemplate(m))}>
              拆成模板
            </button>
          )}
          <button type="button" className="btn sm" onClick={() => ui.act(actions.useAsReference(m))}>
            写稿参考
          </button>
          <button type="button" className="btn sm" aria-expanded={assign} onClick={() => setAssign((v) => !v)}>
            归到某条视频
          </button>
        </div>
      )}
      {ready && assign && <AssignPicker m={m} onDone={() => setAssign(false)} />}

      <dl className="kbd-facts">
        {detailFacts(m).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        <div>
          <dt>归属</dt>
          <dd>
            {scope ? (
              <Link to={{ kind: 'video', contentId: scope, fresh: false }} panel={{ id: 'video' }}>
                {scope} {data.contentMap.get(scope)?.title || ''}
              </Link>
            ) : (
              <span className="muted">还没归到视频</span>
            )}
          </dd>
        </div>
        <div>
          <dt>用在了</dt>
          <dd className="kbd-used">
            {used.length ? (
              used.map((u) =>
                u.kind === 'video' ? (
                  <Link key={u.id} to={{ kind: 'video', contentId: u.id, fresh: false }} panel={{ id: 'video' }}>
                    {u.id} {u.label !== u.id ? u.label : ''}
                  </Link>
                ) : u.kind === 'style' ? (
                  <button key={u.id} type="button" className="more" onClick={() => ui.openPanel({ id: 'styles' })}>
                    模板「{u.label}」
                  </button>
                ) : (
                  <span key={u.id}>{u.id}</span>
                ),
              )
            ) : (
              <span className="muted">还没用过</span>
            )}
          </dd>
        </div>
        {m.sourceUrl && (
          <div>
            <dt>原链接</dt>
            <dd>
              <a className="kbd-url" href={m.sourceUrl} target="_blank" rel="noopener noreferrer" title={m.sourceUrl}>
                {m.sourceUrl.replace(/^https?:\/\/(www\.)?/, '')}
                <Icon name="external" size={13} />
              </a>
            </dd>
          </div>
        )}
        {original && (
          <div>
            <dt>{m.customerUpload ? '你补传的' : '原文件'}</dt>
            <dd>
              <a href={fileUrl(original)} target="_blank" rel="noopener" title={original}>
                {m.customerUpload?.name || basename(original)}
              </a>
              {m.customerUpload?.size || m.size ? <span className="muted">（{size(m.customerUpload?.size || m.size)}）</span> : null}
            </dd>
          </div>
        )}
      </dl>

      {!!m.sheets?.length && (
        <section className="kbd-sec">
          <h3>画面截图</h3>
          <div className="kbd-sheets">
            {m.sheets.map((s) => (
              <a key={s} href={fileUrl(s)} target="_blank" rel="noopener" title="看大图">
                <img src={fileUrl(s)} alt="联系表" loading="lazy" />
              </a>
            ))}
          </div>
        </section>
      )}

      {(texts.length > 0 || ready || isImporting(m)) && (
        <section className="kbd-sec">
          <div className="kbd-text-head">
            <h3>全文</h3>
            {texts.length > 1 && (
              <nav className="kbd-tabs" role="tablist" aria-label="字幕、转写、正文">
                {texts.map((x, i) => (
                  <button key={x.key} type="button" role="tab" aria-selected={x === t} onClick={() => setTab(i)}>
                    {x.label}
                  </button>
                ))}
              </nav>
            )}
            {texts.length === 1 && <span className="muted">{t.label}</span>}
          </div>
          {t ? (
            <TextBody key={t.key} t={t} title={m.title} quotePath={t.path} quoteLabel={`${itemTitle(m)} · ${t.label}`} />
          ) : (
            <p className="muted">{isImporting(m) ? '导入完会有字幕、转写或正文' : '这条没有文字'}</p>
          )}
        </section>
      )}

      <p className="kbd-id">编号 {m.id}</p>
    </div>
  );
}

/** “这条视频”面板选题页下面：归到这条视频或用在这条视频上的资料。 */
export function KbRefs({ contentId }: { contentId: string }) {
  const data = useData();
  const ui = useUi();
  const refs = sortKnowledge((data.materials || []).filter((m) => isReference(m, contentId)));
  return (
    <div className="doc-block kb-refs">
      <h4>
        参考资料
        <button type="button" className="btn sm ghost" onClick={() => ui.openPanel({ id: 'knowledge' })}>
          知识库
        </button>
      </h4>
      {refs.length ? (
        <ul className="kb-list">
          {refs.map((m) => (
            <KbRow key={m.id} m={m} />
          ))}
        </ul>
      ) : (
        <p className="muted">还没有。在知识库里打开一条资料，点“归到某条视频”</p>
      )}
    </div>
  );
}
