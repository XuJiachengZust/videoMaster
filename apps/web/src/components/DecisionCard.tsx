// 要客户拍板的卡：选项块（选题这类，点一下就选）、确认条（只有一个 confirm）、风格横排预览（点哪张选哪张）。
// 点了就把文字作为用户原话发出；卡有 decisionId 时请求体另带 decision: {id, optionId}，自由输入时没有 optionId。
import { useState } from 'react';
import type { DecisionAnswer, DecisionEvent, DecisionRecord, StyleRecord } from '../api/types.ts';
import { decisionVariant } from '../lib/artifacts.ts';
import { chosenOption, decisionReply } from '../lib/decision.ts';
import { fileUrl } from '../lib/paths.ts';
import { Icon } from './Icon.tsx';

interface Props {
  event: DecisionEvent;
  /** 事件流里这张卡之后的第一条用户消息；null 表示还没回复。 */
  answer: string | null;
  /** 客户库里的这条决策（有 decisionId 且列表里查得到时）。 */
  record?: DecisionRecord;
  animate: boolean;
  /** 风格卡要用的预览图 */
  styles?: StyleRecord[];
  /** 把文字作为用户消息发出，有决策编号时带上 decision；发成功返回 true。 */
  onAnswer(text: string, decision?: DecisionAnswer): Promise<boolean>;
  onOpenPage?(record: DecisionRecord): void;
}

export function DecisionCard({ event, answer, record, animate, styles = [], onAnswer, onOpenPage }: Props) {
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const reply = answer ?? local;
  const answered = reply !== null;
  // 在终端里或靠文字回复记过的决策，事件流里不一定能对上，以库里的状态为准
  const decided = !answered && record?.status === '已决定';
  const voided = !answered && record?.status === '作废';
  const closed = answered || decided || voided;
  const chosen = chosenOption(event, reply);
  const variant = decisionVariant(event, styles);

  const ref = (optionId?: string): DecisionAnswer | undefined =>
    event.decisionId ? { id: event.decisionId, ...(optionId ? { optionId } : {}) } : undefined;

  const send = async (text: string | null, decision?: DecisionAnswer) => {
    if (!text || busy || closed) return;
    setBusy(true);
    setLocal(text);
    const ok = await onAnswer(text, decision);
    if (!ok) setLocal(null);
    setBusy(false);
  };

  const options = event.options || [];
  const label = answered ? (chosen ? '已选' : '已回复') : decided ? '已决定' : voided ? '已作废' : '等你拍板';
  const cls = ['decision', `v-${variant}`, closed ? 'answered' : 'open', animate ? 'enter' : ''].filter(Boolean).join(' ');
  const textBox = (placeholder: string) => (
    <div className="extra">
      <textarea
        value={extra}
        rows={1}
        placeholder={placeholder}
        onChange={(e) => setExtra(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            void send(decisionReply(null, extra), ref());
          }
        }}
      />
      <button type="button" className="btn primary sm" disabled={!extra.trim() || busy} title={extra.trim() || undefined} onClick={() => void send(decisionReply(null, extra), ref())}>
        发送
      </button>
    </div>
  );

  return (
    <section className={cls} aria-label={event.title || '待拍板'} data-pending={!closed || undefined}>
      <header className="dec-head">
        <span className={'dec-state' + (closed ? '' : ' live')}>{label}</span>
        <h3 title={event.decisionId || undefined}>{event.title || '待拍板'}</h3>
        {record?.page && onOpenPage && (
          <button type="button" className="pagelink" onClick={() => onOpenPage(record)}>
            决策页
          </button>
        )}
      </header>
      {event.question && event.question !== event.title && <p className="q">{event.question}</p>}

      {variant === 'confirm' && options[0] && (
        <div className="confirm-row">
          <button type="button" className={'opt btn primary' + (chosen === options[0].id ? ' picked' : '')} aria-pressed={chosen === options[0].id} disabled={closed || busy} title={decisionReply(options[0], extra) || undefined} onClick={() => void send(decisionReply(options[0], extra), ref(options[0].id))}>
            {chosen === options[0].id ? <Icon name="check" size={16} /> : null}
            {options[0].label}
          </button>
          {!closed && event.allowText && (
            <button type="button" className="btn ghost" aria-expanded={revising} onClick={() => setRevising(!revising)}>
              这里要改
            </button>
          )}
        </div>
      )}
      {variant === 'confirm' && revising && !closed && event.allowText && textBox('说说哪里要改')}

      {variant === 'choice' && options.length > 0 && (
        <div className="opts">
          {options.map((o) => {
            const text = decisionReply(o, extra);
            return (
              <button key={o.id} type="button" className="opt" aria-pressed={chosen === o.id} disabled={closed || busy} title={text || undefined} onClick={() => void send(text, ref(o.id))}>
                <span className="opt-label">{o.label}</span>
                {o.detail && <small>{o.detail}</small>}
                {chosen === o.id && (
                  <span className="opt-mark">
                    <Icon name="check" size={16} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {variant === 'style' && (
        <div className="style-strip" role="list">
          {options.map((o) => {
            const s = styles.find((x) => x.id === o.id);
            const text = decisionReply(o, extra);
            return (
              <button key={o.id} type="button" role="listitem" className="opt style-opt" aria-pressed={chosen === o.id} disabled={closed || busy} title={text || undefined} onClick={() => void send(text, ref(o.id))}>
                <span className="frame">{s?.preview ? <img src={fileUrl(s.preview)} alt="" loading="lazy" /> : <span className="ph">还没生成预览</span>}</span>
                <span className="opt-label">{o.label}</span>
                {o.detail && <small>{o.detail}</small>}
              </button>
            );
          })}
        </div>
      )}

      {variant !== 'confirm' && event.allowText && !closed && textBox(options.length ? '都不合适？直接说想要什么' : '直接回复')}
      {answered && !chosen && reply && <p className="dec-reply">你回复了：{reply}</p>}
    </section>
  );
}
