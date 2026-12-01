import { useRef, type ReactNode } from 'react';
import { useData } from '../state/data.tsx';

/** 上传按钮：传到哪个归属（scope），显示在哪（tag：对话框标签或知识库页）；replaces：补传“需要上传”的那条知识库条目。 */
export function UploadButton({ scope, tag, className, children, replaces, accept }: { scope: string; tag: string; className?: string; children: ReactNode; replaces?: string; accept?: string }) {
  const { uploads } = useData();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className || 'btn sm'} onClick={() => input.current?.click()}>
        {children}
      </button>
      <input
        ref={input}
        type="file"
        multiple={!replaces}
        accept={accept}
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) uploads.add(files, scope, tag, replaces ? { replaces } : undefined);
        }}
      />
    </>
  );
}
