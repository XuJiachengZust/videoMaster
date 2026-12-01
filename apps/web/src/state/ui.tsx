// 界面状态：当前对话（路由）和它按哪种模式显示、右侧参考面板、各对话的草稿（文字、引用标签、动作标签）、⌘K、提词器、左栏抽屉、视频工作台。
import { createContext, useContext } from 'react';
import type { VideoMode } from '../api/types.ts';
import type { Layout } from '../lib/layout.ts';
import type { Action, Intent } from '../lib/intents.ts';
import type { Ref } from '../lib/refs.ts';
import type { Panel, View } from '../lib/route.ts';

export interface Ui {
  view: View;
  /** 当前对话：会话编号（还没建就是 null） */
  sessionId: string | null;
  /** 当前对话绑的视频 */
  contentId: string | null;
  /** 当前对话按哪种模式显示（lib/viewmode.ts 的 viewModeFor：绑的视频是专家才是 expert） */
  viewMode: VideoMode;
  /** 草稿、附件标签的键：会话编号，或 new:<视频> */
  draftKey: string;
  panel: Panel | null;
  layout: Layout;
  go(view: View, opts?: { panel?: Panel | null; replace?: boolean }): void;
  href(view: View, panel?: Panel | null): string;
  openPanel(panel: Panel | null): void;
  togglePanel(panel: Panel): void;
  drafts: Record<string, string>;
  setDraft(key: string, text: string): void;
  /** 每次加标签加一：输入框闪一下并拿到焦点 */
  flash: number;
  /** 工作台里选中了画面：输入框只亮一下，不抢焦点（Studio 里的快捷键照常用） */
  nudge: number;
  /** 当前对话输入框里的引用标签 */
  refs: Ref[];
  /** 当前对话输入框里的动作标签（最多一个） */
  intent: Intent | null;
  /**
   * 一键加入对话：往当前对话的输入框加一个引用标签（同一样东西不重复加），输入框亮一下。
   * 窄屏上面板盖着对话，加完自动回到对话。quiet：输入框里 @ 选的，不闪、不动光标。返回是不是新加的。
   */
  addRef(ref: Ref, opts?: { quiet?: boolean; nudge?: boolean }): boolean;
  removeRef(key: string): void;
  /** 动作按钮：加动作标签（替换原来的）和相关对象的引用，不写任何提示词；光标放到标签后面。 */
  act(action: Action): void;
  setIntent(intent: Intent | null): void;
  /** 发出后清空某个草稿（文字、引用、动作） */
  clearDraft(key: string): void;
  /** 打开文件选择，传到当前对话 */
  pickFiles(): void;
  openPalette(): void;
  openPrompter(contentId: string): void;
  railOpen: boolean;
  setRailOpen(open: boolean): void;
  /** 左栏常驻（桌面上没开工作台时）；不常驻时对话头上有打开对话列表的按钮 */
  railDocked: boolean;
  /** 视频工作台开着的那条视频（只会是当前对话的视频），没开为 null */
  bench: string | null;
  /** 打开这条视频的工作台（专家模式、当前对话的视频才行）；带 frame 时 Studio 跳到这一帧 */
  openBench(contentId: string, opts?: { frame?: number }): void;
  closeBench(): void;
  /** 新会话建好后：换到它的地址 */
  onSessionCreated(id: string): void;
  /** ⌘K 里点了“切到专家模式”的那条视频：视频面板打开后直接问那一句，问过就清掉 */
  expertAsk: string | null;
  askExpert(contentId: string): void;
  clearExpertAsk(): void;
}

export const UiCtx = createContext<Ui | null>(null);

export function useUi(): Ui {
  const u = useContext(UiCtx);
  if (!u) throw new Error('useUi 要在 UiCtx 里用');
  return u;
}

/** 当前对话按哪种模式显示。按模式分支的地方都用它，别自己看视频的 mode。 */
export function useViewMode(): VideoMode {
  return useUi().viewMode === 'expert' ? 'expert' : 'fast';
}
