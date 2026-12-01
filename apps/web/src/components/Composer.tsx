// 输入台：多行输入（Enter 发送、Shift+Enter 换行），/ 快捷指令；
// 引用（面板上“加入对话”、@ 选中的）是输入框上方的标签，随消息的 refs 发出。@ 选中的还在句子里留一个「名字」，
// 退格紧挨着名字时整个删掉（连同引用）；名字是普通文字，输入法、撤销、粘贴都照常。
// 粘贴平台视频或网页链接时问要不要加入知识库（直接导入，不经过对话）或拆成模板（加动作标签）。
// 新对话的空白页里是大号版本（variant="hero"）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  applyTrigger,
  commandItems,
  findTrigger,
  insertMention,
  mentionItems,
  mentionToken,
  removeTokens,
  tokenAt,
  tokenSegments,
  type Command,
  type MentionItem,
  type MentionSources,
  type Trigger,
} from '../lib/compose.ts';
import { actions, intentPlaceholder, type Action, type Intent } from '../lib/intents.ts';
import { refChip, refKey, type Ref } from '../lib/refs.ts';
import { detectLink, draftAfterImport, importResultText, linkHint, type PastedLink } from '../lib/knowledge.ts';
import type { UploadItem } from '../hooks/useUploads.ts';
import { Icon } from './Icon.tsx';

interface Props {
  value: string;
  onChange(v: string): void;
  running: boolean;
  /** 点了停止、这一轮还没结束 */
  stopping?: boolean;
  /** 这一轮是别处（终端里）起的、网页停不了：不给停止按钮，写这句话 */
  otherRun?: string | null;
  sending: boolean;
  uploads: UploadItem[];
  onPick(files: File[]): void;
  onRemoveUpload(key: string): void;
  onSend(): void;
  onStop(): void;
  notice: { text: string; kind: 'error' | 'info' } | null;
  onDismissNotice(): void;
  placeholder?: string;
  /** 页面按钮加了标签：每次加一，输入框闪一下并拿到焦点 */
  flash?: number;
  /** 视频工作台里选中了画面：每次加一，输入框只闪一下，不拿焦点 */
  nudge?: number;
  /** 打开文件选择：每次加一 */
  pick?: number;
  variant?: 'dock' | 'hero';
  /** @ 能引用的东西 */
  sources: MentionSources;
  /** 输入框里的引用标签 */
  refs: Ref[];
  onAddRef(ref: Ref): void;
  /** 动作标签（最多一个），显示在第一行开头，光标在它后面 */
  intent?: { type: string; label: string } | null;
  onClearIntent?(): void;
  onRemoveRef(key: string): void;
  onOpenRef?(ref: Ref): void;
  /** 当前对话绑了视频（决定 / 指令里有没有“继续下一步”“提词器”） */
  inVideo: boolean;
  onCommand(action: NonNullable<Command['action']>): void;
  /** 动作按钮、/ 指令、“拆成模板？”：加动作标签 */
  onAction?(a: Action): void;
  /** 粘贴的链接加入知识库（POST /api/knowledge） */
  onAddKnowledge(url: string): Promise<{ id: string; status: string; existing: boolean }>;
  onOpenKnowledge(id: string): void;
}

type Hint = { step: 'ask' | 'adding'; link: PastedLink; pasted: string } | { step: 'error'; link: PastedLink; pasted: string; text: string } | { step: 'done'; text: string; id: string };

function Chip({ u, onRemove }: { u: UploadItem; onRemove(): void }) {
  const pct = u.size ? Math.min(100, Math.round((u.loaded / u.size) * 100)) : 0;
  return (
    <span className={'chip upload ' + u.status} title={u.error || u.name}>
      {u.status === 'uploading' && <span className="fill" style={{ transform: `scaleX(${pct / 100})` }} aria-hidden="true" />}
      <span className="mark" aria-hidden="true">
        {u.status === 'done' ? <Icon name="check" size={13} /> : u.status === 'error' ? '!' : <Icon name="clip" size={13} />}
      </span>
      <span className="name">{u.existing ? `资料：${u.name}` : u.name}</span>
      {u.status === 'uploading' && <span className="pct">{pct}%</span>}
      {u.status === 'error' && <span className="pct">{u.error}</span>}
      <button type="button" className="x" aria-label={u.status === 'uploading' ? '取消上传' : '移除'} onClick={onRemove}>
        <Icon name="close" size={12} />
      </button>
    </span>
  );
}

/** 引用标签：类别 + 名字；点名字在右侧面板打开，叉号去掉。 */
function RefChip({ r, onRemove, onOpen }: { r: Ref; onRemove(): void; onOpen?(r: Ref): void }) {
  const c = refChip(r);
  return (
    <span className={'chip ref ' + r.type} title={c.title}>
      <span className="kind">{c.kind}</span>
      {onOpen ? (
        <button type="button" className="name" onClick={() => onOpen(r)}>
          {c.text}
        </button>
      ) : (
        <span className="name">{c.text}</span>
      )}
      <button type="button" className="x" aria-label={`去掉引用：${c.text}`} onClick={onRemove}>
        <Icon name="close" size={12} />
      </button>
    </span>
  );
}

type Pop = { trigger: Trigger; items: (MentionItem | Command)[] } | null;

export function Composer(p: Props) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [glow, setGlow] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [hint, setHint] = useState<Hint | null>(null);
  const hero = p.variant === 'hero';

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [p.value]);

  // 只响应挂上之后新加的标签、新的“打开文件选择”，换对话重新挂上时不重复触发
  const seen = useRef({ flash: p.flash, pick: p.pick, nudge: p.nudge });
  useEffect(() => {
    if (!p.flash || p.flash === seen.current.flash) return;
    seen.current.flash = p.flash;
    const el = ta.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      setCaret(el.value.length);
    }
    setGlow(true);
    const t = setTimeout(() => setGlow(false), 1400);
    return () => clearTimeout(t);
  }, [p.flash]);

  useEffect(() => {
    if (!p.nudge || p.nudge === seen.current.nudge) return;
    seen.current.nudge = p.nudge;
    setGlow(true);
    const t = setTimeout(() => setGlow(false), 1400);
    return () => clearTimeout(t);
  }, [p.nudge]);

  useEffect(() => {
    if (!p.pick || p.pick === seen.current.pick) return;
    seen.current.pick = p.pick;
    file.current?.click();
  }, [p.pick]);

  const pop: Pop = useMemo(() => {
    const t = findTrigger(p.value, caret);
    if (!t || closedAt === `${t.start}:${t.kind}`) return null;
    const items = t.kind === '@' ? mentionItems(t.query, p.sources) : commandItems(t.query, p.inVideo);
    return items.length ? { trigger: t, items } : null;
  }, [p.value, caret, closedAt, p.sources, p.inVideo]);
  const segments = useMemo(() => tokenSegments(p.value, p.refs), [p.value, p.refs]);
  // 动作标签放在第一行开头：量它的宽度，textarea 第一行缩进这么多，光标就在标签后面
  const intentEl = useRef<HTMLSpanElement>(null);
  const [indent, setIndent] = useState(0);
  useLayoutEffect(() => {
    const w = p.intent && intentEl.current ? Math.ceil(intentEl.current.getBoundingClientRect().width) + 8 : 0;
    setIndent(w);
  }, [p.intent]);
  const marked = segments.some((x) => x.mark);

  useEffect(() => setActive(0), [pop?.trigger.kind, pop?.trigger.query]);

  const setText = (text: string, at: number) => {
    p.onChange(text);
    requestAnimationFrame(() => {
      const el = ta.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(at, at);
      setCaret(at);
    });
  };

  const choose = (item: MentionItem | Command) => {
    if (!pop) return;
    if ('ref' in item) {
      // 不往输入框里插路径：@关键词 换成「名字」，引用进标签行
      const r = insertMention(p.value, pop.trigger, caret, item.ref);
      p.onAddRef(item.ref);
      setText(r.text, r.caret);
    } else if (item.act) {
      // 动作：/关键词 去掉，加动作标签
      const r = applyTrigger(p.value, pop.trigger, caret, '');
      setText(r.text, r.caret);
      p.onAction?.(item.act());
    } else if (item.action) {
      const r = applyTrigger(p.value, pop.trigger, caret, '');
      setText(r.text, r.caret);
      p.onCommand(item.action);
    }
  };

  const insertAt = (s: string) => {
    const el = ta.current;
    const at = el ? el.selectionStart : p.value.length;
    const before = p.value.slice(0, at);
    const pad = s === '/' && before && !before.endsWith('\n') ? '\n' : s === '@' && before && !/\s$/.test(before) ? ' ' : '';
    setClosedAt(null);
    setText(before + pad + s + p.value.slice(at), at + pad.length + s.length);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (pop) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = pop.items.length;
        setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        choose(pop.items[Math.min(active, pop.items.length - 1)]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setClosedAt(`${pop.trigger.start}:${pop.trigger.kind}`);
        return;
      }
    }
    // 退格／Delete 紧挨着「名字」：整个删掉，引用也去掉（输入法组合中不管）；光标在最前面退格：删掉动作标签
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) {
        if (e.key === 'Backspace' && el.selectionStart === 0 && p.intent && p.onClearIntent) {
          e.preventDefault();
          p.onClearIntent();
          return;
        }
        const tok = tokenAt(p.value, el.selectionStart, p.refs, e.key === 'Backspace' ? 'before' : 'after');
        if (tok) {
          e.preventDefault();
          const next = p.value.slice(0, tok.start) + p.value.slice(tok.end);
          setText(next, tok.start);
          if (!next.includes(mentionToken(tok.ref))) p.onRemoveRef(refKey(tok.ref));
          return;
        }
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      p.onSend();
    }
  };

  const dropRef = (r: Ref) => {
    const next = removeTokens(p.value, r);
    if (next !== p.value) p.onChange(next);
    p.onRemoveRef(refKey(r));
  };

  return (
    <div className={'composer' + (hero ? ' hero' : '') + (glow ? ' glow' : '')}>
      {p.notice && (
        <div className={'notice ' + p.notice.kind} role="alert">
          <span>{p.notice.text}</span>
          <button type="button" aria-label="关闭" onClick={p.onDismissNotice}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {hint && <LinkHint hint={hint} setHint={setHint} {...p} pickFile={() => file.current?.click()} />}
      <div className="desk">
        {(p.uploads.length > 0 || p.refs.length > 0) && (
          <div className="chips">
            {p.refs.map((r) => (
              <RefChip key={refKey(r)} r={r} onRemove={() => dropRef(r)} onOpen={p.onOpenRef} />
            ))}
            {p.uploads.map((u) => (
              <Chip key={u.key} u={u} onRemove={() => p.onRemoveUpload(u.key)} />
            ))}
          </div>
        )}
        {pop && (
          <ul className="pop" role="listbox" aria-label={pop.trigger.kind === '@' ? '引用视频、资料、文件、决策' : '快捷指令'}>
            <li className="pop-head">{pop.trigger.kind === '@' ? '引用视频、资料、文件、决策' : '快捷指令'}</li>
            {pop.items.map((it, i) => (
              <li key={it.key}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  className={i === active ? 'on' : ''}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(it);
                  }}
                >
                  <span className="pop-kind">{'ref' in it ? it.kind : `/${it.names[0]}`}</span>
                  <span className="pop-label">{it.label}</span>
                  <span className="pop-hint">{it.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="ta-wrap" style={indent ? ({ '--indent': `${indent}px` } as React.CSSProperties) : undefined}>
          {p.intent && (
            <span className="intent-chip" ref={intentEl} title="动作标签：发出时告诉数字员工要做什么">
              {p.intent.label}
              {p.onClearIntent && (
                <button type="button" className="x" aria-label={`去掉动作：${p.intent.label}`} onClick={p.onClearIntent}>
                  <Icon name="close" size={11} />
                </button>
              )}
            </span>
          )}
          {(marked || indent > 0) && (
            <div className="ta-mirror" ref={mirror} aria-hidden="true">
              {segments.map((x, i) => (x.mark ? <mark key={i}>{x.text}</mark> : <span key={i}>{x.text}</span>))}
              {'\u200b'}
            </div>
          )}
          <textarea
            ref={ta}
            onScroll={(e) => {
              if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
            }}
            value={p.value}
            rows={hero ? 3 : 1}
            placeholder={intentPlaceholder(p.intent as Intent | null) || p.placeholder || '说说要做什么'}
            aria-label="对数字员工说"
            onChange={(e) => {
              p.onChange(e.target.value);
              setCaret(e.target.selectionStart);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKey}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text');
              const found = detectLink(pasted, typeof location === 'undefined' ? undefined : location.hostname);
              if (found) setHint({ step: 'ask', link: found, pasted });
            }}
          />
        </div>
        <div className="tools">
          {/* 主线是“资料 → 视频”：给资料、引用已有的东西两个入口带字；快捷指令行首打 / 就有，不单放按钮 */}
          <button type="button" className="tool labeled" title="上传资料（也可以把文件拖到页面任意位置）" onClick={() => file.current?.click()}>
            <Icon name="clip" />
            <span>资料</span>
          </button>
          <button type="button" className="tool labeled" title="引用视频、资料、文件、决策、风格" onClick={() => insertAt('@')}>
            <Icon name="at" />
            <span>引用</span>
          </button>
          {/* 打了字才提示按键；空的时候这一格只负责把按钮推到右边 */}
          <span className="keys">{p.value.trim() ? (p.running ? 'Enter 排队，这一轮做完就发' : 'Enter 发送　Shift+Enter 换行') : ''}</span>
          {p.running && p.otherRun && <span className="run-note">{p.otherRun}</span>}
          {p.running && !p.otherRun && (
            <button type="button" className="btn ghost stop" disabled={p.stopping} onClick={p.onStop}>
              <Icon name="stop" size={14} />
              {p.stopping ? '正在停…' : '停止'}
            </button>
          )}
          <button
            type="button"
            className="btn primary send"
            disabled={p.sending || (!p.value.trim() && !p.refs.length && !p.intent && !p.uploads.some((u) => u.status === 'done'))}
            onClick={p.onSend}
            aria-label={p.running ? '排队，这一轮做完就发' : '发送'}
            title={p.running ? '这一轮做完就发给数字员工' : undefined}
          >
            {hero ? '开始' : p.running ? '排队' : '发送'}
            <Icon name="send" size={16} />
          </button>
        </div>
      </div>
      <input
        ref={file}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) p.onPick(files);
        }}
      />
    </div>
  );
}

function LinkHint({ hint, setHint, value, onChange, onAddKnowledge, onOpenKnowledge, onAction, pickFile }: Props & { hint: Hint; setHint(h: Hint | null): void; pickFile(): void }) {
  if (hint.step === 'done')
    return (
      <div className="link-hint done" role="status">
        <Icon name="check" size={15} />
        <span>{hint.text}</span>
        <button type="button" className="btn sm ghost" onClick={() => onOpenKnowledge(hint.id)}>
          查看
        </button>
        <button type="button" className="x" aria-label="关闭" onClick={() => setHint(null)}>
          <Icon name="close" size={14} />
        </button>
      </div>
    );
  const { link, pasted } = hint;
  const h = linkHint(link);
  const add = async () => {
    setHint({ step: 'adding', link, pasted });
    try {
      const r = await onAddKnowledge(link.url);
      const rest = draftAfterImport(value, pasted);
      if (rest !== value) onChange(rest);
      setHint({ step: 'done', text: importResultText(r), id: r.id });
    } catch (err) {
      setHint({ step: 'error', link, pasted, text: (err as Error).message });
    }
  };
  return (
    <div className={'link-hint' + (hint.step === 'error' ? ' error' : '')} role="status">
      <span>{hint.step === 'error' ? `没加进去：${hint.text}` : hint.step === 'adding' ? '正在加入知识库…' : h.text}</span>
      {h.actions.includes('add') && (
        <button type="button" className="btn sm primary" disabled={hint.step === 'adding'} onClick={() => void add()} title="直接导入知识库，不经过对话">
          {hint.step === 'error' ? '重试' : '加入知识库'}
        </button>
      )}
      {h.actions.includes('teardown') && link.kind === 'video' && (
        <button
          type="button"
          className="btn sm"
          disabled={hint.step === 'adding'}
          onClick={() => {
            // 不写提示词：加“拆成模板”动作标签，贴的链接留在输入框里就是它的输入
            setHint(null);
            onAction?.(actions.makeTemplate());
          }}
        >
          拆成模板？
        </button>
      )}
      {h.actions.includes('upload') && (
        <button
          type="button"
          className="btn sm primary"
          onClick={() => {
            setHint(null);
            pickFile();
          }}
        >
          上传文件
        </button>
      )}
      <button type="button" className="btn sm ghost" onClick={() => setHint(null)}>
        不用
      </button>
    </div>
  );
}
