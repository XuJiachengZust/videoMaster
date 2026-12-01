// 专家模式的视频的工程准备好没有：视频面板的“打开视频工作台”、对话头的“工作台”开关都看它。
// 列表接口给了 studio（ready／none）就用；没给时查版本列表——vc-studio new 建好工程会存第一版，有版本就是有工程。
// 刚切到专家、runner 在后台展开工程（preparing）时每 1.5 秒查一次，查到版本就是 ready；
// 两分钟还没好就不等了，按还没有工程算（runner 展开失败时数字员工下一轮会自己建）。
import { useEffect, useState } from 'react';
import { api } from '../api/client.ts';
import type { StudioReadiness } from '../api/types.ts';
import { useData } from '../state/data.tsx';

export const PREPARE_POLL_MS = 1500;
export const PREPARE_GIVE_UP_MS = 120_000;

/** 正在准备工程的视频 → 开始等的时间。放在模块里：面板关了再打开、对话头和面板两处都接着等。 */
const preparing = new Map<string, number>();

/** 切模式拿到的 studio 记下来：preparing 开始等，别的不用等。 */
export function notePreparing(cid: string, studio: StudioReadiness): void {
  if (studio === 'preparing') preparing.set(cid, Date.now());
  else preparing.delete(cid);
}

/** 只给测试用：清掉在等的。 */
export function resetPreparing(): void {
  preparing.clear();
}

/**
 * 这条视频的工程准备到哪了；不是专家模式、或者第一次还没查到时为 null（界面先什么都不写）。
 * given 是列表接口给的 studio（runner 还没有这个字段时是 undefined）。内容或决策有变化（data.version）时重查一次。
 */
export function useStudioReady(cid: string | null, expert: boolean, given?: StudioReadiness): StudioReadiness | null {
  const data = useData();
  const [state, setState] = useState<{ cid: string | null; studio: StudioReadiness | null }>({ cid, studio: null });

  useEffect(() => {
    if (!cid || !expert) return;
    // 接口说清楚了（有或没有）就用它，不用查
    if (given === 'ready' || given === 'none') {
      preparing.delete(cid);
      setState({ cid, studio: given });
      return;
    }
    if (given === 'preparing' && !preparing.has(cid)) preparing.set(cid, Date.now());
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      let has = false;
      try {
        has = (await api.studioVersions(cid)).length > 0;
      } catch {
        /* 查不到当作还没有 */
      }
      if (!alive) return;
      if (has) {
        preparing.delete(cid);
        setState({ cid, studio: 'ready' });
        return;
      }
      const since = preparing.get(cid);
      if (since !== undefined && Date.now() - since < PREPARE_GIVE_UP_MS) {
        setState({ cid, studio: 'preparing' });
        timer = setTimeout(check, PREPARE_POLL_MS);
        return;
      }
      preparing.delete(cid);
      setState({ cid, studio: 'none' });
    };
    // 刚切过来在等：先显示“正在准备”，不等第一次查完
    if (preparing.has(cid)) setState({ cid, studio: 'preparing' });
    void check();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [cid, expert, given, data.version]);

  if (!cid || !expert) return null;
  return state.cid === cid ? state.studio : null;
}
