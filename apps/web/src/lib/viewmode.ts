// 对话按哪种模式显示（docs/mvp.md“视频的模式：快速和专家”“网页工作台的组织”）：模式是每条视频各自的，没有全局开关。
//   绑的视频是专家模式 → 专家的显示：过程、操作组、协作员工时间线，“这条视频”面板缺省打开，面板里列文件和路径；
//   其余（快速模式的视频、没绑视频的对话、终端里起的会话）→ 快速的显示：只看结果，运行时一行进度，面板缺省收起。
// 外壳（App）按当前对话算一次放进 ui.viewMode，各处只读它（useViewMode），不再各自判断。
import type { ContentItem, SessionMeta, VideoMode } from '../api/types.ts';

export function viewModeFor(content: Pick<ContentItem, 'mode'> | null | undefined, session?: Pick<SessionMeta, 'source'> | null): VideoMode {
  // 不是网页来的输入一律按快速（专家模式只在网页里）
  if (session?.source === 'feishu') return 'fast';
  return content?.mode === 'expert' ? 'expert' : 'fast';
}

/** 界面上的模式名。 */
export const MODE_NAME: Record<VideoMode, string> = { fast: '快速模式', expert: '专家模式' };

/** 切到专家前问的一句（docs/mvp.md“视频的模式：快速和专家”）。对话顶栏的开关和视频面板共用。 */
export const EXPERT_CONFIRM = '到剪辑以后，这条视频在视频工作台里逐帧精修。';

/** 已经进过视频工作台、不能退回快速时的说明（和 runner 409 的原因一致）。 */
export const EXPERT_LOCKED = '这条视频已经在视频工作台里精修过，不能退回快速模式';
