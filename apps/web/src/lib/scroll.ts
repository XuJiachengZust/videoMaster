// 对话的滚动跟随：只有客户停在最底部时新内容才跟着到底；客户一往上翻就停，直到他自己滚回底部或点“回到最新”。
// 纯函数，测试在 test/scroll.test.ts。

/** 离底部多近算“在最底部”（像素）。 */
export const BOTTOM_SLACK = 48;

export function nearBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slack = BOTTOM_SLACK): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack;
}

/**
 * 一次滚动之后还跟不跟：
 * - 客户自己滚的（滚轮、触摸、键盘、拖滚动条）：滚到底就跟，离开底部就不跟；
 * - 不是客户滚的（内容变高、浏览器滚动锚定、程序滚到底）：维持原样。
 */
export function followAfterScroll(s: { follow: boolean; user: boolean; atBottom: boolean }): boolean {
  return s.user ? s.atBottom : s.follow;
}

/** 每个会话上次看到哪：换回来时回到原处（第一次打开在最底下）。 */
export const scrollMemory = new Map<string, { top: number; follow: boolean }>();
