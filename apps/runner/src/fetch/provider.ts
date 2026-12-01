// provider 接口：一个平台一个 provider（参考 yt-dlp 的“一个平台一个解析器”）。两类：
// - 视频 Provider：认链接 → 解析出标准元数据和可下载的流（vc fetch、知识库的平台视频）；
// - 文章 ArticleProvider：认链接 → 从请求到的公开页面里提取标题、作者、发布时间和正文（知识库的网页文章）。
// 新加平台：在 providers/ 下加一个文件实现其中一个接口，在 providers/index.ts 对应的注册表里登记，带上夹具和 tests。
import type { BrowserRun } from './browser.ts';
import type { Http, Page } from './http.ts';
import type { Article, ArticleSite, ErrorCode, Extraction, FetchFail, Platform, VideoInfo } from './types.ts';
import type { YtDlp } from './ytdlp.ts';

/** 认出来的链接。 */
export type LinkRef = {
  platform: Platform;
  /** 请求用的链接（短链就是短链本身；rednote.com 这类会换成正式域名）。 */
  url: string;
  /** 作品编号；短链解析前没有。 */
  id?: string;
  /** 短链：要解析一跳才知道作品。 */
  short?: boolean;
  /** 分 P（B 站 ?p=）。 */
  part?: number;
  /** 不用联网就知道不行（图文链接、播放列表、番剧……）。 */
  reject?: { code: ErrorCode; message: string; hint?: FetchFail['hint'] };
};

/** provider 用到的外部能力，都可以注入（单元测试不连外网）。 */
export type ProviderContext = {
  http: Http;
  /** 无头浏览器打开页面、截获页面自己的请求。 */
  browser: BrowserRun;
  /** yt-dlp 后端；没装为 null。 */
  ytdlp: YtDlp | null;
  env: NodeJS.ProcessEnv;
  /** 过程记录（写到 stderr）。 */
  log: (line: string) => void;
};

/** 期望值：字面值完全一致，正则匹配，Number／String 表示“是数字／非空字符串”。 */
export type Expectation = string | number | boolean | RegExp | NumberConstructor | StringConstructor;

/** 联网测试用例（同 yt-dlp 的 _TESTS）：npm run canary 跑，只校验元数据和流地址，不下载整片。 */
export type ProviderTest = {
  name: string;
  url: string;
  expect: Partial<Record<keyof VideoInfo, Expectation>>;
  /** 这条要走代理之类的条件，没满足时 canary 跳过（写明原因）。 */
  requires?: (env: NodeJS.ProcessEnv) => string | null;
};

export interface Provider {
  readonly platform: Platform;
  /** 解析器名，同 yt-dlp（写进 meta.extractor）。 */
  readonly extractor: string;
  /** 取法（写进 meta.method）。 */
  readonly method: string;
  /** 给客户的话里用：App 名字、怎么“保存到本地”。 */
  readonly app: { name: string; save?: string };
  /** 认链接：不是这个平台的返回 null。 */
  match(url: URL): LinkRef | null;
  /** 短链跳到这里时停（平台特有的登录页、风控页），在通用判断之外。 */
  redirectStop?(url: URL): FetchFail | null;
  /** 解析：标准元数据 + 可下载的流。停下来时抛 FetchFail。 */
  extract(ref: LinkRef, ctx: ProviderContext): Promise<Extraction>;
  readonly tests: readonly ProviderTest[];
}

// ---------- 文章 ----------

/** 认出来的文章链接。 */
export type ArticleRef = {
  site: ArticleSite;
  /** 请求用的地址（去掉了分享参数）。 */
  url: string;
  /** 去重用的键（文章编号，或规范化后的地址），不含站点前缀。 */
  key: string;
  /** 文章编号（公众号 /s/<编号>）；没有为 undefined。 */
  id?: string;
};

/** 文章的联网测试用例：npm run canary 跑，只校验提取出来的字段。 */
export type ArticleTest = {
  name: string;
  url: string;
  expect: Partial<Record<keyof Article, Expectation>>;
  requires?: (env: NodeJS.ProcessEnv) => string | null;
};

export interface ArticleProvider {
  readonly site: ArticleSite;
  readonly extractor: string;
  /** 给客户的话里用：“公众号文章”“网页”。 */
  readonly label: string;
  /** 认链接：不是这个站点的返回 null。通用的网页 provider 认所有 http(s) 地址，放在注册表最后。 */
  match(url: URL): ArticleRef | null;
  /** 请求页面时带的头（固定的浏览器 UA，不换）。 */
  readonly headers: Record<string, string>;
  /** 从页面提取文章。停在登录墙、验证页、付费墙、已删除时抛 FetchFail。 */
  extract(page: Page, ref: ArticleRef): Article;
  readonly tests: readonly ArticleTest[];
}
