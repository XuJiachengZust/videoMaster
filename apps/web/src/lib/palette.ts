// ⌘K 命令面板的条目：新对话、当前视频的操作（快速模式的视频能切到专家）、各个面板、各条视频、最近的对话。纯函数，测试在 test/layout.test.ts。
// 没有模式开关的命令：模式是每条视频各自的。
import type { ContentItem, SessionMeta } from '../api/types.ts';
import { sessionName } from './paths.ts';
import type { Panel, View } from './route.ts';

export interface PaletteItem {
  key: string;
  group: '操作' | '面板' | '视频' | '对话';
  label: string;
  hint: string;
  view?: View;
  panel?: Panel | null;
  /** 不是跳转而是操作：to-expert 打开“这条视频”面板并问要不要切到专家模式 */
  action?: 'to-expert';
}

const PANELS: { panel: Panel; label: string; hint: string; words: string }[] = [
  { panel: { id: 'board' }, label: '视频看板', hint: '全部视频按阶段排', words: 'kanban board kb 看板 视频' },
  { panel: { id: 'knowledge' }, label: '知识库', hint: 'IP 定位和资料', words: 'knowledge zsk 资料 定位' },
  { panel: { id: 'styles' }, label: '风格与模板', hint: '动画风格、对标模板', words: 'style fg 风格 模板' },
  { panel: { id: 'decisions' }, label: '决策记录', hint: '拍过板的事', words: 'decision jc 决策 确认' },
  { panel: { id: 'account' }, label: 'IP 与用量', hint: 'IP、平台账号、用量', words: 'account zh 账号 用量 ip' },
];

export function paletteItems(query: string, contents: ContentItem[], sessions: SessionMeta[], currentContent: string | null): PaletteItem[] {
  const q = query.trim().toLowerCase();
  const hit = (...s: (string | null | undefined)[]) => !q || s.some((x) => (x || '').toLowerCase().includes(q));
  const items: PaletteItem[] = [];
  if (hit('新对话 new xdh')) items.push({ key: 'new', group: '操作', label: '新对话', hint: '不归属哪条视频', view: { kind: 'new' }, panel: null });
  if (currentContent && hit('新对话 这条视频 new')) items.push({ key: 'new-video', group: '操作', label: '这条视频开新对话', hint: currentContent, view: { kind: 'video', contentId: currentContent, fresh: true } });
  const cur = currentContent ? contents.find((c) => c.id === currentContent) : undefined;
  if (cur && cur.mode !== 'expert' && hit('切到专家模式 专家 精修 工作台 zj expert'))
    items.push({ key: 'to-expert', group: '操作', label: '切到专家模式', hint: '这条视频到剪辑以后在视频工作台里精修', action: 'to-expert' });
  if (currentContent && hit('这条视频 video zt 阶段 进度')) items.push({ key: 'panel-video', group: '面板', label: '这条视频', hint: '阶段、成果、决策', panel: { id: 'video' } });
  for (const p of PANELS) if (hit(p.label, p.words)) items.push({ key: `panel-${p.panel.id}`, group: '面板', label: p.label, hint: p.hint, panel: p.panel });
  for (const c of contents)
    if (hit(c.id, c.title, c.stage)) items.push({ key: `video-${c.id}`, group: '视频', label: c.title || c.id, hint: `${c.id}  ${c.stage || ''}${c.status ? ` ${c.status}` : ''}`, view: { kind: 'video', contentId: c.id, fresh: false } });
  for (const s of sessions.slice(0, 30))
    if (hit(s.title, s.id)) items.push({ key: `chat-${s.id}`, group: '对话', label: sessionName(s.title), hint: s.source === 'feishu' ? '终端' : s.content || '未归属', view: { kind: 'chat', sessionId: s.id } });
  return items.slice(0, 24);
}
