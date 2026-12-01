// 全应用共用的数据：各列表接口定时拉，页面和对话框从这里取；“是否在跑”、刚切过的视频模式的本地修正也在这里。
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, onUnauthorized } from '../api/client.ts';
import type { AccountRecord, ContentItem, DecisionRecord, IpRecord, Material, SessionMeta, StyleRecord, Usage, VideoMode } from '../api/types.ts';
import { usePoll } from '../hooks/usePoll.ts';
import { useUploads, type Uploads } from '../hooks/useUploads.ts';
import { isImporting } from '../lib/knowledge.ts';

export type Notice = { text: string; kind: 'error' | 'info' };

export interface Data {
  authLost: boolean;
  sessions: SessionMeta[] | undefined;
  contents: ContentItem[] | undefined;
  decisions: DecisionRecord[] | undefined;
  ips: IpRecord[] | undefined;
  accounts: AccountRecord[] | undefined;
  styles: StyleRecord[] | undefined;
  /** 素材，也就是知识库条目（GET /api/knowledge，runner 还没有时退回 /api/materials） */
  materials: Material[] | undefined;
  /** 知识库接口还没有：筛选和搜索由前端自己做 */
  knowledgeFallback: boolean;
  /** 贴链接导入知识库（后台流水线，不经过数字员工） */
  addKnowledge(url: string, scope?: string | null): Promise<{ id: string; status: string; existing: boolean }>;
  usage: Usage | undefined;
  /** 动作的显示名（GET /api/intents，拉一次缓存）；拉不到是空表，显示时用本地兜底 */
  intentLabels: Map<string, string>;
  refresh: {
    sessions(): void;
    contents(): void;
    decisions(): void;
    materials(): void;
    usage(): void;
    styles(): void;
    ips(): void;
  };
  /** 内容、决策有变化时加一，视频详情据此重拉 */
  version: number;
  bump(): void;
  isRunning(id: string): boolean;
  markRunning(id: string, value: boolean): void;
  /** 视频面板上刚切了模式：列表里先改过来，等下一次拉到的列表再以接口为准 */
  setContentMode(id: string, mode: VideoMode): void;
  uploads: Uploads;
  contentMap: Map<string, ContentItem>;
  decisionMap: Map<string, DecisionRecord>;
  materialMap: Map<string, Material>;
}

export const DataCtx = createContext<Data | null>(null);
const Ctx = DataCtx;

export function useData(): Data {
  const d = useContext(Ctx);
  if (!d) throw new Error('useData 要在 DataProvider 里用');
  return d;
}

/** 动作名表拉一次就够（runner 重启前不会变） */
let cachedIntents: Map<string, string> | null = null;

function sortSessions(list: SessionMeta[] | undefined): SessionMeta[] | undefined {
  if (!list) return list;
  return [...list].sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}

export function DataProvider({ children }: { children: ReactNode }) {
  const [authLost, setAuthLost] = useState(false);
  const [version, setVersion] = useState(0);
  // 本地对“是否在跑”的修正：发出消息、收到 turn_end 后立刻生效，直到会话列表拉到更新的数据
  const [overrides, setOverrides] = useState<Record<string, { value: boolean; at: number }>>({});

  useEffect(() => onUnauthorized(() => setAuthLost(true)), []);
  useEffect(() => {
  }, []);
  // 标签页标题由外壳（App）按当前视频和客户名定，这里不再写，免得后到的覆盖掉视频标题

  const on = !authLost;
  const sessionsPoll = usePoll(() => api.sessions(), (d) => (d?.some((s) => s.running) ? 3000 : 8000), on);
  const contentsPoll = usePoll(api.contents, () => 10000, on);
  const decisionsPoll = usePoll(() => api.decisions(), () => 15000, on);
  const ipsPoll = usePoll(api.ips, () => 30000, on);
  const accountsPoll = usePoll(api.accounts, () => 60000, on);
  const stylesPoll = usePoll(api.styles, () => 30000, on);
  const materialsPoll = usePoll(() => api.knowledge(), (d) => (d?.items.some(isImporting) ? 2500 : 10000), on);
  const usagePoll = usePoll(api.usage, () => 30000, on);
  const uploads = useUploads(materialsPoll.refresh);
  const [intentLabels, setIntentLabels] = useState<Map<string, string>>(() => cachedIntents || new Map());
  useEffect(() => {
    if (!on || cachedIntents) return;
    let alive = true;
    api.intents().then(
      (m) => {
        if (m.size) cachedIntents = m;
        if (alive) setIntentLabels(m);
      },
      () => {
        /* 拉不到就用本地兜底的名字 */
      },
    );
    return () => {
      alive = false;
    };
  }, [on]);

  useEffect(() => {
    const at = sessionsPoll.fetchedAt;
    if (!at) return;
    setOverrides((o) => {
      const keep = Object.entries(o).filter(([, v]) => v.at > at - 300);
      return keep.length === Object.keys(o).length ? o : Object.fromEntries(keep);
    });
  }, [sessionsPoll.fetchedAt]);

  const sessions = useMemo(() => sortSessions(sessionsPoll.data), [sessionsPoll.data]);
  const isRunning = useCallback(
    (id: string) => {
      const o = overrides[id];
      if (o) return o.value;
      return !!sessions?.find((s) => s.id === id)?.running;
    },
    [overrides, sessions],
  );
  const markRunning = useCallback((id: string, value: boolean) => setOverrides((o) => ({ ...o, [id]: { value, at: Date.now() } })), []);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const refreshMaterials = materialsPoll.refresh;
  const addKnowledge = useCallback(
    async (url: string, scope?: string | null) => {
      const r = await api.addKnowledge(url, scope);
      refreshMaterials();
      return r;
    },
    [refreshMaterials],
  );

  // 刚切过模式的视频：请求是在切之后发出的列表才算数，之前发出的还用本地改过的
  const [modePatch, setModePatch] = useState<Record<string, { mode: VideoMode; at: number }>>({});
  const setContentMode = useCallback((id: string, mode: VideoMode) => setModePatch((p) => ({ ...p, [id]: { mode, at: Date.now() } })), []);
  const contents = useMemo(() => {
    const list = contentsPoll.data;
    if (!list) return list;
    const at = contentsPoll.fetchedAt;
    return list.map((c) => {
      const p = modePatch[c.id];
      return p && p.at > at && p.mode !== c.mode ? { ...c, mode: p.mode } : c;
    });
  }, [contentsPoll.data, contentsPoll.fetchedAt, modePatch]);
  const contentMap = useMemo(() => new Map((contents || []).map((c) => [c.id, c])), [contents]);
  const decisionMap = useMemo(() => new Map((decisionsPoll.data || []).map((d) => [d.id, d])), [decisionsPoll.data]);
  const materialMap = useMemo(() => {
    const map = new Map<string, Material>();
    for (const m of materialsPoll.data?.items || []) map.set(m.id, m);
    for (const u of uploads.items) if (u.material) map.set(u.material.id, u.material);
    return map;
  }, [materialsPoll.data, uploads.items]);

  const value: Data = {
    authLost,
    sessions,
    contents,
    decisions: decisionsPoll.data,
    ips: ipsPoll.data,
    accounts: accountsPoll.data,
    styles: stylesPoll.data,
    materials: materialsPoll.data?.items,
    intentLabels,
    knowledgeFallback: !!materialsPoll.data?.fallback,
    addKnowledge,
    usage: usagePoll.data,
    refresh: {
      sessions: sessionsPoll.refresh,
      contents: contentsPoll.refresh,
      decisions: decisionsPoll.refresh,
      materials: materialsPoll.refresh,
      usage: usagePoll.refresh,
      styles: stylesPoll.refresh,
      ips: ipsPoll.refresh,
    },
    version,
    bump,
    isRunning,
    markRunning,
    setContentMode,
    uploads,
    contentMap,
    decisionMap,
    materialMap,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
