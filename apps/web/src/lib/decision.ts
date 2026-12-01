import type { DecisionEvent, DecisionOption, SessionEvent } from '../api/types.ts';

/**
 * 决策卡发出的用户原话，和原来的本机网页工作台一致：
 * 点选项发“选择：<选项>”，填了补充再接“。补充：<补充>”；只填补充就只发补充。
 */
export function decisionReply(option: DecisionOption | null, extra: string): string | null {
  const more = extra.trim();
  if (option) return `选择：${option.label}${more ? `。补充：${more}` : ''}`;
  return more || null;
}

/**
 * 每张卡的回复：卡之后的第一条用户消息。
 * 一轮在跑时不能发新消息（409），所以卡之后的第一条用户消息一定是在回应这张卡（或客户另说了别的，也算回过了）。
 */
export function decisionAnswers(events: SessionEvent[]): Map<number, string> {
  const answers = new Map<number, string>();
  let open: number[] = [];
  for (const e of events) {
    if (e.kind === 'decision') open.push(e.seq);
    else if (e.kind === 'user' && open.length) {
      for (const seq of open) answers.set(seq, e.text);
      open = [];
    }
  }
  return answers;
}

/** 从回复原话里认出选的是哪个选项（没认出来返回 null，比如客户直接打字回复）。 */
export function chosenOption(d: Pick<DecisionEvent, 'options'>, answer: string | null | undefined): string | null {
  if (!answer) return null;
  const m = /^选择：(.+?)(?:。补充：[\s\S]*)?$/.exec(answer.trim());
  if (!m) return null;
  const picked = m[1].trim();
  const hit = d.options.find((o) => o.label === picked) || d.options.find((o) => picked.split('、').includes(o.label));
  return hit ? hit.id : null;
}
