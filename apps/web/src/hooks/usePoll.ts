import { useCallback, useEffect, useRef, useState } from 'react';

export interface Poll<T> {
  data: T | undefined;
  /** 这一份数据是哪次请求发出时的时间（ms），用来判断比本地修正新还是旧。 */
  fetchedAt: number;
  refresh(): void;
}

/** 定时拉一个接口；interval 按当前数据决定下一次间隔（有东西在跑时拉得勤一些）。 */
export function usePoll<T>(fn: () => Promise<T>, interval: (data: T | undefined) => number, enabled = true): Poll<T> {
  const [data, setData] = useState<{ value: T | undefined; at: number }>({ value: undefined, at: 0 });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  const intervalRef = useRef(interval);
  const dataRef = useRef<T | undefined>(undefined);
  fnRef.current = fn;
  intervalRef.current = interval;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const at = Date.now();
      try {
        const value = await fnRef.current();
        if (!alive) return;
        dataRef.current = value;
        setData({ value, at });
      } catch {
        /* 下次再试 */
      }
      if (alive) timer = setTimeout(run, intervalRef.current(dataRef.current));
    };
    void run();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [enabled, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { data: data.value, fetchedAt: data.at, refresh };
}
