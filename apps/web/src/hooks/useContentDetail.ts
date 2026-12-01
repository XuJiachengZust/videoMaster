import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client.ts';
import type { ContentDetail } from '../api/types.ts';
import { inVideo } from '../lib/layout.ts';
import { useData, type Data } from '../state/data.tsx';

/** 详情接口还没有时（老 runner），用列表数据拼一个能看的详情：决策、素材、会话按编号筛。 */
export function fallbackDetail(id: string, data: Pick<Data, 'contentMap' | 'decisions' | 'materials' | 'sessions'>): ContentDetail | null {
  const c = data.contentMap.get(id);
  if (!c) return null;
  return {
    ...c,
    styleInfo: null,
    files: [],
    uploads: (data.materials || []).filter((m) => m.scope === id),
    roughCut: null,
    finals: [],
    decisions: (data.decisions || []).filter((d) => d.content === id),
    sessions: (data.sessions || []).filter((s) => inVideo(s, id)),
  };
}

const cache = new Map<string, ContentDetail>();

/** 一条视频的全部成果（GET /api/contents/<CNT>）：内容或决策有变化（data.version）时重拉，另外每 15 秒拉一次。id 为空时不取。 */
export function useContentDetail(id: string): { detail: ContentDetail | null; missing: boolean } {
  const data = useData();
  const [state, setState] = useState<{ id: string; detail: ContentDetail | null; missing: boolean; fallback: boolean }>(() => ({
    id,
    detail: cache.get(id) || null,
    missing: false,
    fallback: false,
  }));
  const listItem = data.contentMap.get(id);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState((s) => (s.id === id ? s : { id, detail: cache.get(id) || null, missing: false, fallback: false }));
    const load = () => {
      api.content(id).then(
        (d) => {
          cache.set(id, d);
          if (alive) setState({ id, detail: d, missing: false, fallback: false });
        },
        (err) => {
          if (!alive) return;
          // 404：有列表项说明是老 runner 没有详情接口，退回到用列表拼；没有列表项就是真没有这条视频
          if (err instanceof ApiError && err.status === 404) setState({ id, detail: null, missing: true, fallback: true });
        },
      );
      timer = setTimeout(load, 15000);
    };
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, data.version, listItem?.updatedAt, listItem?.stage, listItem?.status]);

  if (!id) return { detail: null, missing: false };
  if (state.id !== id) return { detail: cache.get(id) || null, missing: false };
  if (state.fallback) {
    const fb = fallbackDetail(id, data);
    return { detail: fb, missing: !fb && data.contents !== undefined };
  }
  return { detail: state.detail, missing: state.missing };
}
