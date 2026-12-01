// 动作标签（docs/mvp.md“动作标签，不预填提示词”“内置提示词不对外”）：面板和卡片上的动作按钮不往输入框里写提示词，
// 只加一个动作标签（一条消息最多一个，再点别的就替换），相关的对象作为引用标签一起加上。发消息时只带 `intent: {type}`。
// 动作的显示名以 runner 的 GET /api/intents 为准；这里的名字只是拉不到时的兜底，都是短名字，不是句子。
import type { ContentItem, IpRecord, Material, StyleRecord } from '../api/types.ts';
import { refOf, type Ref } from './refs.ts';

export const INTENT_TYPES = [
  'new_ip',
  'new_video',
  'find_topics',
  'make_template',
  'use_as_reference',
  'change_style',
  'set_default_style',
  'preview_style',
  'assign_to_video',
  'continue',
  'revise',
  'improve_ip',
] as const;
export type IntentType = (typeof INTENT_TYPES)[number];

export interface Intent {
  type: IntentType;
  label: string;
}

/** 每种动作的兜底名字（短名字）和输入框的占位提示（界面文字：告诉客户标签后面可以写什么，也可以直接发）。 */
const META: Record<IntentType, { label: string; placeholder: string }> = {
  new_ip: { label: '新建 IP', placeholder: '说说这个 IP 的定位，也可以直接发送' },
  new_video: { label: '开新视频', placeholder: '说说想讲什么，也可以直接发送' },
  find_topics: { label: '找选题', placeholder: '想往哪个方向找，也可以直接发送' },
  make_template: { label: '拆成模板', placeholder: '贴对标视频链接，或说说想学它哪一点' },
  use_as_reference: { label: '写稿参考', placeholder: '想参考它哪部分，也可以直接发送' },
  change_style: { label: '换风格', placeholder: '想要什么感觉，也可以直接发送' },
  set_default_style: { label: '设为默认风格', placeholder: '直接发送就行' },
  preview_style: { label: '生成预览图', placeholder: '直接发送就行' },
  assign_to_video: { label: '归到视频', placeholder: '直接发送就行' },
  continue: { label: '继续下一步', placeholder: '有要补充的就写，也可以直接发送' },
  revise: { label: '这里要改', placeholder: '说说要怎么改' },
  improve_ip: { label: '补充定位', placeholder: '想补充什么，也可以直接发送' },
};

/** 动作的显示名：runner 的表（GET /api/intents）里有就用它，没有用本地兜底。 */
export function intentLabel(type: string, labels?: Map<string, string> | null): string {
  return labels?.get(type) || META[type as IntentType]?.label || type;
}

/** GET /api/intents 的返回：[{type, label}]，名字太长（像句子）的不要，退回本地兜底。 */
export function normalizeIntentLabels(raw: unknown): Map<string, string> {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { intents?: unknown }).intents) ? (raw as { intents: unknown[] }).intents : [];
  const out = new Map<string, string>();
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const { type, label } = x as { type?: unknown; label?: unknown };
    if (typeof type === 'string' && type && typeof label === 'string' && label.trim() && label.length <= 12) out.set(type, label.trim());
  }
  return out;
}

export function intent(type: IntentType, label?: string): Intent {
  return { type, label: label || META[type].label };
}

export function intentPlaceholder(i: Pick<Intent, 'type'> | null | undefined): string | null {
  return i ? META[i.type]?.placeholder || null : null;
}

/** `user` 事件里的 intent（runner 给 {type, label}）：带名字的照名字显示；没名字时只认识的类型才显示。 */
export function normalizeIntent(raw: unknown, labels?: Map<string, string> | null): { type: string; label: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const type = typeof r.type === 'string' ? r.type : '';
  if (!type) return null;
  if (typeof r.label === 'string' && r.label) return { type, label: r.label };
  if (!labels?.has(type) && !INTENT_TYPES.includes(type as IntentType)) return null;
  return { type, label: intentLabel(type, labels) };
}

/** 一个动作：动作标签 + 相关对象的引用。 */
export interface Action {
  intent: Intent;
  refs: Ref[];
}

/** 各处按钮对应的动作。对象（资料、视频、风格、成片的秒数、选中的那句话）作为引用带上。 */
export const actions = {
  newIp: (): Action => ({ intent: intent('new_ip'), refs: [] }),
  newVideo: (): Action => ({ intent: intent('new_video'), refs: [] }),
  findTopics: (m?: Pick<Material, 'id' | 'name' | 'title'>): Action => ({ intent: intent('find_topics'), refs: m ? [refOf.knowledge(m)] : [] }),
  makeTemplate: (m?: Pick<Material, 'id' | 'name' | 'title'>): Action => ({ intent: intent('make_template'), refs: m ? [refOf.knowledge(m)] : [] }),
  useAsReference: (m: Pick<Material, 'id' | 'name' | 'title'>): Action => ({ intent: intent('use_as_reference'), refs: [refOf.knowledge(m)] }),
  assignToVideo: (m: Pick<Material, 'id' | 'name' | 'title'>, c: Pick<ContentItem, 'id' | 'title'>): Action => ({ intent: intent('assign_to_video'), refs: [refOf.knowledge(m), refOf.content(c)] }),
  changeStyle: (s?: Pick<StyleRecord, 'id' | 'name'>): Action => ({ intent: intent('change_style'), refs: s ? [refOf.style(s)] : [] }),
  pickStyle: (): Action => ({ intent: intent('change_style'), refs: [] }),
  setDefaultStyle: (s: Pick<StyleRecord, 'id' | 'name'>, ip?: Pick<IpRecord, 'id' | 'name'> | null): Action => ({ intent: intent('set_default_style'), refs: ip ? [refOf.style(s), refOf.ip(ip)] : [refOf.style(s)] }),
  previewStyle: (s: Pick<StyleRecord, 'id' | 'name'>): Action => ({ intent: intent('preview_style'), refs: [refOf.style(s)] }),
  continueVideo: (): Action => ({ intent: intent('continue'), refs: [] }),
  improveIp: (ip: Pick<IpRecord, 'id' | 'name'>): Action => ({ intent: intent('improve_ip'), refs: [refOf.ip(ip)] }),
  /** 口播稿里点一句：修改动作 + 这一句的引用 */
  reviseSentence: (scriptPath: string, sentence: string): Action => ({ intent: intent('revise'), refs: [refOf.quote(scriptPath, '口播稿', sentence)] }),
  /** 成片上“这里要改”：带这一版和当前秒数 */
  reviseAt: (videoPath: string, version: string | null | undefined, atMs: number): Action => ({
    intent: intent('revise'),
    refs: [refOf.media(videoPath, version ? `成片 v${String(version).replace(/^v/i, '').padStart(3, '0')}` : '成片', Math.max(1, Math.round(atMs)))],
  }),
};
