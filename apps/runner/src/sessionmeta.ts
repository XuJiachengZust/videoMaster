// 会话的标题和归属视频（docs/mvp.md“新增和改动的接口”）。
// 标题：第一句话里第一行有字的，去掉文件路径和链接；什么都不剩时用动作名，再不行写“上传了 N 个文件”。
// 归属：没带 contentId 开始的会话，看数字员工真的动过哪条视频——建、改记录、发起决策、改它名下的文件；只是提到编号不算。
// 动过的都算进会话的 videos（几条视频下都列出这个对话）；主绑定见 sessions.ts 的 bindTarget。
import type { RunnerEvent } from './events.ts';
import { clip } from './util.ts';

const URL_RE = /https?:\/\/[^\s，。；、）)”"]+/g;
// 工作区里的相对路径（data/、operations/ 这类开头）和本机的绝对路径
const PATH_RE = /(?:~|\.{1,2})?\/?(?:data|operations|\.video-core|\.agents|templates)\/[^\s，。；;、）)”"]*|\/(?:Users|home|workspace|tmp|var|private)\/[^\s，。；;、）)”"]*/g;
const EDGE = /^[\s，。、：:；;,.!?！？]+|[\s，。、：:；;,.!?！？]+$/g;

/** 去掉文件路径和链接，剩下的话。 */
export function stripPaths(text: string): string {
  return text.replace(URL_RE, ' ').replace(PATH_RE, ' ').replace(/\s+/g, ' ').replace(EDGE, '');
}

/** 文字里有没有文件路径或链接（旧标题要不要重起）。 */
export function hasPathOrLink(text: string): boolean {
  return new RegExp(URL_RE.source).test(text) || new RegExp(PATH_RE.source).test(text);
}

/** 新会话的标题；返回空字符串表示这一句起不了标题，等下一句。 */
export function sessionTitle(input: { text: string; intent?: { label?: string } | null; attachments?: unknown[] }): string {
  for (const line of input.text.split('\n')) {
    const clean = stripPaths(line);
    if (clean) return clip(clean, 40);
  }
  if (input.intent?.label) return input.intent.label;
  if (input.attachments?.length) return `上传了 ${input.attachments.length} 个文件`;
  return '';
}

const CNT = /CNT-\d{4,}/g;
// Bash 摘要（“$ <命令>”）里改了某条视频记录的命令
const BASH_TOUCH = [/\bvc\s+content\s+set\s+(CNT-\d{4,})/g, /\bvc\s+decide\s+open\b[^\n;&|]*?--content[\s=]+(CNT-\d{4,})/g];
// Edit／Write 摘要（“修改 <路径>”）：改了这条视频名下的文件
const FILE_TOUCH = /^修改 (?:operations\/contents|data\/media)\/(CNT-\d{4,})\//;

/**
 * 数字员工这一路真的动过的视频：`vc content add` 建出来的、`vc content set`、`vc decide open --content`、
 * 改了 operations/contents/<CNT>/ 或 data/media/<CNT>/ 下的文件。协作员工的操作也算。
 */
export function workedOn(events: RunnerEvent[]): string[] {
  return touches(events).worked;
}

/** 动过的视频（worked，含建出来的）和这一路 `vc content add` 建出来的（created）。 */
export function touches(events: RunnerEvent[]): { worked: string[]; created: string[] } {
  const out = new Set<string>();
  const created = new Set<string>();
  const adds = new Set<string>();
  const scan = (summary: string, toolUseId?: string) => {
    if (summary.startsWith('$ ')) {
      for (const re of BASH_TOUCH) for (const m of summary.matchAll(re)) out.add(m[1]);
      if (toolUseId && /\bvc\s+content\s+add\b/.test(summary)) adds.add(toolUseId);
    }
    const f = FILE_TOUCH.exec(summary);
    if (f) out.add(f[1]);
  };
  for (const e of events) {
    if (e.kind === 'tool') scan(e.summary, e.toolUseId);
    else if (e.kind === 'agent_activity') scan(e.text);
    else if (e.kind === 'tool_result' && !e.isError && adds.has(e.toolUseId)) {
      for (const m of e.summary.matchAll(CNT)) {
        out.add(m[0]);
        created.add(m[0]);
      }
    }
  }
  return { worked: [...out], created: [...created] };
}
