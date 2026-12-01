// 视频的阶段、详情页分页、看板和工作台的推导。都是纯函数，测试在 test/views.test.ts。
import type { ContentDetail, ContentFile, ContentItem, DecisionRecord, IpRecord, StyleFrom, StyleRecord, VideoMode } from '../api/types.ts';
import type { VideoTab } from './route.ts';

export const STAGES = ['选题', '脚本', '录制', '剪辑', '成片', '已交付'] as const;
export type Stage = (typeof STAGES)[number];

export function stageIndex(stage: string | null | undefined): number {
  return STAGES.indexOf((stage || '') as Stage);
}

export type StepState = 'done' | 'now' | 'wait' | 'stopped' | 'todo';

/** 顶部阶段进度：当前阶段之前是 done；当前阶段待确认为 wait（橙色），暂停／取消为 stopped；已交付且已确认全部 done。 */
export function stageSteps(c: Pick<ContentItem, 'stage' | 'status'>): { name: Stage; state: StepState }[] {
  const at = stageIndex(c.stage);
  const status = c.status || '';
  return STAGES.map((name, i) => {
    let state: StepState = 'todo';
    if (at < 0) state = 'todo';
    else if (i < at) state = 'done';
    else if (i === at) {
      if (name === '已交付' && status !== '待确认') state = 'done';
      else if (status === '待确认') state = 'wait';
      else if (status === '暂停' || status === '取消') state = 'stopped';
      else if (status === '已确认') state = 'done';
      else state = 'now';
    }
    return { name, state };
  });
}

/** 阶段对应的详情分页：已交付看成片页，不认识的看选题页。 */
export function tabForStage(stage: string | null | undefined): VideoTab {
  const s = stage || '';
  if (s === '已交付') return '成片';
  return (STAGES as readonly string[]).includes(s) ? (s as VideoTab) : '选题';
}

/** 各分页显示哪些成果文件（按 files[].kind）。 */
export const TAB_FILES: Partial<Record<VideoTab, string[]>> = {
  选题: ['topics', 'brief'],
  脚本: ['script'],
  录制: ['recording-guide', 'storyboard', 'production-plan'],
  成片: ['final'],
};

export const FILE_LABEL: Record<string, string> = {
  topics: '选题对比',
  brief: '选题说明',
  script: '口播稿',
  'recording-guide': '录制指引',
  storyboard: '分镜',
  'production-plan': '制作规划',
  final: '成片说明',
  other: '其他文件',
};

export interface TabBody {
  tab: VideoTab;
  files: ContentFile[];
  uploads: ContentDetail['uploads'];
  roughCut: string | null;
  finals: ContentDetail['finals'];
  decisions: DecisionRecord[];
  /** 这一页什么成果都没有：显示“还没到这一步” */
  empty: boolean;
}

/** 某一分页要显示的成果。 */
export function tabBody(d: ContentDetail, tab: VideoTab): TabBody {
  const kinds = TAB_FILES[tab];
  const order = (f: ContentFile) => (kinds ? kinds.indexOf(f.kind) : 0);
  const files = tab === '文件' ? d.files : kinds ? d.files.filter((f) => kinds.includes(f.kind)).sort((a, b) => order(a) - order(b)) : [];
  // 录制页只放客户传的素材；链接导入的对标视频、文章是参考资料，在选题页列
  const uploads = tab === '录制' ? d.uploads.filter((m) => !m.origin || m.origin === 'upload') : [];
  const roughCut = tab === '剪辑' ? d.roughCut : null;
  const finals = tab === '成片' ? d.finals : [];
  const decisions = tab === '决策' ? sortDecisions(d.decisions) : [];
  const empty = !files.length && !uploads.length && !roughCut && !finals.length && !decisions.length && tab !== '剪辑';
  return { tab, files, uploads, roughCut, finals, decisions, empty: tab === '剪辑' ? !roughCut && stageIndex(d.stage) < stageIndex('剪辑') : empty };
}

export interface TabInfo {
  id: VideoTab;
  /** 阶段已经到了（或有成果） */
  reached: boolean;
  /** 当前阶段的分页 */
  current: boolean;
  count?: number;
}

/** 详情页的分页：六个阶段页加决策；专家模式另有“文件”。mode 是显示模式。 */
export function videoTabs(d: ContentDetail, mode: VideoMode): TabInfo[] {
  const at = stageIndex(d.stage);
  const cur = tabForStage(d.stage);
  const stageTabs: VideoTab[] = ['选题', '脚本', '录制', '剪辑', '成片'];
  const tabs: TabInfo[] = stageTabs.map((id) => {
    const body = tabBody(d, id);
    return { id, current: id === cur, reached: stageIndex(id) <= Math.max(at, stageIndex('选题')) || !body.empty };
  });
  const pending = d.decisions.filter((x) => x.status === '待决定').length;
  tabs.push({ id: '决策', current: false, reached: true, count: pending || undefined });
  if (mode === 'expert') tabs.push({ id: '文件', current: false, reached: true, count: d.files.length || undefined });
  return tabs;
}

/** 看板：按阶段分列；快速模式不显示已取消的。mode 是当前对话的显示模式。 */
export function kanban(contents: ContentItem[], mode: VideoMode): { stage: Stage; items: ContentItem[] }[] {
  const visible = contents.filter((c) => mode === 'expert' || c.status !== '取消');
  const byTime = (a: ContentItem, b: ContentItem) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || b.id.localeCompare(a.id);
  const cols = STAGES.map((stage) => ({ stage, items: visible.filter((c) => c.stage === stage).sort(byTime) }));
  // 阶段不认识的（老数据）放进选题列
  const unknown = visible.filter((c) => stageIndex(c.stage) < 0);
  cols[0].items.push(...unknown);
  return cols;
}

/** 决策排序：待决定的排前面，其余按时间新的在前。 */
export function sortDecisions(list: DecisionRecord[]): DecisionRecord[] {
  const rank = (d: DecisionRecord) => (d.status === '待决定' ? 0 : 1);
  const time = (d: DecisionRecord) => d.decidedAt || d.createdAt || '';
  return [...list].sort((a, b) => rank(a) - rank(b) || time(b).localeCompare(time(a)) || b.id.localeCompare(a.id));
}

/** 工作台三块：待你拍板、进行中的视频、最近的成片（成片、已交付阶段，最近更新的在前）。 */
export function homeBlocks(contents: ContentItem[], decisions: DecisionRecord[], limit = 4) {
  const byTime = (a: ContentItem, b: ContentItem) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || b.id.localeCompare(a.id);
  const pending = sortDecisions(decisions.filter((d) => d.status === '待决定'));
  const active = contents.filter((c) => c.stage !== '已交付' && c.status !== '取消').sort(byTime);
  const finished = contents.filter((c) => c.stage === '成片' || c.stage === '已交付').sort(byTime).slice(0, limit);
  return { pending, active, finished };
}

export const STYLE_FROM: Record<StyleFrom, string> = { content: '本条指定', ip: 'IP 默认', default: '缺省' };

/** 实际用哪个风格：内容上的 → IP 的 → clean（详情接口给了就用它的）。 */
export function resolveStyle(
  c: Pick<ContentItem, 'style' | 'ip'> & { styleInfo?: ContentDetail['styleInfo'] },
  ips: IpRecord[],
  styles: StyleRecord[],
): { id: string; name: string; from: StyleFrom } {
  if (c.styleInfo) return c.styleInfo;
  const name = (id: string) => styles.find((s) => s.id === id)?.name || id;
  if (c.style) return { id: c.style, name: name(c.style), from: 'content' };
  const ipStyle = c.ip ? ips.find((i) => i.id === c.ip)?.style : null;
  if (ipStyle) return { id: ipStyle, name: name(ipStyle), from: 'ip' };
  return { id: 'clean', name: name('clean'), from: 'default' };
}

/** 哪些 IP 把这个风格设为默认。 */
export function defaultFor(style: StyleRecord, ips: IpRecord[]): IpRecord[] {
  return ips.filter((i) => i.style === style.id);
}
