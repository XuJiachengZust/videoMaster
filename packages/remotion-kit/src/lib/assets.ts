// 素材类型和地址。props 里的路径都相对 --assets 目录；渲染时 vc-render 起一个本地文件服务，
// 把地址前缀放进 assetsBaseUrl；Studio 预览时不给前缀，改用 staticFile（--public-dir 指向素材目录）。

export type AssetKind = 'image' | 'video' | 'audio';

const IMAGE = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp', 'svg']);
const VIDEO = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv']);
const AUDIO = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'flac']);

export const extensionOf = (path: string): string => {
  const name = path.split(/[\\/]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

export const assetKind = (path: string): AssetKind | null => {
  const ext = extensionOf(path);
  if (IMAGE.has(ext)) return 'image';
  if (VIDEO.has(ext)) return 'video';
  if (AUDIO.has(ext)) return 'audio';
  return null;
};

export const encodeRelPath = (relPath: string): string =>
  relPath
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .map(encodeURIComponent)
    .join('/');

export const joinAssetUrl = (baseUrl: string, relPath: string): string =>
  baseUrl.replace(/\/+$/, '') + '/' + encodeRelPath(normalizeRelPath(relPath) ?? relPath);

// 规整相对路径（去掉 . 和多余的 /，处理 ..）；绝对路径、跑出素材目录的路径返回 null
export const normalizeRelPath = (relPath: string): string | null => {
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath)) return null;
  const parts: string[] = [];
  for (const part of relPath.split(/[\\/]/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
};
