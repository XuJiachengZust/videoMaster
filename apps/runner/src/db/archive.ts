// 档案：IP、账号、内容。长文是文件（IP 定位说明、内容目录），库里只存路径。
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { isoTime } from '../util.ts';
import { allocateId, VcError, type Db } from './db.ts';
import { abs, workspaceRel } from './paths.ts';
import { CONTENT_MODES, PLATFORMS, STAGES, STATUSES } from './schema.ts';
import { checkStyleId } from './styles.ts';

export type Platform = (typeof PLATFORMS)[number];
export type Stage = (typeof STAGES)[number];
export type Status = (typeof STATUSES)[number];
export type ContentMode = (typeof CONTENT_MODES)[number];

export type Ip = {
  id: string;
  name: string;
  doc: string | null;
  /** 默认动画风格（内置编号或 STY-XXXX），没选为 null。 */
  style: string | null;
  createdAt: string;
  updatedAt: string;
};
export type Account = {
  id: string;
  /** 所属 IP 编号。 */
  ip: string;
  platform: Platform;
  handle: string;
  url: string | null;
  createdAt: string;
  updatedAt: string;
};
export type Content = {
  id: string;
  title: string;
  stage: Stage;
  status: Status;
  next: string | null;
  /** 所属 IP 编号。 */
  ip: string | null;
  /** 账号编号。 */
  account: string | null;
  platform: Platform | null;
  /** 这条视频指定的动画风格，没指定为 null（用 IP 的默认）。 */
  style: string | null;
  /** 出片方式：fast 快速模式（vc-render，缺省）、expert 专家模式（data/media/<CNT>/studio/ 工程，vc-studio）。 */
  mode: ContentMode;
  /** 成果目录 operations/contents/<CNT>。 */
  dir: string;
  createdAt: string;
  updatedAt: string;
};

type R = Record<string, any>;

const ipOf = (r: R): Ip => ({ id: r.id, name: r.name, doc: r.doc ?? null, style: r.style ?? null, createdAt: r.created_at, updatedAt: r.updated_at });
const accountOf = (r: R): Account => ({
  id: r.id,
  ip: r.ip_id,
  platform: r.platform,
  handle: r.handle,
  url: r.url ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const contentOf = (r: R): Content => ({
  id: r.id,
  title: r.title,
  stage: r.stage,
  status: r.status,
  next: r.next ?? null,
  ip: r.ip_id ?? null,
  account: r.account_id ?? null,
  platform: r.platform ?? null,
  style: r.style ?? null,
  mode: r.mode ?? 'fast',
  dir: r.dir,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function checkPlatform(value: string): Platform {
  if (!(PLATFORMS as readonly string[]).includes(value)) throw new VcError(`平台只能是 ${PLATFORMS.join('、')}：${value}`);
  return value as Platform;
}

function nonEmpty(value: string | undefined, what: string): string {
  const v = (value ?? '').trim();
  if (!v) throw new VcError(`缺少${what}`);
  return v;
}

// ---------- IP ----------

export function ipDocPath(id: string): string {
  return `operations/ips/${id}.md`;
}

/** 登记 IP。没给 --doc 时定位说明记为 operations/ips/<IP>.md（文件由 agent 之后写）。 */
export function addIp(db: Db, workspace: string, input: { name: string; doc?: string; cwd: string }): { ip: Ip; warnings: string[] } {
  const name = nonEmpty(input.name, ' --name');
  const given = input.doc ? workspaceRel(workspace, input.doc, input.cwd, '定位说明') : null;
  const warnings: string[] = [];
  if (given && !existsSync(abs(workspace, given))) warnings.push(`定位说明还不存在：${given}`);
  const now = isoTime();
  const ip = db.tx(() => {
    const id = allocateId(db, 'IP', 'ip');
    const doc = given ?? ipDocPath(id);
    db.run('INSERT INTO ip (id, name, doc, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, name, doc, now, now);
    return getIp(db, id)!;
  });
  return { ip, warnings };
}

/** 改 IP 的名字、定位说明路径或默认风格（--style "" 清空）。 */
export function setIp(db: Db, workspace: string, id: string, patch: { name?: string; doc?: string; style?: string; cwd: string }): { ip: Ip; warnings: string[] } {
  const sets: string[] = [];
  const params: (string | null)[] = [];
  const warnings: string[] = [];
  if (patch.name !== undefined) {
    sets.push('name = ?');
    params.push(nonEmpty(patch.name, '名字'));
  }
  if (patch.doc !== undefined) {
    const doc = workspaceRel(workspace, patch.doc, patch.cwd, '定位说明');
    if (!existsSync(abs(workspace, doc))) warnings.push(`定位说明还不存在：${doc}`);
    sets.push('doc = ?');
    params.push(doc);
  }
  if (patch.style === undefined && !sets.length) throw new VcError('没有要改的（--name、--doc、--style）');
  const ip = db.tx(() => {
    mustIp(db, id);
    if (patch.style !== undefined) {
      sets.push('style = ?');
      params.push(checkStyleId(db, patch.style));
    }
    db.run(`UPDATE ip SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, ...params, isoTime(), id);
    return getIp(db, id)!;
  });
  return { ip, warnings };
}

export function getIp(db: Db, id: string): Ip | null {
  const r = db.get<R>('SELECT * FROM ip WHERE id = ?', id);
  return r ? ipOf(r) : null;
}

export function mustIp(db: Db, id: string): Ip {
  const ip = getIp(db, id);
  if (!ip) throw new VcError(`没有 ${id} 这个 IP`);
  return ip;
}

export function listIps(db: Db): Ip[] {
  return db.all<R>('SELECT * FROM ip ORDER BY id').map(ipOf);
}

// ---------- 账号 ----------

export function addAccount(db: Db, input: { ip: string; platform: string; handle: string; url?: string }): Account {
  const ipId = nonEmpty(input.ip, ' --ip');
  const platform = checkPlatform(nonEmpty(input.platform, ' --platform'));
  const handle = nonEmpty(input.handle, ' --handle');
  const url = input.url?.trim() || null;
  const now = isoTime();
  return db.tx(() => {
    mustIp(db, ipId);
    const id = allocateId(db, 'ACC', 'account');
    db.run(
      'INSERT INTO account (id, ip_id, platform, handle, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      ipId,
      platform,
      handle,
      url,
      now,
      now,
    );
    return getAccount(db, id)!;
  });
}

export function getAccount(db: Db, id: string): Account | null {
  const r = db.get<R>('SELECT * FROM account WHERE id = ?', id);
  return r ? accountOf(r) : null;
}

function mustAccount(db: Db, id: string): Account {
  const a = getAccount(db, id);
  if (!a) throw new VcError(`没有 ${id} 这个账号`);
  return a;
}

export function listAccounts(db: Db, ipId?: string | null): Account[] {
  const rows = ipId ? db.all<R>('SELECT * FROM account WHERE ip_id = ? ORDER BY id', ipId) : db.all<R>('SELECT * FROM account ORDER BY id');
  return rows.map(accountOf);
}

// ---------- 内容 ----------

export function contentDir(id: string): string {
  return `operations/contents/${id}`;
}

/** 登记一条视频内容（阶段“选题”、状态“进行中”），同时建 operations/contents/<CNT>/。 */
export function addContent(
  db: Db,
  workspace: string,
  input: { title: string; ip?: string; account?: string; platform?: string },
): Content {
  const title = nonEmpty(input.title, ' --title');
  let platform = input.platform?.trim() ? checkPlatform(input.platform.trim()) : null;
  const now = isoTime();
  const content = db.tx(() => {
    let ipId = input.ip?.trim() || null;
    const accountId = input.account?.trim() || null;
    if (ipId) mustIp(db, ipId);
    if (accountId) {
      const acc = mustAccount(db, accountId);
      if (ipId && acc.ip !== ipId) throw new VcError(`账号 ${accountId} 属于 ${acc.ip}，不是 ${ipId}`);
      ipId = acc.ip;
      platform ??= acc.platform;
    }
    const id = allocateId(db, 'CNT', 'content');
    db.run(
      'INSERT INTO content (id, title, ip_id, account_id, platform, dir, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      title,
      ipId,
      accountId,
      platform,
      contentDir(id),
      now,
      now,
    );
    return getContent(db, id)!;
  });
  mkdirSync(abs(workspace, content.dir), { recursive: true });
  return content;
}

export type ContentPatch = {
  title?: string;
  stage?: string;
  status?: string;
  next?: string;
  ip?: string;
  account?: string;
  platform?: string;
  style?: string;
  mode?: string;
};

export function checkMode(value: string): ContentMode {
  const v = value.trim();
  if (!(CONTENT_MODES as readonly string[]).includes(v)) throw new VcError(`模式只能是 fast（快速模式）或 expert（专家模式）：${value}`);
  return v as ContentMode;
}

/** 专家工程的目录（vc-studio new／adopt 建的）。 */
export const studioDir = (id: string) => `data/media/${id}/studio`;

/** 这条视频有没有专家工程（data/media/<CNT>/studio/project.json）。 */
export function hasStudioProject(workspace: string, id: string): boolean {
  return existsSync(abs(workspace, `${studioDir(id)}/project.json`));
}

/** 专家模式的视频有了专家工程就不能退回快速模式（POST /api/contents/:cnt/mode 回 409）。 */
export class ModeLockedError extends VcError {}

/**
 * 改模式前的检查（vc content set --mode、POST /api/contents/:cnt/mode 都走这里）：专家模式的视频已经有专家工程时不能改回 fast，
 * 抛 ModeLockedError。本来就是 fast 的再设 fast 不算退回，不拦。
 */
export function checkModeSwitch(workspace: string, current: Content, mode: ContentMode): void {
  if (mode === 'fast' && current.mode !== 'fast' && hasStudioProject(workspace, current.id)) {
    throw new ModeLockedError('这条视频已经在视频工作台里精修过，不能退回快速模式');
  }
}

/**
 * 改内容。--next、--ip、--account、--platform、--style 给空字符串表示清空。IP 和账号要对得上（账号属于那个 IP）。
 * 改模式先过 checkModeSwitch（有专家工程的不能退回快速模式）。
 */
export function setContent(db: Db, workspace: string, id: string, patch: ContentPatch): Content {
  const sets: string[] = [];
  const params: (string | null)[] = [];
  const set = (col: string, value: string | null) => {
    sets.push(`${col} = ?`);
    params.push(value);
  };
  if (patch.title !== undefined) set('title', nonEmpty(patch.title, '标题'));
  if (patch.stage !== undefined) {
    if (!(STAGES as readonly string[]).includes(patch.stage)) throw new VcError(`阶段只能是 ${STAGES.join('、')}：${patch.stage}`);
    set('stage', patch.stage);
  }
  if (patch.status !== undefined) {
    if (!(STATUSES as readonly string[]).includes(patch.status)) throw new VcError(`状态只能是 ${STATUSES.join('、')}：${patch.status}`);
    set('status', patch.status);
  }
  if (patch.next !== undefined) set('next', patch.next.trim() || null);
  if (patch.platform !== undefined) set('platform', patch.platform.trim() ? checkPlatform(patch.platform.trim()) : null);
  const mode = patch.mode !== undefined ? checkMode(patch.mode) : null;
  if (mode) set('mode', mode);
  return db.tx(() => {
    const current = getContent(db, id);
    if (!current) throw new VcError(`没有 ${id} 这条内容`);
    if (mode) checkModeSwitch(workspace, current, mode);
    // 改完以后的 IP 和账号
    const ipGiven = patch.ip !== undefined;
    let ipId = ipGiven ? patch.ip!.trim() || null : current.ip;
    const accountId = patch.account !== undefined ? patch.account.trim() || null : current.account;
    if (ipGiven && ipId) mustIp(db, ipId);
    if (accountId && (ipGiven || patch.account !== undefined)) {
      const acc = mustAccount(db, accountId);
      if (ipGiven && acc.ip !== ipId) throw new VcError(`账号 ${accountId} 属于 ${acc.ip}，${ipId ? `不是 ${ipId}` : '不能清空 IP'}`);
      if (!ipGiven && ipId && acc.ip !== ipId) throw new VcError(`账号 ${accountId} 属于 ${acc.ip}，${id} 属于 ${ipId}`);
      if (!ipId) ipId = acc.ip;
      if (patch.account !== undefined && patch.platform === undefined && !current.platform) set('platform', acc.platform);
    }
    if (ipId !== current.ip) set('ip_id', ipId);
    if (patch.account !== undefined) set('account_id', accountId);
    if (patch.style !== undefined) set('style', checkStyleId(db, patch.style));
    if (!sets.length && !ipGiven) throw new VcError('没有要改的（--title、--stage、--status、--next、--ip、--account、--platform、--style、--mode）');
    set('updated_at', isoTime());
    db.run(`UPDATE content SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    return getContent(db, id)!;
  });
}

export function getContent(db: Db, id: string): Content | null {
  const r = db.get<R>('SELECT * FROM content WHERE id = ?', id);
  return r ? contentOf(r) : null;
}

export function mustContent(db: Db, id: string): Content {
  const c = getContent(db, id);
  if (!c) throw new VcError(`没有 ${id} 这条内容`);
  return c;
}

export function listContents(db: Db, filter: { ip?: string | null } = {}): Content[] {
  const rows = filter.ip ? db.all<R>('SELECT * FROM content WHERE ip_id = ? ORDER BY id', filter.ip) : db.all<R>('SELECT * FROM content ORDER BY id');
  return rows.map(contentOf);
}

/** 内容目录下的文件（相对工作区），给 content show 用；最多往下看三层。 */
export function contentFiles(workspace: string, dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(abs(workspace, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue;
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (depth > 0) walk(child, depth - 1);
      } else out.push(child);
    }
  };
  walk(dir, 3);
  return out;
}
