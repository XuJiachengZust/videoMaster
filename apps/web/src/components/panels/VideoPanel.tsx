// “这条视频”面板：标题、快速还是专家模式、下一步、风格、主题（字体和强调色），分页（就是阶段）直接显示各阶段成果，这条视频的决策。
// 阶段进度只在对话头画一遍，这里不再画；编号只在悬停提示里。
// 模式是每条视频各自的：快速的能“切到专家模式”（确认后直接调接口），专家的有工程时能打开视频工作台。
// 列文件、路径、处理步骤这些细节按当前对话的显示模式（useViewMode）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { platformName } from '../../api/normalize.ts';
import type { ContentDetail, FinalVersion } from '../../api/types.ts';
import { useContentDetail } from '../../hooks/useContentDetail.ts';
import { useModeSwitch } from '../../hooks/useModeSwitch.ts';
import { useStudioReady } from '../../hooks/useStudioReady.ts';
import { relativeTime } from '../../lib/format.ts';
import { fileUrl } from '../../lib/paths.ts';
import { actions } from '../../lib/intents.ts';
import { refOf } from '../../lib/refs.ts';
import { AddRef } from '../AddRef.tsx';
import type { VideoTab } from '../../lib/route.ts';
import { FILE_LABEL, resolveStyle, STYLE_FROM, tabBody, tabForStage, videoTabs } from '../../lib/stages.ts';
import { canOpenBench } from '../../lib/studio.ts';
import { EXPERT_CONFIRM, MODE_NAME } from '../../lib/viewmode.ts';
import { useData } from '../../state/data.tsx';
import { useUi, useViewMode } from '../../state/ui.tsx';
import { FileDoc } from '../FileDoc.tsx';
import { Icon } from '../Icon.tsx';
import { DecisionRows, MaterialRow } from '../Lists.tsx';
import { UploadButton } from '../UploadButton.tsx';
import { KbRefs } from './Knowledge.tsx';
import { ThemeBlock } from './ThemeBlock.tsx';

/** 成果文件在引用里的名字：口播稿 · CNT-0001。 */
function fileLabel(f: { kind: string; name: string }, cid: string): string {
  return `${FILE_LABEL[f.kind] && f.kind !== 'other' ? FILE_LABEL[f.kind] : f.name} · ${cid}`;
}

export function versionLabel(v: string): string {
  return /^\d+$/.test(v) ? `v${v.padStart(3, '0')}` : v;
}

function Finals({ finals }: { finals: FinalVersion[] }) {
  const [pick, setPick] = useState<string | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const cur = finals.find((f) => f.version === pick) || finals[0];
  if (!cur) return null;
  const label = `成片 ${versionLabel(cur.version)}`;
  return (
    <div className="finals">
      {finals.length > 1 && (
        <div className="seg small" role="group" aria-label="成片版本">
          {finals.map((f, i) => (
            <button key={f.version} type="button" aria-pressed={f === cur} onClick={() => setPick(f.version)}>
              {versionLabel(f.version)}
              {i === 0 ? '（最新）' : ''}
            </button>
          ))}
        </div>
      )}
      {cur.video ? (
        <>
          <div className="monitor small">
            <video ref={player} src={fileUrl(cur.video)} poster={cur.cover ? fileUrl(cur.cover) : undefined} controls preload="metadata" playsInline />
          </div>
          <div className="final-ref">
            {/* 成片引用带当前播放位置：暂停在要说的地方再点 */}
            <AddRef r={() => refOf.media(cur.video!, label, (player.current?.currentTime || 0) * 1000)} label="这一版加入对话" />
            <span className="muted">暂停在要说的地方再点，会带上秒数</span>
          </div>
        </>
      ) : (
        <p className="muted">这一版还没有视频</p>
      )}
      {cur.cover && (
        <div className="cover-row">
          <img src={fileUrl(cur.cover)} alt="封面" loading="lazy" />
          <span>
            封面
            <a href={fileUrl(cur.cover)} download>
              下载
            </a>
          </span>
          <AddRef r={refOf.media(cur.cover, `封面 ${versionLabel(cur.version)}`)} compact />
        </div>
      )}
    </div>
  );
}

function StyleCard({ d }: { d: ContentDetail }) {
  const data = useData();
  const ui = useUi();
  const s = resolveStyle(d, data.ips || [], data.styles || []);
  const rec = data.styles?.find((x) => x.id === s.id);
  return (
    <div className="style-mini">
      <span className="style-thumb">{rec?.preview ? <img src={fileUrl(rec.preview)} alt="" /> : <span className="ph">还没生成预览</span>}</span>
      <span className="style-info">
        <span className="muted">动画风格</span>
        <b>{s.name}</b>
        <span className="muted">{STYLE_FROM[s.from]}</span>
        <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.changeStyle())}>
          换风格
        </button>
        {rec && <AddRef r={refOf.style(rec)} compact />}
      </span>
    </div>
  );
}


/**
 * 这条视频是快速还是专家模式，切换不经过数字员工（直接调 POST /api/contents/:cnt/mode）：
 * 快速的有“切到专家模式”（先确认一句）；专家的有工程时能开视频工作台，正在准备时等它，还没有工程时说什么时候能精修，
 * 并且可以不显眼地“切回快速模式”（已经有工程的 runner 回 409，安静地写原因）。
 */
function ModeLine({ d, own }: { d: ContentDetail; own: boolean }) {
  const ui = useUi();
  const expert = d.mode === 'expert';
  const studio = useStudioReady(d.id, expert, d.studio);
  const benchOn = ui.bench === d.id;
  const [confirm, setConfirm] = useState(false);
  // 切换和没成的原因：和对话顶栏的“快速｜专家”开关共用（hooks/useModeSwitch.ts）
  const { busy, why, switchTo: doSwitch } = useModeSwitch(d.id);
  // 换了视频：收起确认
  useEffect(() => {
    setConfirm(false);
  }, [d.id]);
  // ⌘K 里点了“切到专家模式”：打开面板时直接问
  useEffect(() => {
    if (ui.expertAsk && ui.expertAsk === d.id) {
      if (!expert) setConfirm(true);
      ui.clearExpertAsk();
    }
  }, [ui, d.id, expert]);

  const switchTo = async (mode: 'fast' | 'expert') => {
    if (await doSwitch(mode)) setConfirm(false);
  };

  const note = why ? <p className="vp-mode-why">{why}</p> : null;
  return (
    <div className="vp-mode-wrap">
      <div className="vp-mode">
        <span
          className={'tag mode-tag' + (expert ? ' expert' : '')}
          title={expert ? '看每一步；到剪辑时展开成工程，在视频工作台里逐帧精修' : '只看结果；数字员工用设置好的工具出片'}
        >
          {MODE_NAME[expert ? 'expert' : 'fast']}
        </span>
        {!expert && !confirm && (
          <button type="button" className="btn sm ghost" onClick={() => setConfirm(true)}>
            切到专家模式
          </button>
        )}
        {expert && studio === 'preparing' && (
          <span className="vp-mode-prep" role="status">
            <span className="tally" aria-hidden="true" />
            正在准备视频工作台…
          </span>
        )}
        {expert &&
          studio === 'ready' &&
          own &&
          canOpenBench(d, ui.layout) &&
          (benchOn ? (
            <span className="muted">工作台开着</span>
          ) : (
            <button type="button" className="btn sm" onClick={() => ui.openBench(d.id)}>
              <Icon name="studio" size={15} />
              打开视频工作台
            </button>
          ))}
        {expert && studio === 'ready' && own && ui.layout === 'mobile' && <span className="muted">视频工作台要在电脑上打开</span>}
        {expert && studio === 'none' && <span className="vp-mode-note">到剪辑阶段、数字员工出第一版以后就能在这里精修</span>}
      </div>
      {!expert && confirm && (
        <div className="vp-confirm" role="group" aria-label="切到专家模式">
          <p>
            <b>切到专家模式？</b>
            {EXPERT_CONFIRM}
          </p>
          <div className="vp-confirm-act">
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => void switchTo('expert')}>
              {busy ? '正在切…' : '切到专家模式'}
            </button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setConfirm(false)}>
              先不切
            </button>
          </div>
        </div>
      )}
      {/* 还没有工程才能退回快速：放在最后、小字，不抢“继续做”的注意力 */}
      {expert && studio === 'none' && !note && (
        <button type="button" className="more vp-back" disabled={busy} onClick={() => void switchTo('fast')}>
          {busy ? '正在切…' : '切回快速模式'}
        </button>
      )}
      {note}
    </div>
  );
}

function TabView({ d, tab }: { d: ContentDetail; tab: VideoTab }) {
  const data = useData();
  const ui = useUi();
  const body = tabBody(d, tab);
  // 专家模式的对话里多给细节：决策页路径、成果文件路径、素材的每一步
  const detailed = useViewMode() === 'expert';
  if (tab === '决策') return d.decisions.length ? <DecisionRows list={body.decisions} showContent={false} showPath={detailed} /> : <p className="muted">这条视频还没有决策</p>;
  if (tab === '文件')
    return d.files.length ? (
      <ul className="rows">
        {d.files.map((f) => (
          <li key={f.path}>
            <div className="row-with-ref">
              <button type="button" className="row-btn" onClick={() => ui.openPanel({ id: 'doc', path: f.path })}>
                <span className="t">{f.name}</span>
                <span className="st">{FILE_LABEL[f.kind] || '其他'}</span>
                <span className="sub">
                  <span className="time">{relativeTime(f.updatedAt || undefined)}</span>
                </span>
              </button>
              <AddRef r={refOf.file(f.path, fileLabel(f, d.id))} compact />
            </div>
          </li>
        ))}
      </ul>
    ) : (
      <p className="muted">还没有成果文件</p>
    );
  if (body.empty) return <p className="muted not-yet">还没到这一步</p>;
  return (
    <div className="tab-body">
      {tab === '剪辑' && (
        <>
          {body.roughCut ? (
            <div className="doc-block">
              <h4>
                粗剪片
                <AddRef r={refOf.media(body.roughCut, '粗剪片')} compact />
              </h4>
              <div className="monitor small">
                <video src={fileUrl(body.roughCut)} controls preload="metadata" playsInline />
              </div>
            </div>
          ) : (
            <p className="muted">粗剪片还没出来</p>
          )}
          <StyleCard d={d} />
        </>
      )}
      {tab === '成片' && <Finals finals={body.finals} />}
      {body.files.map((f) => (
        <div key={f.path} className="doc-block">
          <h4>
            {FILE_LABEL[f.kind] || f.name}
            <button type="button" className="tool" title="单独打开" onClick={() => ui.openPanel({ id: 'doc', path: f.path })}>
              <Icon name="expand" size={15} />
            </button>
            {f.kind === 'recording-guide' && (
              <button type="button" className="btn sm ghost" onClick={() => ui.openPrompter(d.id)}>
                <Icon name="prompter" size={15} />
                提词器
              </button>
            )}
            <AddRef r={refOf.file(f.path, fileLabel(f, d.id))} />
          </h4>
          {detailed && <p className="path-line">{f.path}</p>}
          <div data-quote-path={f.path} data-quote-label={fileLabel(f, d.id)}>
            <FileDoc path={f.path} version={data.version} stripTitle />
          </div>
        </div>
      ))}
      {tab === '录制' && (
        <div className="doc-block">
          <h4>
            已上传的素材
            <UploadButton scope={d.id} tag={ui.draftKey} className="btn sm ghost">
              上传素材
            </UploadButton>
          </h4>
          {body.uploads.length ? (
            body.uploads.map((m) => <MaterialRow key={m.id} m={m} steps={detailed} action={<AddRef r={refOf.knowledge(m)} compact />} />)
          ) : (
            <p className="muted">还没有上传素材。录好后点“上传素材”，传完在对话里说一声。</p>
          )}
        </div>
      )}
    </div>
  );
}

export function VideoPanel({ contentId, tab, onTab }: { contentId: string; tab: VideoTab | null | undefined; onTab(tab: VideoTab): void }) {
  const data = useData();
  const ui = useUi();
  const viewMode = useViewMode();
  const { detail, missing } = useContentDetail(contentId);
  // 模式以列表为准（刚切过时列表先改过来，详情要等重拉）；列表里没有这条时用详情的
  const item = data.contentMap.get(contentId);
  const d = detail && item && (item.mode !== detail.mode || item.studio !== detail.studio) ? { ...detail, mode: item.mode, studio: item.studio ?? detail.studio } : detail;
  const tabs = useMemo(() => (d ? videoTabs(d, viewMode) : []), [d, viewMode]);
  if (!d) return <p className="muted">{missing ? `没有 ${contentId} 这条视频` : '正在取这条视频…'}</p>;
  const active: VideoTab = tab && tabs.some((t) => t.id === tab) ? tab : tabForStage(d.stage);
  const style = resolveStyle(d, data.ips || [], data.styles || []);
  const ip = d.ip ? data.ips?.find((i) => i.id === d.ip) : undefined;
  const acc = d.account ? data.accounts?.find((a) => a.id === d.account) : undefined;
  const owner = [ip?.name || d.ipName, acc ? `${platformName(acc.platform)} @${acc.handle}` : d.platform ? platformName(d.platform) : ''].filter(Boolean).join('，');
  return (
    <div className="video-panel">
      <div className="vp-head">
        <h2 title={d.id}>{d.title || '未定标题'}</h2>
        {owner && <p className="muted">{owner}</p>}
        <ModeLine d={d} own={contentId === ui.contentId} />
      </div>
      <dl className="vp-facts">
        <div>
          <dt>下一步</dt>
          <dd>{d.next || '等你吩咐'}</dd>
        </div>
        <div>
          <dt>风格</dt>
          <dd>
            {style.name}
            <span className="muted">（{STYLE_FROM[style.from]}）</span>
          </dd>
        </div>
      </dl>
      <ThemeBlock contentId={d.id} expert={d.mode === 'expert'} />
      {contentId !== ui.contentId && (
        <p className="vp-other">
          这不是当前对话的视频。
          <button type="button" className="more" onClick={() => ui.go({ kind: 'video', contentId: d.id, fresh: false }, { panel: { id: 'video' } })}>
            去这条视频的对话
          </button>
        </p>
      )}
      <div className="vp-actions">
        {/* 自己这条视频的对话里不用再“加入对话”；看别的视频时才给 */}
        {contentId !== ui.contentId && <AddRef r={refOf.content(d)} label="这条视频加入对话" />}
        {contentId === ui.contentId && (
          <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.continueVideo())}>
            继续下一步
          </button>
        )}
        <button type="button" className="btn sm ghost" onClick={() => ui.openPrompter(d.id)}>
          提词器
        </button>
      </div>
      <nav className="tabs" role="tablist" aria-label="阶段成果">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === active} className={(t.reached ? '' : 'later') + (t.current ? ' current' : '')} onClick={() => onTab(t.id)}>
            {t.id}
            {t.count ? <span className="count">{t.count}</span> : null}
          </button>
        ))}
      </nav>
      <TabView d={d} tab={active} />
      {active === '选题' && <KbRefs contentId={d.id} />}
    </div>
  );
}
