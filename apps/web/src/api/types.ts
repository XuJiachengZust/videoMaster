// runner API 的数据形状，按 docs/mvp.md 的“runner API”。server 原样转发，前端只认这些字段。
import type { Ref } from '../lib/refs.ts';

/**
 * 视频的模式（docs/mvp.md“视频的模式：快速和专家”）：每条视频各自一个，没有全局开关。
 * fast 快速（只看结果，数字员工只调工具出片），expert 专家（看过程，到剪辑时展开成 vc-studio 工程，在视频工作台里精修）。
 * 对话按它绑的视频的模式显示，见 lib/viewmode.ts。
 */
export type VideoMode = 'fast' | 'expert';

/** 老会话里 user 事件的 mode（2026-11-04 以前的全局模式）：boss 当快速、process 当专家显示。 */
export type LegacyMode = 'boss' | 'process';

/** 专家模式的视频的工程准备到哪了：ready 有工程（能开视频工作台），preparing 正在展开，none 还没有（没到剪辑、没有 props）。 */
export type StudioReadiness = 'ready' | 'preparing' | 'none';

/** `POST /api/contents/:cnt/mode` 的返回。 */
export interface ModeSwitch {
  id: string;
  mode: VideoMode;
  studio: StudioReadiness;
}

export interface SessionMeta {
  id: string;
  title: string;
  source: 'web' | 'feishu' | string;
  createdAt: string;
  updatedAt: string;
  running: boolean;
  /** 正在跑的这一轮网页能停（终端里起的停不了）；旧 runner 没有这个字段，当作能停 */
  stoppable?: boolean;
  /** 绑定的视频（CNT-XXXX），没绑为 null */
  content?: string | null;
  /** 这个对话涉及的所有视频（绑定的在前），这几条视频下都列出它；旧 runner 没有这个字段，按 content 算 */
  videos?: string[];
}

interface Base {
  seq: number;
  ts: string;
}

/** 用户消息带的附件。runner 记成对象；从终端会话还原的 id 可能为 null。旧数据可能只是素材 id 字符串。 */
export interface Attachment {
  id: string | null;
  name: string;
  path: string;
}

export interface UserEvent extends Base {
  kind: 'user';
  text: string;
  /** 发这条消息时这条对话按哪种模式；老会话里是 boss／process（见 LegacyMode），显示上不看它 */
  mode?: VideoMode | LegacyMode;
  source?: string;
  attachments?: (Attachment | string)[];
  /** 发这条消息时绑定的视频 */
  content?: string | null;
  /** 一键加入对话的引用（形状见 lib/refs.ts，显示前用 normalizeRefs 规整） */
  refs?: unknown[];
  /** 动作标签（显示前用 normalizeIntent 规整） */
  intent?: unknown;
}

export interface AssistantEvent extends Base {
  kind: 'assistant';
  text: string;
}

export interface ToolEvent extends Base {
  kind: 'tool';
  toolUseId: string;
  name: string;
  summary: string;
}

export interface ToolResultEvent extends Base {
  kind: 'tool_result';
  toolUseId: string;
  isError: boolean;
  summary: string;
}

export interface AgentEvent extends Base {
  kind: 'agent';
  id: string;
  status: 'running' | 'done' | 'error';
  name: string;
  summary?: string;
  /** 嵌套子代理：父子代理的 id。 */
  parentId?: string;
}

export interface AgentActivityEvent extends Base {
  kind: 'agent_activity';
  agentId: string;
  text: string;
}

export interface DecisionOption {
  id: string;
  label: string;
  detail?: string;
}

export interface DecisionEvent extends Base {
  kind: 'decision';
  id: string;
  /** 客户库里的决策编号（DEC-0001），来自代码块的 decision_id；没有时只发文字。 */
  decisionId?: string | null;
  title: string;
  question: string;
  options: DecisionOption[];
  allowText: boolean;
}

export interface StatusEvent extends Base {
  kind: 'status';
  text: string;
}

export interface SystemEvent extends Base {
  kind: 'system';
  text: string;
}

export interface ErrorEvent extends Base {
  kind: 'error';
  text: string;
}

/** 专家模式点选画面改完后的改前改后对比图（工作区相对路径，在 data/media/<CNT>/studio/.compare/）。 */
export interface CompareEvent extends Base {
  kind: 'compare';
  content: string | null;
  frame: number | null;
  before: string;
  after: string;
}

export interface TurnEndEvent extends Base {
  kind: 'turn_end';
  ok: boolean;
  costUsd?: number | null;
  durationMs?: number;
  lastAssistantSeq: number | null;
  /** 被拒的操作（runner 给字符串数组）。 */
  denials?: string[] | number;
}

export type SessionEvent =
  | UserEvent
  | AssistantEvent
  | ToolEvent
  | ToolResultEvent
  | AgentEvent
  | AgentActivityEvent
  | DecisionEvent
  | StatusEvent
  | SystemEvent
  | ErrorEvent
  | TurnEndEvent
  | CompareEvent;

export type EventKind = SessionEvent['kind'];

export interface MaterialStep {
  name: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped' | string;
  detail?: string | null;
}

/** 知识库条目里的一份文字：字幕、转写、正文、分析笔记。详情接口可能直接带全文（text）。 */
export interface KnowledgeText {
  path: string;
  kind: 'captions' | 'transcript' | 'article' | 'evidence' | 'other';
  text?: string | null;
}

/**
 * 素材记录，也就是知识库的条目（docs/mvp.md“知识库”）：`/api/materials` 和 `/api/knowledge` 返回同样的记录，
 * 经 normalize.ts 的 normalizeMaterial 规整（字段名的几种写法、texts 是路径数组还是对象数组都收）。
 */
export interface Material {
  id: string;
  name: string;
  scope: string;
  kind: 'video' | 'audio' | 'image' | 'doc' | 'other' | string;
  path: string;
  size: number;
  /** queued | processing | done | stored | error | needs_upload（链接导入要客户自己上传） */
  status: 'queued' | 'processing' | 'done' | 'error' | 'stored' | 'needs_upload' | string;
  steps: MaterialStep[];
  thumbnail?: string;
  meta?: { duration?: number | null; width?: number | null; height?: number | null };
  error?: string | null;
  createdAt?: string | null;
  /** upload（上传，含复制进来的）、link（平台视频链接）、article（网页文章） */
  origin?: 'upload' | 'link' | 'article' | string;
  /** douyin | xiaohongshu | bilibili | youtube | weixin | web …… */
  platform?: string | null;
  sourceUrl?: string | null;
  title?: string | null;
  uploader?: string | null;
  publishedAt?: string | null;
  /** 秒 */
  duration?: number | null;
  /** 播放、点赞、评论、收藏、转发 */
  stats?: Partial<Record<'views' | 'likes' | 'comments' | 'collects' | 'shares', number>> | null;
  cover?: string | null;
  texts?: KnowledgeText[];
  sheets?: string[];
  videoDeleted?: boolean;
  /** 用在了哪些视频（CNT）和模板（STY） */
  usedBy?: string[];
  /** 正文或转写的字数 */
  chars?: number | null;
  /** 导入失败时给客户的一句话（怎么保存或录屏后上传） */
  message?: string | null;
  errorCode?: string | null;
  /** 原视频现在的路径（链接导入后重新导入、还没删时有；平时原视频已删，为 null） */
  videoPath?: string | null;
  /** 导不进来的视频链接，客户补传的视频（PUT /api/uploads?replaces=） */
  customerUpload?: { name: string; file: string; size: number; uploadedAt: string | null } | null;
}

/** `GET /api/contents` 的一项，经 normalize.ts 规整（runner 还会带别的字段，前端只用这几个）。 */
export interface ContentItem {
  id: string;
  title: string | null;
  stage: string | null;
  status: string | null;
  next?: string | null;
  platform?: string | null;
  /** 这条视频自己指定的风格编号（列表接口），没指定为 null */
  style?: string | null;
  /** 快速还是专家模式；runner 没给时当快速 */
  mode?: VideoMode;
  /** 专家模式的视频有没有工程（mvp 的列表接口还没有这个字段；没给时网页查版本列表，见 hooks/useStudioReady.ts） */
  studio?: StudioReadiness;
  createdAt?: string | null;
  updatedAt?: string | null;
  /** 所属 IP 和账号的编号（IP-0001、ACC-0001），名字查 /api/ips、/api/accounts；接口直接给了名字时也收下。 */
  ip?: string | null;
  ipName?: string | null;
  account?: string | null;
  accountName?: string | null;
}

/** `GET /api/decisions` 的一项（规整后）。一次拍板一页，决策页就是记录。 */
export interface DecisionRecord {
  id: string;
  kind: string;
  title: string;
  /** 待决定、已决定、作废 */
  status: string;
  /** 所属视频（CNT-0001），不挂在视频上的为 null */
  content: string | null;
  createdAt: string | null;
  decidedAt: string | null;
  /** 决策页路径（工作区相对，Markdown） */
  page: string | null;
}

export interface IpRecord {
  id: string;
  name: string;
  /** IP 定位说明（工作区相对路径） */
  doc?: string | null;
  /** 默认动画风格编号 */
  style?: string | null;
}

/** `GET /api/styles` 的一项。 */
export interface StyleRecord {
  id: string;
  name: string;
  kind: 'builtin' | 'custom' | string;
  base?: string | null;
  /** 专属主题的目标编号（某条视频或某个 IP 的主题）：风格列表里不显示，只用来查名字 */
  owner?: string | null;
  /** 预览图（工作区相对路径），还没生成时没有 */
  preview?: string | null;
  /** 模板说明（自定义风格） */
  doc?: string | null;
}

export type StyleFrom = 'content' | 'ip' | 'default';

export interface ContentFile {
  name: string;
  path: string;
  /** topics、brief、script、recording-guide、storyboard、production-plan、final、other */
  kind: string;
  updatedAt: string | null;
}

export interface FinalVersion {
  version: string;
  video: string | null;
  cover: string | null;
}

/** `GET /api/contents/<CNT>`：一条视频的全部成果。 */
export interface ContentDetail extends ContentItem {
  styleInfo: { id: string; name: string; from: StyleFrom } | null;
  files: ContentFile[];
  uploads: Material[];
  roughCut: string | null;
  finals: FinalVersion[];
  decisions: DecisionRecord[];
  sessions: SessionMeta[];
}

export interface AccountRecord {
  id: string;
  ip: string | null;
  platform: string;
  handle: string;
  url: string | null;
}

export interface Usage {
  totalCostUsd: number;
  /** 成片时长合计（秒） */
  renderSeconds: number;
  /** 渲染实际花的时间（秒） */
  renderWallSeconds?: number;
  /** 渲染次数 */
  renders?: number;
  turns: number;
}

/** 点决策卡发出时带上：runner 先替 agent 记录这次决策，再转给 agent。自由输入时没有 optionId。 */
export interface DecisionAnswer {
  id: string;
  optionId?: string;
}

/** 发消息的请求体。不带模式：runner 按对话绑定的视频算（docs/mvp.md“runner API”）。 */
export interface SendBody {
  text: string;
  attachments: string[];
  decision?: DecisionAnswer;
  /** 在视频详情页里发：runner 把会话绑到这条视频，并告诉数字员工“当前视频” */
  contentId?: string;
  /** 输入框里的引用标签（docs/mvp.md“一键加入对话”） */
  refs?: Ref[];
  /** 动作标签：只发类型（docs/mvp.md“动作标签，不预填提示词”“内置提示词不对外”） */
  intent?: { type: string };
}

/* ---------- 主题、字体库、视频工作台（docs/mvp.md“统一改主题”“视频工作台”） ---------- */

/** 主题一栏管的几项：风格 schema 的字段路径。 */
export type ThemeField = 'fonts.title' | 'fonts.body' | 'colors.accent' | 'colors.accent2';

/** `GET /api/themes/:target`（同 `vc theme show`），经 normalize.ts 规整。 */
export interface ThemeInfo {
  target: string;
  mode: VideoMode;
  /** 实际用的风格编号（快速模式）或专家工程的主题名 */
  style: string | null;
  styleName: string | null;
  /** 主题从哪来（content、ip、default、theme:<目标>……），原样保留 */
  from: string | null;
  /** 主题文件（STY 文件或 studio/theme.json），工作区相对路径 */
  file: string | null;
  /** 底子：内置风格编号 */
  base: string | null;
  /**
   * 每项现在的值：覆盖了的取覆盖值；没覆盖时取接口给的合并后的值（resolved），没给就是 null（界面写“随风格”）。
   * overridden：这一项在这个目标上改过（能“还原”）。
   */
  fields: Record<ThemeField, { value: string | null; overridden: boolean }>;
}

/** PATCH /api/themes/:target 的请求体：set 改哪些字段，reset 去掉哪些字段的覆盖。 */
export interface ThemePatch {
  set?: Partial<Record<ThemeField, string>>;
  reset?: ThemeField[];
}

/** `GET /api/fonts` 的一项（同 `vc-render --list-fonts`，加 preview）。 */
export interface FontRecord {
  id: string;
  name: string;
  /** 适合用在哪（一句话） */
  use: string | null;
  license: string | null;
  /** 字体文件在不在（开发机没跑 npm run fonts 时为 false） */
  available: boolean;
  /** 预览图（工作区相对路径）；所有字体共用一张字体表时每项都是同一个路径 */
  preview: string | null;
}

/** Studio 里选中的元件（`GET /api/studio/:cnt` 的 selection）。seq 变了就是又选了一次。 */
export interface StudioSelection {
  seq: number;
  frame: number;
  composition: string | null;
  element: string | null;
  label: string;
  source: string | null;
  /** 同一帧的截图（工作区相对路径） */
  image: string | null;
}

export interface StudioState {
  running: boolean;
  /** 还在起（runner 拉起了 Studio、地址还没出来） */
  starting: boolean;
  url: string | null;
  selection: StudioSelection | null;
}

/** `GET /api/studio/:cnt/versions` 的一项：每轮改动后的快照。 */
export interface StudioVersion {
  version: string;
  at: string | null;
  /** 改了的文件（runner 给数字时只有个数） */
  files: string[];
  fileCount: number;
}
