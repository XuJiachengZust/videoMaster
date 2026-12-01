// 动作标签（网页面板和卡片上的动作按钮）：type → 动作名和给数字员工的内置做法说明。
// 做法说明是产品资产，只在这里：写进提示词（“动作说明：”行），不进前端、事件、日志摘要和接口返回（见 docs/mvp.md“内置提示词不对外”）。
// 前端只发 {type}；动作名也以这里为准，前端传的 label 忽略。
import { INTENT_TYPES, type ActiveIntent, type Intent, type IntentType, type RetiredIntentType } from './events.ts';
import { HttpError } from './util.ts';

export type IntentSpec = { label: string; prompt: string };

/** 每种动作：网页上的名字，和数字员工照着做的说明（按工作区 AGENTS.md 和各 Skill 的流程写；一行一件事）。 */
export const INTENTS: Record<IntentType, IntentSpec> = {
  new_ip: {
    label: '新建 IP',
    prompt: [
      '客户要新建一个 IP（另一个方向，或换一个人出镜）。原文是他对这个 IP 的介绍，引用的资料、IP 是参考。',
      '先 vc ip list 看已有的，同一个人、同一个方向的不重复建；名字用他说的人名或账号名，vc ip add --name <名字> 取号。',
      '照 templates/ip.md 写 operations/ips/<IP>.md（他是谁、想被谁看到、内容、不能讲的），从原文、引用和知识库（vc knowledge list）里归纳；不知道的写“待了解”，不为了填表追问。',
      '原文没给名字时只问名字这一件事，其余以后聊到再补。他说了平台账号就 vc account add 记上，只记公开身份。',
      '建好用两三句话说你归纳的定位，请他看哪里不对；不发起决策。',
    ].join('\n'),
  },
  new_video: {
    label: '开新视频',
    prompt: [
      '客户要开始做一条新视频。原文和引用是他想拍的方向、参考资料或对标视频。',
      '先定是哪个 IP：vc ip list 只有一个就用它，还没有就按 AGENTS.md“建 IP、账号和内容”先建，有几个又看不出是哪个就问一句。',
      'vc content add --title <暂定标题> --ip <IP> --platform <平台>（他没说平台就是 douyin），引用的资料 vc knowledge link <编号> --to <CNT>。',
      '再按 short-video-sop 的“从哪一步进来”往下做：什么都没说就找选题（video-topic），说清了要拍什么就直接写稿（video-script），给了现成稿子或录好的口播照那张表。',
    ].join('\n'),
  },
  find_topics: {
    label: '找选题',
    prompt: [
      '照 video-topic 给这条视频找选题：先读 IP 定位，再看知识库（有当前视频加 --scope <CNT>；引用了资料先读那几条），不够再联网搜公开内容。',
      '还没有这条视频就先 vc content add 建一条（标题写暂定的）。原文里他说的方向、想讲给谁听优先。',
      '出两三个选题，推荐一个并说理由；写 topics.md，vc decide open --kind 选题 请他挑（是挑，不是确认）。用到的资料 vc knowledge link 到这条视频。',
    ].join('\n'),
  },
  make_template: {
    label: '拆成模板',
    prompt: [
      '照 video-template 把对标视频拆成客户自己的风格模板。对象是引用的资料（知识库条目），或原文里的链接（先 vc knowledge add "<链接>" --wait）。',
      '导入不了就把条目里的 customer_message 原样发给他，请他上传；没有引用也没有链接时，问他要拆哪条视频。',
      '包装风格写成风格 JSON（vc style add），内容结构写进模板说明；vc knowledge link <编号> --to STY-XXXX；出预览图，底图用他自己的画面，不用对标视频的画面。',
      '给他看预览图，问要不要当默认风格（vc decide open --kind 其他，只给 confirm 一个选项）。',
    ].join('\n'),
  },
  use_as_reference: {
    label: '写稿参考',
    prompt: [
      '客户要拿引用的资料给这条视频写稿做参考（对标视频的讲法、文章里的观点和数据）。目标视频是当前视频；没有当前视频就问是哪条，或要不要开新视频。',
      'vc knowledge text <编号> 读全文，vc knowledge link <编号> --to <CNT> 记下。',
      '照 video-script 写稿或改稿：借结构和讲法，不搬原台词、案例和人名；用到的事实写出处（标题和链接，视频写时间码）。',
      '还在选题阶段的，用它补选题依据；稿子已经确认过的，改了要重新发起脚本确认。',
    ].join('\n'),
  },
  change_style: {
    label: '换风格',
    prompt: [
      '客户要换动画风格。引用了风格、或原文说了换哪个，就直接换：以后的视频都换用 vc ip set <IP> --style <编号>；只这一条用 vc content set <CNT> --style <编号>。分不清是只这条还是以后都换，问一句。',
      '没说换哪个：照 video-recording-guide 的“选动画风格”发各风格的预览图请他挑（vc style list，没有预览图先 vc style preview，vc decide open --kind 其他 --title "选动画风格"）。',
      '已经出过成片的视频换了风格要重新渲染，先告诉他要多等多久。他自己说出的选择不用再发决策卡。',
    ].join('\n'),
  },
  set_default_style: {
    label: '设为默认风格',
    prompt: [
      '把引用的风格（内置的或 STY 模板）设成 IP 的默认风格：vc ip set <IP> --style <编号>。IP 取当前视频所属的；没有当前视频时只有一个 IP 就用它，否则问是哪个。',
      '没引用风格就用 vc style list 列给他，问要哪个。有待决定的“要不要当默认”决策，按他这次的意思 vc decide close 记下（--option confirm）。',
      '回他一句：以后的视频都用这个，想换随时说。',
    ].join('\n'),
  },
  preview_style: {
    label: '生成预览图',
    prompt: [
      '给引用的风格生成预览图：vc style preview <编号>。底图优先用他自己的画面：引用了媒体就用它和那个时间点（--frame <路径> --at-ms <毫秒>），否则在知识库里找他上传的口播视频或照片；都没有就不加 --frame。不用对标视频的画面。',
      '回复里写出预览图路径（网页会显示成图片），一句话说这个风格的特点，只说图上看得到的。没引用风格就问要看哪个。',
    ].join('\n'),
  },
  assign_to_video: {
    label: '归到视频',
    prompt: [
      '把引用的资料归到一条视频：目标是当前视频，或引用里的视频；都没有就 vc content list 列出在做的视频，问他归到哪条（或要不要开新视频）。',
      '每条资料 vc knowledge set <编号> --scope <CNT>（只改归属，文件不搬）；他说不归哪条视频了就 --scope _inbox。',
      '回他一句归到了哪条视频；不改资料内容，不发起决策。之后真用到这条写稿、出题时再 vc knowledge link。',
    ].join('\n'),
  },
  continue: {
    label: '继续下一步',
    prompt: [
      '接着做这条视频的下一步：先 vc content show <CNT> 看阶段、状态和下一步，vc decide list --content <CNT> --status 待决定 看有没有在等他拍板的，再读成果文件；按 short-video-sop 里这条视频的模式（输入标记里的快速模式／专家模式）往下做。',
      '有待决定的决策就请他拍板（把那张卡再给一次），不跳过确认点；在等他的素材（口播、材料）就说清还缺什么。',
      '没有当前视频时看 vc content list：只有一条在做就接着它，有几条就问是哪条。',
    ].join('\n'),
  },
  improve_ip: {
    label: '补充 IP 定位',
    prompt: [
      '客户要补充 IP 定位。IP 是引用里的 IP；没有就取当前视频所属的 IP；都没有时只有一个 IP 就用它，否则问是哪个。',
      '先读 operations/ips/<IP>.md（照 templates/ip.md 的四节：他是谁、想被谁看到、内容、不能讲的），再看原文里他这次说的，和知识库里相关的资料（vc knowledge list --q <行业词、产品名>，有用的 vc knowledge text 读全文）。',
      '只补有依据的：他说的、资料里写明的；“待了解”能填上的就填上，说法和原来冲突的以他这次说的为准，原来的那句改掉；推不出来的继续写“待了解”，不编，不为填表追问。',
      '改完用几行大白话告诉他改了哪几处（哪一节、原来是什么、现在是什么），请他看哪里不对；不发起决策。有当前视频时，用到的资料 vc knowledge link <编号> --to <CNT>。',
    ].join('\n'),
  },
  revise: {
    label: '这里要改',
    prompt: [
      '客户指着某处要改。引用片段是他选中的原文（括号里是来源文件）；媒体引用的 @分:秒 是那一版成片里的播放位置，对照 final.md 和字幕找到那一句。原文是他想怎么改。',
      '只改他指的地方，改对应的成果文件（口播稿、标题文案、字幕、包装参数……）；没说怎么改就给一两个改法让他挑，或问一句。',
      '改的是已经确认过的脚本或成片：改完重新发起确认（vc decide open，快照是改后的版本）；成片要重新渲染、另存新版本 成片-v00N.mp4，不覆盖；还有待决定的旧决策先 vc decide cancel。观众听到的每个字都要经过客户：改了口播就要重新确认脚本。',
    ].join('\n'),
  },
};

/** 给前端的动作列表：只有类型和名字（GET /api/intents），做法说明不出 runner。 */
export function intentList(): { type: IntentType; label: string }[] {
  return INTENT_TYPES.map((type) => ({ type, label: INTENTS[type].label }));
}

/** 去掉了的动作的名字：旧消息里的“动作：<名字>”照旧还原成 {type, label}，网页照旧显示成标签。 */
export const RETIRED_INTENTS: Record<RetiredIntentType, { label: string }> = {
  to_expert: { label: '切到专家模式' },
};

const BY_LABEL = new Map<string, Intent['type']>([
  ...Object.entries(INTENTS).map(([type, spec]) => [spec.label, type as IntentType] as const),
  ...Object.entries(RETIRED_INTENTS).map(([type, spec]) => [spec.label, type as RetiredIntentType] as const),
]);

/** 动作名 → 动作（还原提示词用，去掉了的动作也认）；不认识返回 null。 */
export function intentByLabel(label: string): Intent | null {
  const type = BY_LABEL.get(label);
  return type ? { type, label } : null;
}

/** 请求里的 intent：只认 type（要是表里有的、没去掉的），动作名用表里的。没带返回 null。 */
export function checkIntent(raw: unknown): ActiveIntent | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'intent 要是 {type}');
  const type = (raw as Record<string, unknown>).type;
  if (typeof type !== 'string' || !(INTENT_TYPES as readonly string[]).includes(type)) {
    throw new HttpError(400, `intent.type 只能是 ${INTENT_TYPES.join('、')}`);
  }
  return { type: type as IntentType, label: INTENTS[type as IntentType].label };
}
