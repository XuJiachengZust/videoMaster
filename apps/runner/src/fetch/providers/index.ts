// provider 注册表，两类：平台视频（PROVIDERS）和网页文章（ARTICLE_PROVIDERS）。各自按顺序认链接，第一个认的说了算；
// 通用网页 provider 认所有地址，放在文章注册表最后。新加平台在这里登记。
import type { ArticleProvider, Provider } from '../provider.ts';
import { bilibili } from './bilibili.ts';
import { douyin } from './douyin.ts';
import { web } from './web.ts';
import { wechat } from './wechat.ts';
import { xiaohongshu } from './xiaohongshu.ts';
import { youtube } from './youtube.ts';

export const PROVIDERS: readonly Provider[] = [douyin, xiaohongshu, bilibili, youtube];

export const ARTICLE_PROVIDERS: readonly ArticleProvider[] = [wechat, web];

export { bilibili, douyin, web, wechat, xiaohongshu, youtube };
