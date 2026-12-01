import { memo, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.ts';
import { renderMarkdown, splitFrontMatter } from '../lib/markdown.ts';
import { basename, dirname, fileUrl, mediaKind } from '../lib/paths.ts';

const cache = new Map<string, string>();

/** 取一个工作区文件的文本（带简单缓存；version 变了就重拉）。 */
export function useFileText(path: string | null, version = 0): { text?: string; error?: string } {
  const key = path ? `${path}#${version}` : '';
  const [state, setState] = useState<{ key: string; text?: string; error?: string }>(() => ({ key, text: path ? cache.get(path) : undefined }));
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setState((s) => (s.key === key ? s : { key, text: cache.get(path) }));
    api.text(path).then(
      (text) => {
        cache.set(path, text);
        if (alive) setState({ key, text });
      },
      (err: Error) => alive && setState({ key, error: err.message }),
    );
    return () => {
      alive = false;
    };
  }, [path, key]);
  return state.key === key ? state : { text: path ? cache.get(path) : undefined };
}

/** 直接渲染一个成果文件：Markdown 按决策页同样的规则渲染（路径变链接、成片内嵌）；图片、视频直接显示。 */
export const FileDoc = memo(function FileDoc({ path, version = 0, stripTitle, atMs }: { path: string; version?: number; stripTitle?: boolean; atMs?: number }) {
  const kind = mediaKind(path);
  const isText = !kind && /\.(md|markdown|txt|srt)$/i.test(path);
  const { text, error } = useFileText(isText ? path : null, version);
  const html = useMemo(() => {
    if (text === undefined) return '';
    let { body } = splitFrontMatter(text);
    if (stripTitle) body = body.replace(/^\s*#\s+.+\n/, '');
    return /\.(md|markdown)$/i.test(path) ? renderMarkdown(body, { base: dirname(path) }) : '';
  }, [text, path, stripTitle]);
  if (kind === 'video')
    return (
      <figure className="media media-video">
        <video
          src={fileUrl(path)}
          controls
          preload="metadata"
          playsInline
          onLoadedMetadata={(e) => {
            // 从对话里的成片引用点进来：跳到引用的那一秒
            if (atMs) e.currentTarget.currentTime = atMs / 1000;
          }}
        />
        <figcaption>
          <span title={path}>{basename(path)}</span>
          <a href={fileUrl(path)} download={basename(path)}>
            下载
          </a>
        </figcaption>
      </figure>
    );
  if (kind === 'image')
    return (
      <figure className="media media-image">
        <a href={fileUrl(path)} target="_blank" rel="noopener">
          <img src={fileUrl(path)} alt={basename(path)} loading="lazy" />
        </a>
        <figcaption>
          <span title={path}>{basename(path)}</span>
          <a href={fileUrl(path)} download={basename(path)}>
            下载
          </a>
        </figcaption>
      </figure>
    );
  if (!isText)
    return (
      <p>
        <a className="path" href={fileUrl(path)} target="_blank" rel="noopener" title={path}>
          {basename(path)}
        </a>
      </p>
    );
  if (error) return <p className="empty">{error}</p>;
  if (text === undefined) return <p className="empty">读取中…</p>;
  if (!html) return <pre className="plain">{text}</pre>;
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
});
