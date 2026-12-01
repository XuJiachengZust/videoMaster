// 浏览器标签页标题：底子是“视频标题 · video-core”，前面可以挂一个对话状态（正在做、等你拍板、做完了），
// 切到别的标签页时也看得到数字员工在哪一步。

let base = 'VideoMaster';
let status = '';

function apply(): void {
  if (typeof document !== 'undefined') document.title = status ? `${status} · ${base}` : base;
}

export function setTitleBase(text: string): void {
  base = text;
  apply();
}

export function setTitleStatus(text: string): void {
  status = text;
  apply();
}

/** 对话状态 → 标题前缀。等你拍板最要紧，其次是没看到的“做完了”，再次是正在做。 */
export function titleStatus(s: { running: boolean; pending: boolean; doneUnseen: boolean }): string {
  if (s.pending && !s.running) return '● 等你拍板';
  if (s.doneUnseen && !s.running) return '✓ 做完了';
  if (s.running) return '正在做…';
  return '';
}
