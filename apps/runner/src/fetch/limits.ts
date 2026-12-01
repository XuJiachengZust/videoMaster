// 链接导入的配置（都走环境变量，见 README）：每天次数（平台视频、网页文章分开算）、时长和大小上限。
export const DEFAULT_DAILY_LIMIT = 20;
export const DEFAULT_READ_DAILY_LIMIT = 50;
export const DEFAULT_MAX_DURATION = 1200;
export const DEFAULT_MAX_BYTES = 1024 ** 3;

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** 导入的是什么：平台视频（vc fetch）还是网页文章。两类各有每天的名额。 */
export type FetchKind = 'video' | 'article';

/** 每个工作区每天最多几次：平台视频 VC_FETCH_DAILY_LIMIT（缺省 20），网页文章 VC_READ_DAILY_LIMIT（缺省 50）。 */
export const dailyLimit = (env: NodeJS.ProcessEnv, kind: FetchKind = 'video') =>
  kind === 'article' ? intEnv(env, 'VC_READ_DAILY_LIMIT', DEFAULT_READ_DAILY_LIMIT) : intEnv(env, 'VC_FETCH_DAILY_LIMIT', DEFAULT_DAILY_LIMIT);
/** 最长多少秒（VC_FETCH_MAX_DURATION，缺省 1200）。 */
export const maxDuration = (env: NodeJS.ProcessEnv) => intEnv(env, 'VC_FETCH_MAX_DURATION', DEFAULT_MAX_DURATION);
/** 最大多少字节（VC_FETCH_MAX_BYTES，缺省 1 GB）。 */
export const maxBytes = (env: NodeJS.ProcessEnv) => intEnv(env, 'VC_FETCH_MAX_BYTES', DEFAULT_MAX_BYTES);
