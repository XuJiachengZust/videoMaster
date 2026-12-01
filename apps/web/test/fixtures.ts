import type { SessionEvent } from '../src/api/types.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** 按顺序编 seq 和 ts，测试里只写 kind 和字段。 */
export function build(list: DistributiveOmit<SessionEvent, 'seq' | 'ts'>[]): SessionEvent[] {
  const t0 = Date.parse('2026-10-27T10:00:00+08:00');
  return list.map((e, i) => ({ ...e, seq: i + 1, ts: new Date(t0 + i * 1000).toISOString() }) as SessionEvent);
}

/** 两轮完整对话 + 第三轮正在跑。 */
export function sample(): SessionEvent[] {
  return build([
    /* 1 */ { kind: 'user', text: '帮我找选题', mode: 'boss', source: 'web', attachments: [] },
    /* 2 */ { kind: 'status', text: '正在了解你的行业' },
    /* 3 */ { kind: 'tool', toolUseId: 't1', name: 'WebSearch', summary: '搜索：售后' },
    /* 4 */ { kind: 'tool_result', toolUseId: 't1', isError: false, summary: '找到 18 条' },
    /* 5 */ { kind: 'assistant', text: '先看看同行在讲什么。' },
    /* 6 */ { kind: 'agent', id: 'a1', status: 'running', name: '选题调研' },
    /* 7 */ { kind: 'agent_activity', agentId: 'a1', text: '整理 3 个方向' },
    /* 8 */ { kind: 'agent', id: 'a1', status: 'done', name: '选题调研', summary: '给出 3 个方向' },
    /* 9 */ { kind: 'assistant', text: '三个方向如下。' },
    /* 10 */ {
      kind: 'decision',
      id: 'd1',
      title: '选个主题',
      question: '讲哪个？',
      options: [
        { id: 'a', label: '售后是护城河', detail: '案例' },
        { id: 'b', label: '三个采购误区' },
      ],
      allowText: true,
    },
    /* 11 */ { kind: 'turn_end', ok: true, costUsd: 0.2, durationMs: 30000, lastAssistantSeq: 9, denials: [] },
    /* 12 */ { kind: 'user', text: '选择：售后是护城河', mode: 'boss', source: 'web', attachments: [] },
    /* 13 */ { kind: 'status', text: '正在写口播稿' },
    /* 14 */ { kind: 'assistant', text: '口播稿写好了。' },
    /* 15 */ { kind: 'system', text: '检查未通过：缺少标题' },
    /* 16 */ { kind: 'assistant', text: '补上标题了，口播稿在 operations/contents/CNT-0001/口播稿.md。' },
    /* 17 */ { kind: 'turn_end', ok: true, costUsd: null, durationMs: 40000, lastAssistantSeq: 16, denials: ['Bash: rm -rf data'] },
    /* 18 */ { kind: 'user', text: '确认脚本', mode: 'boss', source: 'web', attachments: [{ id: 'm1', name: '口播.mp4', path: 'data/media/_inbox/uploads/1-口播.mp4' }] },
    /* 19 */ { kind: 'status', text: '正在记录确认' },
    /* 20 */ { kind: 'tool', toolUseId: 't2', name: 'Bash', summary: 'ops.py confirm' },
    /* 21 */ { kind: 'assistant', text: '记下了，正在写录制指引' },
    /* 22 */ { kind: 'error', text: '写文件失败' },
  ]);
}
