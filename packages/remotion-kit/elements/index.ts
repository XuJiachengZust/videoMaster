// 专家工程用的底座元件，工程里这样引：import {ARoll, Captions, Card} from '@vc/kit/elements';
// 每个元件都是 Interactive.withSchema（wrapInSequence）写的：调用处直接写 name、from、durationInFrames，
// Studio 里能点选、拖时间、改属性；样子一律从主题（工程的 theme.json）取，单个实例要覆盖只写在调用处的 style 里。
// 清单和每个字段见 ../studio/README.md。
export {ARoll} from './ARoll.tsx';
export {Canvas} from './Canvas.tsx';
export {Captions} from './Captions.tsx';
export {Card} from './Card.tsx';
export {DataCard, QuoteCard} from './QuoteCard.tsx';
export {Insert} from './Insert.tsx';
export {Cover, Music, Outro, Sfx} from './Media.tsx';
export {Diagram, Headline, Mark, Progress} from './Overlays.tsx';
export {Pop} from './Pop.tsx';
export {IntroTitle, TitleBar} from './Title.tsx';
export {ELEMENT_CATALOG, FONT_IDS} from './catalog.ts';
export {ElementRoot, assetUrl, defineElement, useMediaInfo, useOwnDuration, type Box} from './runtime.tsx';
export {ThemeProvider, applyOverrides, resolveTheme, setProjectTheme, useTheme, type Theme, type ThemeFile} from './theme.tsx';
export {useLook} from './look.ts';
