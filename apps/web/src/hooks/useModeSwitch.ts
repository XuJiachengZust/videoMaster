// 切这条视频的模式（docs/mvp.md“视频的模式：快速和专家”）：直接调 POST /api/contents/:cnt/mode，不经过数字员工。
// 对话顶栏的“快速｜专家”开关和视频面板里的那一行共用这一份：切完记下工作台是不是正在准备、更新本地的视频模式、重拉列表；
// 切不成的原因安静地给出来（409 用 runner 给的原因，别的只说一句没切成），不弹错。
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client.ts';
import { useData } from '../state/data.tsx';
import { notePreparing } from './useStudioReady.ts';

export type VideoModeValue = 'fast' | 'expert';

export function useModeSwitch(contentId: string | null): {
  busy: boolean;
  /** 上一次切换没成的原因（换了视频就清掉） */
  why: string | null;
  switchTo(mode: VideoModeValue): Promise<boolean>;
  clearWhy(): void;
} {
  const data = useData();
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<{ cid: string; text: string } | null>(null);
  useEffect(() => setWhy(null), [contentId]);

  const switchTo = useCallback(
    async (mode: VideoModeValue): Promise<boolean> => {
      if (!contentId) return false;
      setBusy(true);
      setWhy(null);
      try {
        const r = await api.setMode(contentId, mode);
        notePreparing(contentId, r.mode === 'expert' ? r.studio : 'none');
        data.setContentMode(contentId, r.mode);
        return true;
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        if (status !== 401) {
          console.warn('[video-core] 切换模式没成：', err);
          setWhy({ cid: contentId, text: status === 409 && err instanceof Error ? err.message : '没切成，可以再试一次' });
        }
        return false;
      } finally {
        setBusy(false);
        data.refresh.contents();
        data.bump();
      }
    },
    [contentId, data],
  );

  return { busy, why: why && why.cid === contentId ? why.text : null, switchTo, clearWhy: useCallback(() => setWhy(null), []) };
}
