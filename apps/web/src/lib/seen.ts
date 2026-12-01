// 客户看过的对话：记下看过时会话的 updatedAt（只在这个浏览器里，localStorage），
// 左栏据此给“在别处做完、还没回来看”的对话标“新回复”。存不了（隐私模式等）就不标。

const KEY = 'vc-seen';
let cache: Record<string, string> | null = null;

function load(): Record<string, string> {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, string>;
  } catch {
    cache = {};
  }
  return cache;
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* 存不了就算了，只是少一个提示 */
  }
}

/** 记下看到这一版。 */
export function markSeen(id: string, updatedAt: string): void {
  const m = load();
  if (m[id] === updatedAt) return;
  m[id] = updatedAt;
  save();
}

/** 第一次见到的对话当作已经看过（不然一打开全是“新回复”）。 */
export function seedSeen(list: { id: string; updatedAt: string }[]): void {
  const m = load();
  let changed = false;
  for (const s of list) {
    if (!(s.id in m) && s.updatedAt) {
      m[s.id] = s.updatedAt;
      changed = true;
    }
  }
  if (changed) save();
}

/** 有新回复：上次看过之后又更新了。正在跑的、正在看的不算。 */
export function isUnseen(s: { id: string; updatedAt: string }, opts: { running: boolean; current: boolean }, seen: Record<string, string> = load()): boolean {
  if (opts.running || opts.current || !s.updatedAt) return false;
  const at = seen[s.id];
  return !!at && s.updatedAt > at;
}
