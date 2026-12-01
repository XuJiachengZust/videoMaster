// 老工程（vc-studio adopt 来的）的字体：原来用 @fontsource／lxgw-wenkai-webfont 包按字体名加载（"Noto Sans SC"、"ZCOOL KuaiLe"……），
// 专家工程不装依赖，adopt 把那几行 import 换成 loadLegacyFonts([...])：用底座字体库的文件、按老代码里的字体名注册，
// 老代码里写死的 font-family 不用改也能画对。没加载完不出帧；底座没有字体文件时退回系统字体。
import {continueRender, delayRender} from 'remotion';
import {FONT_CATALOG, kitFontUrls, type FontId} from '../src/fonts.ts';

// 老代码里的字体名 → 字体库编号
export const LEGACY_FAMILIES: Record<string, FontId> = {
  'Noto Sans SC': 'sans',
  'Source Han Sans SC': 'sans',
  'Noto Serif SC': 'serif',
  'Source Han Serif SC': 'serif',
  'LXGW WenKai': 'wenkai',
  'LXGW WenKai Screen': 'wenkai',
  'Smiley Sans': 'smiley',
  'ZCOOL KuaiLe': 'kuaile',
  'ZCOOL QingKe HuangYou': 'huangyou',
  'ZCOOL XiaoWei': 'xiaowei',
  'Ma Shan Zheng': 'mashan',
};

const started = new Set<string>();

export const loadLegacyFonts = (families: readonly string[]) => {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  const todo = families.filter((family) => !started.has(family) && LEGACY_FAMILIES[family]);
  if (!todo.length) return;
  const handle = delayRender(`加载字体库（${todo.join('、')}）`);
  Promise.all(
    todo.map(async (family) => {
      started.add(family);
      const info = FONT_CATALOG[LEGACY_FAMILIES[family]!];
      const url = kitFontUrls()[info.file];
      if (!url) return;
      try {
        const face = await new FontFace(family, `url("${url}")`, {weight: info.weight, style: 'normal', display: 'block'}).load();
        document.fonts.add(face);
      } catch (error) {
        console.error(`字体 ${family} 加载失败，退回系统字体：${(error as Error)?.message ?? String(error)}`);
      }
    }),
  ).finally(() => continueRender(handle));
};
