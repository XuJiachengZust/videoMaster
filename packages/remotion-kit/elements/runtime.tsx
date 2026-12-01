// 元件共用的零件：素材地址、读素材尺寸和 JSON、元件自己的时长、可点选的根节点、定义元件（Interactive.withSchema）。
import {ALL_FORMATS, Input, UrlSource} from 'mediabunny';
import type React from 'react';
import {forwardRef, useContext, useEffect, useState} from 'react';
import {Interactive, Internals, staticFile, useDelayRender, type InteractivitySchema} from 'remotion';
import {encodeRelPath, normalizeRelPath} from '../src/lib/assets.ts';
import {LAYOUT} from '../src/layout.ts';
import {FONT_IDS, elementEntry} from './catalog.ts';

// ---------- 素材地址 ----------

const env = (key: string): string | undefined => {
  try {
    return typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  } catch {
    return undefined;
  }
};

// 场景里的素材路径相对工程目录（assets/x.png、../edit/cut/a-roll.mp4），不能跑出这条视频的目录 data/media/<CNT>/。
// vc-studio 起 Studio、出帧、出片时在本机起一个只读的素材服务（根是 data/media/<CNT>/），地址放在 REMOTION_VC_ASSETS；
// 素材不进 bundle。public/ 下的文件照旧用 staticFile()（老工程）。
export const contentRelPath = (src: string, projectDir = env('REMOTION_VC_STUDIO_DIR') || 'studio'): string | null =>
  normalizeRelPath(`${projectDir}/${src}`);

export const assetUrl = (src: string): string => {
  if (/^(data:|blob:)/.test(src)) return src;
  const base = env('REMOTION_VC_ASSETS');
  const rel = contentRelPath(src);
  if (rel === null) throw new Error(`素材路径要相对工程目录，不能跑出这条视频的目录：${src}`);
  if (!base) {
    // 不是 vc-studio 起的（比如直接 remotion studio）：只能读 public/
    return staticFile(src.replace(/^public\//, ''));
  }
  return `${base.replace(/\/+$/, '')}/${encodeRelPath(rel)}`;
};

// ---------- 异步读素材（等读完再出帧） ----------

const cache = new Map<string, Promise<unknown>>();
const settled = new Map<string, unknown>();

const once = <T,>(key: string, load: () => Promise<T>): Promise<T> => {
  let promise = cache.get(key) as Promise<T> | undefined;
  if (!promise) {
    promise = load().then((value) => {
      settled.set(key, value);
      return value;
    });
    promise.catch(() => cache.delete(key));
    cache.set(key, promise);
  }
  return promise;
};

export const useAsync = <T,>(key: string | null, load: () => Promise<T>, label: string): T | null => {
  const [value, setValue] = useState<T | null>(() => (key && settled.has(key) ? (settled.get(key) as T) : null));
  const {delayRender, continueRender, cancelRender} = useDelayRender();
  useEffect(() => {
    if (!key) return;
    if (settled.has(key)) {
      setValue(settled.get(key) as T);
      return;
    }
    const handle = delayRender(label);
    let live = true;
    once(key, load).then(
      (result) => {
        if (live) setValue(result);
        continueRender(handle);
      },
      (error: unknown) => cancelRender(error instanceof Error ? error : new Error(String(error))),
    );
    return () => {
      live = false;
    };
    // load 跟着 key 变，不单独列
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key && settled.has(key) ? (settled.get(key) as T) : value;
};

export type MediaInfo = {width: number; height: number; durationMs: number};

const probeVideo = async (url: string): Promise<MediaInfo> => {
  const input = new Input({formats: ALL_FORMATS, source: new UrlSource(url)});
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('没有画面轨');
    return {width: track.displayWidth, height: track.displayHeight, durationMs: (await input.computeDuration()) * 1000};
  } catch (error) {
    throw new Error(`读不了视频 ${decodeURI(url)}：${(error as Error).message}`);
  } finally {
    input.dispose();
  }
};

const probeImage = (url: string) =>
  new Promise<MediaInfo>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve({width: img.naturalWidth, height: img.naturalHeight, durationMs: 0});
    img.onerror = () => reject(new Error(`读不了图片 ${decodeURI(url)}`));
    img.src = url;
  });

// 图片或视频的尺寸（视频顺便给时长）；没读完时返回 null，元件先不画
export const useMediaInfo = (url: string | null, kind: 'image' | 'video'): MediaInfo | null =>
  useAsync(url ? `${kind}:${url}` : null, () => (kind === 'video' ? probeVideo(url!) : probeImage(url!)), `读素材 ${url}`);

export const useJson = <T,>(url: string, parse: (json: unknown) => T): T | null =>
  useAsync(
    `json:${url}`,
    async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`读不了 ${decodeURI(url)}：HTTP ${response.status}`);
      return parse(await response.json());
    },
    `读 ${url}`,
  );

// ---------- 元件自己的时长 ----------

// 元件包在自己的 Sequence 里（Interactive.withSchema 的 wrapInSequence），时长就是调用处的 durationInFrames
export const useOwnDuration = (): number => {
  const sequence = useContext(Internals.SequenceContext);
  return sequence ? Math.round(sequence.durationInFrames) : 1;
};

// ---------- 可点选的根节点 ----------

export type Box = {left: number; top: number; width: number; height: number};

export const FULL: Box = {left: 0, top: 0, width: LAYOUT.width, height: LAYOUT.height};

// 铺满画面（不用 AbsoluteFill：它在 Studio 时间线上会多出一行）
export const FILL: React.CSSProperties = {position: 'absolute', left: 0, top: 0, width: '100%', height: '100%'};

// 元件的根节点：占元件画面的那块（Studio 的选中框、拖动、缩放、旋转都按它），里面垫一层整张画布大小的容器，
// 让底座图层照原来的整画布坐标画。style 是调用处 style 去掉覆盖主题的几项之后剩下的（位移、缩放、旋转、不透明度……）。
export const ElementRoot = forwardRef<HTMLDivElement, {box: Box; style?: React.CSSProperties; children: React.ReactNode}>(
  ({box, style, children}, ref) => (
    <div ref={ref} style={{position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height, ...style}}>
      <div style={{position: 'absolute', left: -box.left, top: -box.top, width: LAYOUT.width, height: LAYOUT.height}}>{children}</div>
    </div>
  ),
);
ElementRoot.displayName = 'ElementRoot';

// ---------- 定义元件 ----------

declare global {
  // 元件名 → 中文名，给 Studio 桥接拼“<Card> 字卡”这样的标签
  var __vcElementKinds: Record<string, string> | undefined;
}

// 元件名 → schema（vc-studio elements 列属性用）
export const ELEMENT_SCHEMAS: Record<string, InteractivitySchema> = {};

// 每个元件：componentName 是 "<名字>"，中文名和说明在 catalog.ts 登记（Studio 时间线上没写 name 时显示 componentName）。
// wrapInSequence：调用处直接写 name、from、durationInFrames；Studio 再加上位移、缩放、旋转、不透明度、裁切几项。
// Component 要把 ref 挂到自己画的那块（选中框、拖动按它），把 style 里剩下的几项（位移、缩放……）给同一个节点。
export const defineElement = <Props extends object>(options: {
  name: string;
  schema: InteractivitySchema;
  Component: React.ForwardRefExoticComponent<Props & React.RefAttributes<HTMLDivElement>>;
}) => {
  const componentName = `<${options.name}>`;
  const entry = elementEntry(options.name);
  ELEMENT_SCHEMAS[options.name] = options.schema;
  if (typeof globalThis !== 'undefined') {
    globalThis.__vcElementKinds ??= {};
    globalThis.__vcElementKinds[componentName] = entry?.kind ?? options.name;
  }
  options.Component.displayName = `${options.name}Inner`;
  const make = Interactive.withSchema as unknown as (opts: {
    Component: unknown;
    componentName: string;
    schema: InteractivitySchema;
    wrapInSequence: true;
  }) => React.FC<
    Omit<Props, 'style'> & {
      style?: React.CSSProperties;
      name?: string;
      from?: number;
      durationInFrames?: number;
      premountFor?: number;
      hidden?: boolean;
      showInTimeline?: boolean;
    }
  >;
  return make({Component: options.Component, componentName, schema: options.schema, wrapInSequence: true});
};

// ---------- 常用的 schema 字段 ----------

export const textField = (description: string, value = '') => ({type: 'string', default: value, description}) as const;

export const numberField = (description: string, value: number | undefined, range: {min?: number; max?: number; step?: number} = {}) =>
  ({type: 'number', default: value, description, hiddenFromList: false, step: range.step ?? 1, ...range}) as const;

export const booleanField = (description: string, value = false) => ({type: 'boolean', default: value, description}) as const;

export const enumField = <T extends string>(description: string, values: readonly T[], value: T) =>
  ({
    type: 'enum',
    default: value,
    description,
    variants: Object.fromEntries(values.map((v) => [v, {}])) as Record<T, Record<string, never>>,
  }) as const;

// 调用处 style 里的覆盖项：字体（字体库编号，theme 表示跟主题）、字号、颜色、底色。缺省都是跟主题
export const overrideSchema = (keys: {font?: string; size?: string; color?: string; background?: string}) => ({
  ...(keys.font ? {'style.fontFamily': enumField(`${keys.font}（字体库编号；theme 跟主题）`, ['theme', ...FONT_IDS], 'theme')} : {}),
  ...(keys.size ? {'style.fontSize': numberField(`${keys.size}（像素；空着跟主题）`, undefined, {min: 12, max: 320})} : {}),
  ...(keys.color ? {'style.color': {type: 'color', default: undefined, description: `${keys.color}（空着跟主题）`} as const} : {}),
  ...(keys.background ? {'style.backgroundColor': {type: 'color', default: undefined, description: `${keys.background}（空着跟主题）`} as const} : {}),
});
