import { useEffect, useState } from 'react';
import { clock } from '../lib/format.ts';

/** 从 since 起的计时，每秒刷新。 */
export function Elapsed({ since, className }: { since: string | null | undefined; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return null;
  const start = new Date(since).getTime();
  if (Number.isNaN(start)) return null;
  return <span className={className}>{clock(now - start)}</span>;
}
