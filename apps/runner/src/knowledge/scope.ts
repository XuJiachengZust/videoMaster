// 资料的归属视频（scope）：_inbox 或库里有的内容编号。vc knowledge add --scope 和 vc knowledge set --scope 共用。
// 改归属只改记录，文件不搬（上传的文件还在原来的 uploads/ 下，链接导入的还在 data/media/_knowledge/<编号>/）。
import { getContent } from '../db/archive.ts';
import { VcError, type Db } from '../db/db.ts';
import { getMaterial, setMaterialScope } from '../db/records.ts';
import { INBOX, SCOPE, type Material } from '../material.ts';

/** 校验归属：空或 _inbox 返回 _inbox；要是内容编号、库里有。 */
export function checkScope(db: Db, scope: string | null | undefined): string {
  const s = scope?.trim();
  if (!s || s === INBOX) return INBOX;
  if (!SCOPE.test(s)) throw new VcError('--scope 只能是 _inbox 或 CNT-XXXX 这样的内容编号');
  if (s.startsWith('CNT-') && !getContent(db, s)) throw new VcError(`没有 ${s} 这条内容`);
  return s;
}

/** 改一条资料的归属。正在处理的不改（处理完会整条写回，改了也会被盖掉）。返回改后的记录。 */
export function setKnowledgeScope(db: Db, id: string, scope: string): Material {
  const target = checkScope(db, scope);
  return db.tx(() => {
    const m = getMaterial(db, id);
    if (!m) throw new VcError(`没有 ${id} 这条资料（vc knowledge list 看有哪些）`);
    if (m.status === 'processing') throw new VcError(`${id} 正在处理，等处理完再改归属`);
    if (m.scope !== target) setMaterialScope(db, id, target);
    return getMaterial(db, id)!;
  });
}
