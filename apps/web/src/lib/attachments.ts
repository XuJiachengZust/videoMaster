import type { Attachment, Material } from '../api/types.ts';
import { basename } from './paths.ts';

/** 附件显示名：runner 给 {id, name, path}；旧数据只有素材 id 或路径时查素材列表。 */
export function attachmentInfo(ref: Attachment | string, materials: Map<string, Material>): { key: string; name: string; path: string } {
  if (ref && typeof ref === 'object') {
    const name = ref.name || (ref.path ? basename(ref.path) : ref.id || '附件');
    return { key: ref.id || ref.path || name, name, path: ref.path || '' };
  }
  const m = materials.get(ref);
  if (m) return { key: ref, name: m.name, path: m.path };
  return { key: ref, name: ref.includes('/') ? basename(ref) : ref, path: ref.includes('/') ? ref : '' };
}
