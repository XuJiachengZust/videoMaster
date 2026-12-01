import { useCallback, useRef, useState } from 'react';
import { uploadFile, type UploadHandle } from '../api/upload.ts';
import type { Material } from '../api/types.ts';

export interface UploadItem {
  key: string;
  /** 属于哪个输入框（'workbench'、视频编号）或页面（'library'），各自只显示自己的 */
  tag: string;
  name: string;
  size: number;
  loaded: number;
  status: 'uploading' | 'done' | 'error';
  material?: Material;
  error?: string;
  /** 不是这次上传的，是从知识库里挑来随消息带上的已有素材 */
  existing?: boolean;
  /** 补传给哪条“需要上传”的知识库条目 */
  replaces?: string;
}

let counter = 0;

/** 上传和附件标签：上传中带进度，传完的随下一条消息作为 attachments 发出。全应用一份，换页面不丢。 */
export function useUploads(onUploaded?: () => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const handles = useRef(new Map<string, UploadHandle>());
  const doneRef = useRef(onUploaded);
  doneRef.current = onUploaded;

  const patch = useCallback((key: string, p: Partial<UploadItem>) => {
    setItems((list) => list.map((u) => (u.key === key ? { ...u, ...p } : u)));
  }, []);

  /** scope 是素材归属（_inbox 或视频编号），tag 决定显示在哪；replaces 把文件挂到“需要上传”的知识库条目上（只取第一个文件）。 */
  const add = useCallback(
    (files: File[], scope: string, tag: string, opts?: { replaces?: string }) => {
      for (const file of opts?.replaces ? files.slice(0, 1) : files) {
        const key = `u${++counter}`;
        setItems((list) => [...list, { key, tag, name: file.name, size: file.size, loaded: 0, status: 'uploading', ...(opts?.replaces ? { replaces: opts.replaces } : {}) }]);
        let last = 0;
        const handle = uploadFile(file, scope, (loaded) => {
          const now = performance.now();
          if (now - last < 120 && loaded < file.size) return;
          last = now;
          patch(key, { loaded });
        }, opts?.replaces);
        handles.current.set(key, handle);
        handle.promise.then(
          (material) => {
            handles.current.delete(key);
            patch(key, { status: 'done', loaded: file.size, material });
            doneRef.current?.();
          },
          (err: Error) => {
            handles.current.delete(key);
            patch(key, { status: 'error', error: err.message });
          },
        );
      }
    },
    [patch],
  );

  /** 把一份已有素材挂到某个输入框上（比如“从这份资料找选题”）。 */
  const attach = useCallback((material: Material, tag: string) => {
    setItems((list) =>
      list.some((u) => u.tag === tag && u.material?.id === material.id)
        ? list
        : [...list, { key: `u${++counter}`, tag, name: material.name, size: material.size, loaded: material.size, status: 'done', material, existing: true }],
    );
  }, []);

  const remove = useCallback((key: string) => {
    handles.current.get(key)?.abort();
    handles.current.delete(key);
    setItems((list) => list.filter((u) => u.key !== key));
  }, []);

  /** 发出消息后把已带上的素材从输入区拿掉；知识库页上传完的也用它收起。 */
  const consume = useCallback((keys: string[]) => {
    setItems((list) => list.filter((u) => !keys.includes(u.key)));
  }, []);

  return { items, add, attach, remove, consume };
}

export type Uploads = ReturnType<typeof useUploads>;
