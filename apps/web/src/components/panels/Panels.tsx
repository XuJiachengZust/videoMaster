// 参考面板里的几个视图：视频看板、知识库、风格与模板、决策记录、账号、文件全文。
import { useMemo, useState } from 'react';
import { platformName } from '../../api/normalize.ts';
import type { StyleRecord, Usage } from '../../api/types.ts';
import { duration, money } from '../../lib/format.ts';
import { basename, fileUrl, mediaKind } from '../../lib/paths.ts';
import { actions } from '../../lib/intents.ts';
import { refOf } from '../../lib/refs.ts';
import { AddRef } from '../AddRef.tsx';
import { defaultFor, kanban, sortDecisions } from '../../lib/stages.ts';
import { useData } from '../../state/data.tsx';
import { useUi, useViewMode } from '../../state/ui.tsx';
import { FileDoc } from '../FileDoc.tsx';
import { Block, DecisionRows, VideoCard } from '../Lists.tsx';
import { UploadButton } from '../UploadButton.tsx';

export function BoardPanel() {
  const data = useData();
  const ui = useUi();
  const viewMode = useViewMode();
  const cols = useMemo(() => kanban(data.contents || [], viewMode), [data.contents, viewMode]);
  if (data.contents === undefined) return <p className="muted">正在取视频…</p>;
  return (
    <div className="board">
      <div className="panel-actions">
        <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.newVideo())}>
          开新视频
        </button>
      </div>
      {cols.map((col, i) => (
        <section key={col.stage} className="lane">
          <h3 className="lane-head">
            <span className="n">{i + 1}</span>
            {col.stage}
            <span className="count">{col.items.length || ''}</span>
          </h3>
          {col.items.length ? (
            <div className="lane-body">
              {col.items.map((c) => (
                <VideoCard key={c.id} c={c} compact />
              ))}
            </div>
          ) : (
            <p className="lane-empty">没有</p>
          )}
        </section>
      ))}
    </div>
  );
}

function StyleTile({ s }: { s: StyleRecord }) {
  const data = useData();
  const ui = useUi();
  const ips = data.ips || [];
  const defaults = defaultFor(s, ips);
  const others = ips.filter((i) => i.style !== s.id);
  const custom = s.kind === 'custom';
  return (
    <article className={'stile' + (defaults.length ? ' default' : '')}>
      <div className="stile-frame">
        {s.preview ? (
          <a href={fileUrl(s.preview)} target="_blank" rel="noopener" title={s.preview}>
            <img src={fileUrl(s.preview)} alt={`${s.name}预览`} loading="lazy" />
          </a>
        ) : (
          <div className="ph">
            <span>还没生成预览</span>
            <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.previewStyle(s))}>
              生成预览图
            </button>
          </div>
        )}
      </div>
      <div className="stile-body">
        <b>{s.name}</b>
        <span className="muted">{custom ? `我的模板${s.base ? `，基于${data.styles?.find((x) => x.id === s.base)?.name || s.base}` : ''}` : '内置'}</span>
        {defaults.length > 0 && <span className="defaults">{defaults.map((i) => i.name).join('、')}的默认</span>}
        <span className="stile-actions">
          {ips.length === 1 && others.length === 1 && (
            <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.setDefaultStyle(s, others[0]))}>
              设为默认
            </button>
          )}
          {ips.length > 1 &&
            others.map((ip) => (
              <button key={ip.id} type="button" className="btn sm ghost" onClick={() => ui.act(actions.setDefaultStyle(s, ip))}>
                设为{ip.name}的默认
              </button>
            ))}
          {custom && s.doc && (
            <button type="button" className="more" onClick={() => ui.openPanel({ id: 'doc', path: s.doc! })}>
              模板说明
            </button>
          )}
          <AddRef r={refOf.style(s)} compact />
        </span>
      </div>
    </article>
  );
}

export function StylesPanel() {
  const data = useData();
  const ui = useUi();
  const styles = data.styles;
  if (styles === undefined) return <p className="muted">正在取风格…</p>;
  const builtin = styles.filter((s) => s.kind !== 'custom');
  // 专属主题（某条视频或 IP 自己的主题）不当模板列出来
  const custom = styles.filter((s) => s.kind === 'custom' && !s.owner);
  return (
    <div>
      <div className="panel-actions">
        <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.makeTemplate())}>
          贴对标链接做模板
        </button>
        <UploadButton scope="_inbox" tag={ui.draftKey} className="btn sm ghost">
          上传对标视频
        </UploadButton>
      </div>
      <Block title="内置风格">
        <div className="sgrid">
          {builtin.map((s) => (
            <StyleTile key={s.id} s={s} />
          ))}
        </div>
      </Block>
      <Block title="我的模板" extra={custom.length || undefined}>
        {custom.length ? (
          <div className="sgrid">
            {custom.map((s) => (
              <StyleTile key={s.id} s={s} />
            ))}
          </div>
        ) : (
          <p className="muted">还没有模板。贴一条抖音或小红书的对标视频链接，数字员工会把它的包装和内容结构拆成模板。</p>
        )}
      </Block>
    </div>
  );
}

const FILTERS = ['全部', '待决定', '已决定', '作废'] as const;

export function DecisionsPanel() {
  const data = useData();
  const viewMode = useViewMode();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('全部');
  const all = useMemo(() => sortDecisions(data.decisions || []), [data.decisions]);
  const list = filter === '全部' ? all : all.filter((d) => d.status === filter);
  const count = (f: (typeof FILTERS)[number]) => (f === '全部' ? all.length : all.filter((d) => d.status === f).length);
  return (
    <div>
      <div className="seg small filters" role="group" aria-label="按状态看">
        {FILTERS.map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
            <span className="count">{count(f)}</span>
          </button>
        ))}
      </div>
      {data.decisions === undefined ? <p className="muted">正在取…</p> : list.length ? <DecisionRows list={list} showPath={viewMode === 'expert'} /> : <p className="muted">没有</p>}
    </div>
  );
}

/** IP 列表：定位说明、加入对话；“新建 IP”是一个动作标签。知识库和账号面板都用。 */
export function IpBlock() {
  const data = useData();
  const ui = useUi();
  const styleName = (id: string | null | undefined) => (id ? data.styles?.find((s) => s.id === id)?.name || id : '还没选');
  return (
    <Block
      title="IP 定位"
      extra={data.ips?.length || undefined}
      actions={
        <button type="button" className="btn sm ghost" onClick={() => ui.act(actions.newIp())}>
          新建 IP
        </button>
      }
    >
      {data.ips?.length ? (
        <ul className="rows ip-rows">
          {data.ips.map((ip) => (
            <li key={ip.id}>
              <div className="row-static">
                <span className="t">{ip.name}</span>
                <span className="st">默认风格：{styleName(ip.style)}</span>
                {ip.doc && (
                  <button type="button" className="more" onClick={() => ui.openPanel({ id: 'doc', path: ip.doc! })}>
                    定位说明
                  </button>
                )}
                <button type="button" className="more" onClick={() => ui.act(actions.improveIp(ip))}>
                  补充定位
                </button>
                <AddRef r={refOf.ip(ip)} compact />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{data.ips ? '还没有 IP。点“新建 IP”，说说你是谁、讲什么' : '正在取…'}</p>
      )}
    </Block>
  );
}

/** token 数：上万的写“万” */
export function tokens(n: number): string {
  return n >= 10000 ? `${(n / 10000).toFixed(n >= 1e6 ? 0 : 1)} 万` : String(n);
}

export function AccountPanel() {
  const data = useData();
  // 接口不是官方 Claude 时，花费是按 Claude 的价算的，不准：改看 token 数（runner 给了才显示）
  const u = data.usage as (Usage & { inputTokens?: number; outputTokens?: number; thirdParty?: boolean }) | undefined;
  const thirdParty = !!u?.thirdParty;
  return (
    <div>
      <IpBlock />
      <Block title="平台账号">
        {data.accounts?.length ? (
          <ul className="rows">
            {data.accounts.map((a) => (
              <li key={a.id}>
                <div className="row-static">
                  <span className="t">@{a.handle}</span>
                  <span className="st">{platformName(a.platform)}</span>
                  <span className="sub">
                    <span>{data.ips?.find((i) => i.id === a.ip)?.name || a.ip || ''}</span>
                    {a.url && (
                      <a href={a.url} target="_blank" rel="noopener noreferrer">
                        主页
                      </a>
                    )}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{data.accounts ? '还没登记平台账号' : '正在取…'}</p>
        )}
      </Block>
      <Block title="用量">
        {u ? (
          <dl className="usage">
            {thirdParty ? (
              <>
                {typeof u.inputTokens === 'number' && (
                  <div>
                    <dt>输入 token</dt>
                    <dd>{tokens(u.inputTokens)}</dd>
                  </div>
                )}
                {typeof u.outputTokens === 'number' && (
                  <div>
                    <dt>输出 token</dt>
                    <dd>{tokens(u.outputTokens)}</dd>
                  </div>
                )}
              </>
            ) : (
              <div>
                <dt>花费</dt>
                <dd>{money(u.totalCostUsd)}</dd>
              </div>
            )}
            <div>
              <dt>对话轮次</dt>
              <dd>{u.turns ?? 0}</dd>
            </div>
            <div>
              <dt>成片时长</dt>
              <dd>{duration((u.renderSeconds || 0) * 1000) || '0 秒'}</dd>
            </div>
            <div>
              <dt>渲染用时</dt>
              <dd>{duration((u.renderWallSeconds || 0) * 1000) || '0 秒'}</dd>
            </div>
            <div>
              <dt>渲染次数</dt>
              <dd>{u.renders ?? '—'}</dd>
            </div>
          </dl>
        ) : (
          <p className="muted">正在取…</p>
        )}
      </Block>
    </div>
  );
}

export function DocPanel({ path, at }: { path: string; at?: number }) {
  const data = useData();
  const media = !!mediaKind(path);
  const label = basename(path);
  return (
    <div className="doc">
      <div className="doc-meta">
        <span className="path-line">{path}</span>
        <a href={fileUrl(path)} target="_blank" rel="noopener">
          原文
        </a>
        <AddRef r={media ? refOf.media(path, label, at) : refOf.file(path, label)} />
      </div>
      <div data-quote-path={media ? undefined : path} data-quote-label={label}>
        <FileDoc path={path} version={data.version} atMs={at} />
      </div>
    </div>
  );
}
