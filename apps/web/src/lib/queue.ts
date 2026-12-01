// 排队：这一轮还在跑时客户接着说的话先留在前端（runner 正在跑时收消息返回 409），这一轮结束就自动发出。
// 每个会话最多一条；再说就并进去（文字换行接上，引用去重，动作取新的，附件接上）。
import type { Intent } from './intents.ts';
import { addRef, type Ref } from './refs.ts';

export interface Queued {
  text: string;
  refs: Ref[];
  intent: Intent | null;
  /** 已经传完的素材编号 */
  attachments: string[];
  /** 排队时这个对话绑的视频（发出时带上） */
  contentId: string | null;
}

export function mergeQueued(prev: Queued | undefined, next: Queued): Queued {
  if (!prev) return next;
  let refs = prev.refs;
  for (const r of next.refs) refs = addRef(refs, r).list;
  return {
    text: [prev.text.trim(), next.text.trim()].filter(Boolean).join('\n'),
    refs,
    intent: next.intent ?? prev.intent,
    attachments: [...prev.attachments, ...next.attachments.filter((a) => !prev.attachments.includes(a))],
    contentId: next.contentId ?? prev.contentId,
  };
}

/** 排着的会话里，这一轮已经结束、可以发出的。 */
export function readyToFlush(queue: Record<string, Queued>, isRunning: (id: string) => boolean, inFlight: Set<string>): string[] {
  return Object.keys(queue).filter((id) => !isRunning(id) && !inFlight.has(id));
}
