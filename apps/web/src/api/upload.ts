// 上传：PUT /api/uploads?name=&scope=[&replaces=<编号>]，请求体是文件原始字节；用 XHR 拿上传进度。
// replaces：把这份文件挂到“需要上传”的知识库条目上（那条回到处理中，不新增条目）。
import { errorText, reportStatus } from './client.ts';
import { normalizeMaterial } from './normalize.ts';
import type { Material } from './types.ts';

export interface UploadHandle {
  promise: Promise<Material>;
  abort(): void;
}

export function uploadFile(file: File, scope: string, onProgress: (loaded: number, total: number) => void, replaces?: string): UploadHandle {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<Material>((resolve, reject) => {
    xhr.open('PUT', uploadUrl(file.name, scope, replaces));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const body = JSON.parse(xhr.responseText || '{}');
          const material = normalizeMaterial(body && (body.material || body));
          if (!material) throw new Error('bad');
          resolve(material);
        } catch {
          reject(new Error('上传完成，但没拿到素材记录'));
        }
        return;
      }
      reportStatus(xhr.status);
      let detail: string | undefined;
      try {
        detail = JSON.parse(xhr.responseText || '{}').error;
      } catch {
        /* 没有 JSON */
      }
      reject(new Error(errorText(xhr.status, detail)));
    };
    xhr.onerror = () => reject(new Error(errorText(0)));
    xhr.onabort = () => reject(new Error('已取消'));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

export function uploadUrl(name: string, scope: string, replaces?: string | null): string {
  const q = new URLSearchParams({ name, scope });
  if (replaces) q.set('replaces', replaces);
  return `/api/uploads?${q.toString()}`;
}
