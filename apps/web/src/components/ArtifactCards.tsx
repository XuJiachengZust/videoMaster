// 对话里的交付物：口播稿（稿纸，点一句加“把这句改成”动作和这句的引用）、录制指引（一键进提词器）、成片（监视器，下方确认，或“这里要改”带上秒数）。
// 都能在右侧面板放大打开；紧跟着的确认卡并进来，卡上直接确认。
import { useMemo, useRef, useState } from 'react';
import type { DecisionAnswer } from '../api/types.ts';
import { parsePrompter, parseScript, timecode, type Artifact, type CardItem } from '../lib/artifacts.ts';
import { actions } from '../lib/intents.ts';
import { chosenOption, decisionReply } from '../lib/decision.ts';
import { basename, fileUrl } from '../lib/paths.ts';
import { useData } from '../state/data.tsx';
import { useUi } from '../state/ui.tsx';
import { useFileText } from './FileDoc.tsx';
import { Icon } from './Icon.tsx';

type Bound = CardItem['bound'];
type Answer = (text: string, decision?: DecisionAnswer) => Promise<boolean>;

/** 并进交付卡的确认：还没回复时是一个主按钮，回复过显示结果。 */
function useBound(bound: Bound, onAnswer: Answer) {
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const opt = bound?.event.options[0];
  const reply = bound ? (bound.answer ?? local) : null;
  const chosen = bound && reply ? chosenOption(bound.event, reply) : null;
  const confirm = async () => {
    if (!bound || !opt || busy || reply) return;
    const text = decisionReply(opt, '')!;
    setBusy(true);
    setLocal(text);
    const ok = await onAnswer(text, bound.event.decisionId ? { id: bound.event.decisionId, optionId: opt.id } : undefined);
    if (!ok) setLocal(null);
    setBusy(false);
  };
  return { opt, reply, chosen, busy, confirm, open: !!bound && !reply };
}

function ConfirmState({ reply, chosen }: { reply: string | null; chosen: string | null }) {
  if (!reply) return null;
  return chosen ? (
    <span className="art-state done">
      <Icon name="check" size={15} />
      已确认
    </span>
  ) : (
    <span className="art-state">已提修改</span>
  );
}

function CardHead({ kind, title, sub, children }: { kind: string; title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <header className="art-head">
      <span className="art-kind">{kind}</span>
      <span className="art-title" title={title}>
        {title}
      </span>
      {sub && <span className="art-sub">{sub}</span>}
      <span className="art-tools">{children}</span>
    </header>
  );
}

export function ScriptCard({ a, bound, onAnswer }: { a: Extract<Artifact, { kind: 'script' }>; bound?: Bound; onAnswer: Answer }) {
  const ui = useUi();
  const data = useData();
  const { text, error } = useFileText(a.path, data.version);
  const segs = useMemo(() => (text ? parseScript(text) : []), [text]);
  const chars = segs.reduce((n, s) => n + s.sentences.join('').replace(/[\s，。、；：！？“”]/g, '').length, 0);
  const title = (a.contentId && data.contentMap.get(a.contentId)?.title) || '口播稿';
  const b = useBound(bound, onAnswer);
  return (
    <article className="art script-card" data-pending={b.open || undefined}>
      <CardHead kind="口播稿" title={title} sub={chars ? `${chars} 字 约 ${Math.round(chars / 4.7)} 秒` : undefined}>
        {a.contentId && (
          <button type="button" className="tool" title="打开提词器" onClick={() => ui.openPrompter(a.contentId!)}>
            <Icon name="prompter" size={17} />
          </button>
        )}
        <button type="button" className="tool" title="在右侧打开" onClick={() => ui.openPanel({ id: 'doc', path: a.path })}>
          <Icon name="expand" size={16} />
        </button>
      </CardHead>
      <div className="manuscript">
        {error && <p className="muted">{error}</p>}
        {!text && !error && <p className="muted">正在取稿子…</p>}
        {segs.map((s, i) => (
          <p key={i} className="ms-seg">
            {s.label && <span className="ms-label">{s.label}</span>}
            {s.sentences.map((t, j) => (
              <button key={j} type="button" className="ms-line" title="点一下，让数字员工改这句" onClick={() => ui.act(actions.reviseSentence(a.path, t))}>
                {t}
              </button>
            ))}
          </p>
        ))}
        {text && !segs.length && <p className="muted">稿子里没找到口播段落，点右上角看全文。</p>}
      </div>
      <footer className="art-foot">
        {b.open && <span className="dec-state live">等你拍板</span>}
        <span className="hint">{b.open ? '没问题就确认，要改哪句点哪句' : '点任意一句可以改它'}</span>
        {b.open && b.opt && (
          <button type="button" className="btn primary" disabled={b.busy} title={decisionReply(b.opt, '') || undefined} onClick={() => void b.confirm()}>
            {b.opt.label}
          </button>
        )}
        <ConfirmState reply={b.reply} chosen={b.chosen} />
      </footer>
    </article>
  );
}

export function GuideCard({ a }: { a: Extract<Artifact, { kind: 'guide' }> }) {
  const ui = useUi();
  const data = useData();
  const { text } = useFileText(a.path, data.version);
  const segs = useMemo(() => parsePrompter(text ?? null, null), [text]);
  const title = (a.contentId && data.contentMap.get(a.contentId)?.title) || '录制指引';
  return (
    <article className="art guide-card">
      <CardHead kind="录制指引" title={title} sub={segs.length ? `分 ${segs.length} 段` : undefined}>
        <button type="button" className="tool" title="在右侧打开" onClick={() => ui.openPanel({ id: 'doc', path: a.path })}>
          <Icon name="expand" size={16} />
        </button>
      </CardHead>
      {segs.length > 0 && (
        <ol className="guide-segs">
          {segs.map((s, i) => (
            <li key={i}>
              <span className="g-label">{s.label}</span>
              <span className="g-text">{s.beats.map((b) => b.map((p) => p.text).join('')).join('')}</span>
              {s.note && <span className="g-note">{s.note}</span>}
            </li>
          ))}
        </ol>
      )}
      <footer className="art-foot">
        <span className="hint">手机架好，对着提词器一条录到底</span>
        {a.contentId && (
          <button type="button" className="btn primary" onClick={() => ui.openPrompter(a.contentId!)}>
            <Icon name="prompter" size={17} />
            进入提词器
          </button>
        )}
      </footer>
    </article>
  );
}

export function FinalCard({ a, bound, onAnswer }: { a: Extract<Artifact, { kind: 'final' }>; bound?: Bound; onAnswer: Answer }) {
  const ui = useUi();
  const data = useData();
  const video = useRef<HTMLVideoElement>(null);
  const [dur, setDur] = useState<number | null>(null);
  const [at, setAt] = useState(0);
  const b = useBound(bound, onAnswer);
  const title = (a.contentId && data.contentMap.get(a.contentId)?.title) || '成片';
  const fix = () => {
    const t = video.current?.currentTime ?? 0;
    video.current?.pause();
    ui.act(actions.reviseAt(a.path, a.version, t * 1000));
  };
  return (
    <article className="art final-card" data-pending={b.open || undefined}>
      <div className="monitor">
        <video
          ref={video}
          src={fileUrl(a.path)}
          poster={a.cover ? fileUrl(a.cover) : undefined}
          controls
          preload="metadata"
          playsInline
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration || null)}
          onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        />
        <div className="slate">
          <span className="tally" />
          <span>成片 v{a.version.padStart(3, '0')}</span>
          <span className="tc">
            {timecode(at)}
            {dur ? ` / ${timecode(dur)}` : ''}
          </span>
        </div>
      </div>
      <div className="final-body">
        <div className="final-title">
          <b>{title}</b>
          {b.open && <span className="dec-state live">等你拍板</span>}
          <span className="final-links">
            <a href={fileUrl(a.path)} download={basename(a.path)}>
              <Icon name="download" size={15} />
              成片
            </a>
            {a.cover && (
              <a href={fileUrl(a.cover)} download={basename(a.cover)}>
                <Icon name="download" size={15} />
                封面
              </a>
            )}
            {a.contentId && (
              <button type="button" className="tool" title="在右侧打开这条视频" onClick={() => ui.openPanel({ id: 'video', tab: '成片' })}>
                <Icon name="expand" size={16} />
              </button>
            )}
          </span>
        </div>
        <div className="final-actions">
          {b.open && b.opt && (
            <button type="button" className="btn primary" disabled={b.busy} title={decisionReply(b.opt, '') || undefined} onClick={() => void b.confirm()}>
              <Icon name="check" size={16} />
              {b.opt.label}
            </button>
          )}
          <ConfirmState reply={b.reply} chosen={b.chosen} />
          <button type="button" className="btn ghost" onClick={fix} title="暂停在要改的地方再点，会带上秒数">
            <Icon name="edit" size={16} />
            这里要改
            {at > 0 && <span className="tc">{timecode(at)}</span>}
          </button>
        </div>
      </div>
    </article>
  );
}
