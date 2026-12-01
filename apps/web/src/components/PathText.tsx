import { splitPaths } from '../lib/markdown.ts';
import { fileUrl, linkLabel } from '../lib/paths.ts';

/** 纯文本里的工作区路径变成链接（操作摘要、系统提示用）。 */
export function PathText({ text }: { text: string }) {
  return (
    <>
      {splitPaths(text).map((part, i) =>
        'path' in part ? (
          <a key={i} className="path" href={fileUrl(part.path)} title={part.path} target="_blank" rel="noopener">
            {linkLabel(part.path)}
          </a>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}
