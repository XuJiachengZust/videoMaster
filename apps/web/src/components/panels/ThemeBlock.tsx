// 视频面板里的“主题”一栏（快速、专家两种模式都有，docs/mvp.md“统一改主题：vc theme”“视频工作台”）：
// 平时收成一行摘要（标题字体、正文字体、两个强调色），点开改：字体从字体库里挑（有预览图就显示），颜色用取色器或直接写 #RRGGBB。
// 改了直接 PATCH /api/themes/<CNT>，不经过对话；没改成的原因安静地写在这一栏里，不弹错。接口还没有时整栏不显示。
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api/client.ts';
import type { FontRecord, ThemeField, ThemeInfo, ThemePatch } from '../../api/types.ts';
import { useDismiss } from '../../hooks/useDismiss.ts';
import { fileUrl } from '../../lib/paths.ts';
import { fontName, fontOptions, fontPreviews, normalizeHex, THEME_LABEL, themeSummary } from '../../lib/theme.ts';
import { useData } from '../../state/data.tsx';
import { Icon } from '../Icon.tsx';

/** 字体库拉一次就够（runner 重启前不会变）。 */
let fontCache: FontRecord[] | null = null;

function useFonts(): FontRecord[] | null {
  const [fonts, setFonts] = useState<FontRecord[] | null>(fontCache);
  useEffect(() => {
    if (fontCache) return;
    let alive = true;
    api.fonts().then(
      (f) => {
        fontCache = f;
        if (alive) setFonts(f);
      },
      () => {
        /* 拉不到就不给换字体，颜色照样能改 */
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  return fonts;
}

function FontPicker({ field, theme, fonts, busy, onPick }: { field: ThemeField; theme: ThemeInfo; fonts: FontRecord[]; busy: boolean; onPick(id: string | null): void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  const cur = theme.fields[field];
  const options = fontOptions(fonts);
  const previews = fontPreviews(options);
  const curFont = fonts.find((f) => f.id === cur.value);
  const pick = (id: string | null) => {
    setOpen(false);
    if (id === null ? cur.overridden : id !== cur.value || !cur.overridden) onPick(id);
  };
  return (
    <div className="font-pick" ref={box}>
      <button type="button" className="font-btn" aria-haspopup="listbox" aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)} aria-label={`${THEME_LABEL[field]}：${fontName(cur.value, fonts) || '随风格'}`}>
        {previews.kind === 'each' && curFont?.preview ? <img src={fileUrl(curFont.preview)} alt="" /> : <span className="fname">{fontName(cur.value, fonts) || '随风格'}</span>}
        {!cur.overridden && <span className="follow">随风格</span>}
        <Icon name="chevron" size={13} />
      </button>
      {open && (
        <div className="font-list" role="listbox" aria-label={THEME_LABEL[field]}>
          {previews.kind === 'sheet' && <img className="font-sheet" src={fileUrl(previews.path)} alt="字体库预览" />}
          <button type="button" role="option" aria-selected={!cur.overridden} className="font-opt follow-opt" onClick={() => pick(null)}>
            <span className="fo-main">
              <b>随风格</b>
              <span className="fo-use">用这条视频的风格自带的字体</span>
            </span>
            {!cur.overridden && <Icon name="check" size={15} />}
          </button>
          {options.map((f) => {
            const on = cur.overridden && cur.value === f.id;
            return (
              <button key={f.id} type="button" role="option" aria-selected={on} disabled={!f.available} className="font-opt" onClick={() => pick(f.id)} title={f.license ? `${f.name}（${f.license}）` : f.name}>
                <span className="fo-main">
                  {previews.kind === 'each' && f.preview ? <img src={fileUrl(f.preview)} alt={f.name} loading="lazy" /> : <b>{f.name}</b>}
                  <span className="fo-use">{f.available ? f.use || f.name : '这台电脑上暂不可用'}</span>
                </span>
                {on && <Icon name="check" size={15} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ColorField({ field, theme, busy, onSet }: { field: ThemeField; theme: ThemeInfo; busy: boolean; onSet(hex: string | null): void }) {
  const cur = theme.fields[field];
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 刚发出去的值：回车之后紧跟着失焦，不重复发
  const sent = useRef<string | null>(null);
  // 请求回来了（改好了、或没改成退回原值）、服务端的值变了：丢掉手上的草稿
  useEffect(() => {
    if (busy) return;
    setDraft(null);
    sent.current = null;
  }, [cur.value, cur.overridden, busy]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = draft ?? cur.value ?? '';
  const hex = normalizeHex(shown);
  const commit = (v: string) => {
    clearTimeout(timer.current);
    const h = normalizeHex(v);
    if (!h || h === sent.current || (h === normalizeHex(cur.value || '') && cur.overridden)) return;
    sent.current = h;
    onSet(h);
  };
  return (
    <div className="color-field">
      <label className={'swatch' + (hex ? '' : ' unknown')} style={hex ? { background: hex } : undefined} title={`${THEME_LABEL[field]}：点一下用取色器`}>
        <input
          type="color"
          value={hex || '#000000'}
          disabled={busy}
          aria-label={THEME_LABEL[field]}
          onChange={(e) => {
            // 取色器拖动时连续触发：停下半秒再改
            const v = e.target.value.toUpperCase();
            setDraft(v);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => commit(v), 500);
          }}
        />
      </label>
      <input
        className="hex"
        value={shown}
        placeholder="随风格"
        spellCheck={false}
        maxLength={7}
        disabled={busy}
        aria-label={`${THEME_LABEL[field]}（#RRGGBB）`}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(e.currentTarget.value);
          if (e.key === 'Escape') setDraft(null);
        }}
        onBlur={(e) => (draft !== null && normalizeHex(e.currentTarget.value) ? commit(e.currentTarget.value) : setDraft(null))}
      />
      {cur.overridden && (
        <button type="button" className="more" disabled={busy} title="去掉这条视频上的改动，用风格自带的颜色" onClick={() => onSet(null)}>
          还原
        </button>
      )}
    </div>
  );
}

export function ThemeBlock({ contentId, expert }: { contentId: string; expert: boolean }) {
  const data = useData();
  const fonts = useFonts();
  const [theme, setTheme] = useState<ThemeInfo | null>(null);
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reasons, setReasons] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);

  // 换视频、每轮结束（数字员工可能用 vc theme 改过）时重拉
  useEffect(() => {
    let alive = true;
    api.theme(contentId).then(
      (t) => {
        if (!alive) return;
        setTheme(t);
        setMissing(false);
      },
      () => alive && setMissing(true),
    );
    return () => {
      alive = false;
    };
  }, [contentId, data.version]);
  useEffect(() => {
    setReasons(null);
    setSaved(false);
  }, [contentId]);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 2400);
    return () => clearTimeout(t);
  }, [saved]);

  if (missing || !theme) return null;

  const apply = async (patch: ThemePatch) => {
    setBusy(true);
    setReasons(null);
    try {
      setTheme(await api.patchTheme(contentId, patch));
      setSaved(true);
      // 风格名字可能变了（快速模式第一次改会建一个“这条视频的主题”）
      data.refresh.styles();
      data.bump();
    } catch (err) {
      console.warn('[video-core] 改主题没成：', err);
      setReasons(err instanceof ApiError && err.reasons.length ? err.reasons : ['没生效，可以再试一次']);
    } finally {
      setBusy(false);
    }
  };
  const setField = (field: ThemeField, value: string | null) => void apply(value === null ? { reset: [field] } : { set: { [field]: value } });
  const swatch = (f: ThemeField) => {
    const hex = normalizeHex(theme.fields[f].value || '');
    return <span className={'sw' + (hex ? '' : ' unknown')} style={hex ? { background: hex } : undefined} />;
  };

  return (
    <section className={'theme-block' + (open ? ' open' : '')} aria-label="主题">
      <button type="button" className="theme-sum" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? '收起' : '改字体和强调色'}>
        <span className="k">主题</span>
        <span className="v">{themeSummary(theme, fonts || [])}</span>
        {swatch('colors.accent')}
        {swatch('colors.accent2')}
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="theme-edit">
          {fonts && fonts.length > 0 && (
            <>
              <div className="theme-row">
                <span className="k">{THEME_LABEL['fonts.title']}</span>
                <FontPicker field="fonts.title" theme={theme} fonts={fonts} busy={busy} onPick={(id) => setField('fonts.title', id)} />
              </div>
              <div className="theme-row">
                <span className="k">{THEME_LABEL['fonts.body']}</span>
                <FontPicker field="fonts.body" theme={theme} fonts={fonts} busy={busy} onPick={(id) => setField('fonts.body', id)} />
              </div>
            </>
          )}
          <div className="theme-row">
            <span className="k">{THEME_LABEL['colors.accent']}</span>
            <ColorField field="colors.accent" theme={theme} busy={busy} onSet={(v) => setField('colors.accent', v)} />
          </div>
          <div className="theme-row">
            <span className="k">{THEME_LABEL['colors.accent2']}</span>
            <ColorField field="colors.accent2" theme={theme} busy={busy} onSet={(v) => setField('colors.accent2', v)} />
          </div>
          {reasons ? (
            <p className="theme-why" role="status">
              <span className="muted">没生效：</span>
              {reasons.join('；')}
            </p>
          ) : (
            <p className="theme-note" role="status">
              {busy ? '正在改…' : saved ? '改好了' : expert ? '改的是这条视频的工程主题，工作台里跟着变' : '只改这条视频，下次出片用上'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
