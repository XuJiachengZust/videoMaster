// 链接进知识库（vc knowledge add、POST /api/knowledge）：从文案里取第一个链接，认出是平台视频还是网页文章，
// 去重（同平台同作品编号；网页按规范化后的地址），新的登记成排队的条目，由 runner 的素材队列在后台处理。
// 这里不下载、不读页面；只有短链会请求一跳拿到作品编号（去重要用，同 vc fetch 的短链解析）。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { VcError, type Db } from '../db/db.ts';
import { findMaterialByKey, insertMaterial, saveMaterial } from '../db/records.ts';
import { normalizeUrl } from '../fetch/article.ts';
import { createHttp, retryNetwork } from '../fetch/http.ts';
import { findLink, matchUrl, otherVideoSite, resolveShort } from '../fetch/links.ts';
import { customerMessage } from '../fetch/messages.ts';
import type { ArticleRef, LinkRef } from '../fetch/provider.ts';
import { PROVIDERS } from '../fetch/providers/index.ts';
import { matchArticle } from '../fetch/read.ts';
import { failed, INBOX, newMaterial, pending, type Material } from '../material.ts';
import { isoTime } from '../util.ts';
import { itemDir, keepUntil, type KnowledgeDeps } from './common.ts';
import { checkScope } from './scope.ts';

/** 认不出链接（文案里没有链接）：不建条目。 */
export class KnowledgeError extends VcError {
  readonly errorCode = 'unsupported' as const;
  readonly customerMessage: string;
  constructor(message: string, customer: string) {
    super(message);
    this.customerMessage = customer;
  }
}

export type Classified =
  | { origin: 'link'; url: string; platform: string; key: string; ref: LinkRef }
  | { origin: 'article'; url: string; platform: string; key: string; ref: ArticleRef };

/** 去重键：平台:作品编号（B 站分 P 加 _pN，和 meta.json 的 id 一致）；还没有编号（短链）时用规范化后的地址。 */
export function videoKey(ref: LinkRef): string {
  if (ref.id) return `${ref.platform}:${ref.id}${ref.part ? `_p${ref.part}` : ''}`;
  try {
    return `${ref.platform}:${normalizeUrl(new URL(ref.url))}`;
  } catch {
    return `${ref.platform}:${ref.url}`;
  }
}

/** 平台视频（含视频号和不支持的视频平台，交给导入流程给出请客户上传的话）还是网页文章。 */
export function classify(raw: string, deps: KnowledgeDeps = {}): Classified | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const ref = matchUrl(raw, deps.providers ?? PROVIDERS);
  if (ref.platform !== 'other' || otherVideoSite(u)) return { origin: 'link', url: raw, platform: ref.platform, key: videoKey(ref), ref };
  const article = matchArticle(raw, deps.articles);
  if (!article) return null;
  return { origin: 'article', url: raw, platform: article.ref.site, key: `${article.ref.site}:${article.ref.key}`, ref: article.ref };
}

export type AddInput = { text: string; scope?: string | null; refetch?: boolean; env: NodeJS.ProcessEnv };
export type AddResult = {
  item: Material;
  /** 新建的条目。 */
  created: boolean;
  /** 已有的条目重新排进了队列（之前失败了，或要重新导入视频）。 */
  requeued: boolean;
  /** 给人看的说明（已有、正在导入……）。 */
  note: string | null;
};

/** 重新排队：清掉上次的失败信息；从头导入的清掉步骤，只重新导入视频的留着之前的步骤。 */
function requeue(item: Material, job: Material['job']): Material {
  const steps = job === 'refetch' ? item.steps.filter((s) => s.name !== '重新导入') : [];
  return { ...item, status: 'queued', steps, error: null, errorCode: null, customerMessage: null, job };
}

export async function addKnowledge(db: Db, workspace: string, input: AddInput, deps: KnowledgeDeps = {}): Promise<AddResult> {
  const raw = findLink(input.text);
  if (!raw) throw new KnowledgeError('没在文案里找到链接', customerMessage('unsupported', { platform: null }));
  const given = checkScope(db, input.scope);
  const scope = given === INBOX ? null : given;
  let c = classify(raw, deps);
  if (!c) throw new KnowledgeError(`认不出这个链接：${raw}`, customerMessage('unsupported', { platform: null }));
  // 短链先解析一跳拿作品编号（去重用）；解析不成就留给导入流程（它会再解析一次，给出该给客户的话）
  if (c.origin === 'link' && c.ref.short) {
    try {
      const http = deps.http ?? (await createHttp(input.env));
      const providers = deps.providers ?? PROVIDERS;
      const ref: LinkRef = c.ref;
      const resolved = await retryNetwork(() => resolveShort(ref, http, providers));
      if (resolved.id) c = { ...c, key: videoKey(resolved) };
    } catch {
      // 留给流水线
    }
  }
  const found = c;
  const now = (deps.now ?? Date.now)();
  return db.tx((): AddResult => {
    const existing = findMaterialByKey(db, found.key);
    if (existing) {
      let item = existing;
      let requeued = false;
      let note: string | null = null;
      if (failed(item)) {
        item = requeue(item, input.refetch ? 'keep' : null);
        requeued = true;
        note = '之前没导入成，重新排进队列';
      } else if (input.refetch && item.origin === 'link') {
        if (pending(item)) note = '正在导入，导入完再重新导入视频';
        else if (item.outputs.video && existsSync(join(workspace, item.outputs.video))) {
          item = { ...item, keepUntil: keepUntil(now, input.env) };
          note = '视频还在，保留时间往后延';
        } else {
          item = requeue(item, 'refetch');
          requeued = true;
          note = '重新导入视频';
        }
      } else {
        note = '已经在知识库里';
      }
      if (scope && item.scope === INBOX) item = { ...item, scope };
      if (item !== existing) saveMaterial(db, item);
      return { item, created: false, requeued, note };
    }
    const item = insertMaterial(
      db,
      now,
      (id) =>
        newMaterial({
          id,
          name: raw,
          title: null,
          kind: found.origin === 'link' ? 'video' : 'doc',
          scope: scope ?? INBOX,
          path: itemDir(id),
          size: 0,
          status: 'queued',
          origin: found.origin,
          via: 'link',
          platform: found.platform,
          sourceUrl: raw,
          created: isoTime(now),
          job: input.refetch && found.origin === 'link' ? 'keep' : null,
        }),
      found.key,
    );
    return { item, created: true, requeued: false, note: null };
  });
}
