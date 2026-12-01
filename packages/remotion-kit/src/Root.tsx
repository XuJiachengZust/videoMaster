// 组合：TalkingHead（口播包装成片）、Cover（封面静帧）、QuoteCards（原文摘录卡）、DataCards（数据卡片）和它们的封面
// QuoteCardsCover、DataCardsCover、StylePreview（风格预览静帧）、FontSheet（字体样张）。片型对应哪个组合见 schema.ts 的 COMPOSITIONS。尺寸、帧率、时长由 calculateMetadata 按素材算。
// defaultProps 只给 Studio 预览用：npm run studio -- --public-dir <素材目录>，素材目录的结构同 data/media/CNT-XXXX/edit/。
// Remotion 会把 defaultProps 和传入的 props 浅合并，所以这里只放必填项：可选项写在这里会混进没写它的成片。
import type React from 'react';
import {Composition, Still} from 'remotion';
import {Cover} from './Cover.tsx';
import {FontSheet} from './FontSheet.tsx';
import {calculateCover, calculatePreview, calculateTalkingHead, calculateTemplate, calculateTemplateCover} from './metadata.ts';
import {StylePreview, previewSchema} from './Preview.tsx';
import {compositionSchema, dataCardsCompositionSchema, quoteCardsCompositionSchema} from './schema.ts';
import {TalkingHead} from './TalkingHead.tsx';
import {DataCards, QuoteCards, TemplateCover} from './Templates.tsx';

const QUOTE_SAMPLE = {
  template: 'quote-cards' as const,
  title: '原文怎么说',
  cards: [
    {
      startMs: 0,
      endMs: 5000,
      label: '原文摘录',
      heading: '《中国居民膳食指南（2022）》',
      lines: ['平均每天摄入12种以上食物，每周25种以上，合理搭配。'],
      source: '中国营养学会',
      marks: [{text: '12种以上', type: 'circle'}],
    },
  ],
};

const DATA_SAMPLE = {
  template: 'data-cards' as const,
  title: '一年的账',
  cards: [{startMs: 0, endMs: 5000, title: '全年营收', value: {number: 1280, suffix: '万'}, change: {value: 37, label: '同比'}}],
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="TalkingHead"
        component={TalkingHead}
        schema={compositionSchema}
        calculateMetadata={calculateTalkingHead}
        durationInFrames={300}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={{
          aRoll: 'cut/a-roll.mp4',
          captions: 'cut/captions.json',
          title: '老板做口播的三个误区',
        }}
      />
      <Composition
        id="Cover"
        component={Cover}
        schema={compositionSchema}
        calculateMetadata={calculateCover}
        durationInFrames={1}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={{
          aRoll: 'cut/a-roll.mp4',
          captions: 'cut/captions.json',
          title: '老板做口播的三个误区',
        }}
      />
      <Composition
        id="QuoteCards"
        component={QuoteCards}
        schema={quoteCardsCompositionSchema}
        calculateMetadata={calculateTemplate}
        durationInFrames={150}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={QUOTE_SAMPLE}
      />
      <Composition
        id="QuoteCardsCover"
        component={TemplateCover}
        schema={quoteCardsCompositionSchema}
        calculateMetadata={calculateTemplateCover}
        durationInFrames={1}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={QUOTE_SAMPLE}
      />
      <Composition
        id="DataCards"
        component={DataCards}
        schema={dataCardsCompositionSchema}
        calculateMetadata={calculateTemplate}
        durationInFrames={150}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={DATA_SAMPLE}
      />
      <Composition
        id="DataCardsCover"
        component={TemplateCover}
        schema={dataCardsCompositionSchema}
        calculateMetadata={calculateTemplateCover}
        durationInFrames={1}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={DATA_SAMPLE}
      />
      <Composition
        id="StylePreview"
        component={StylePreview}
        schema={previewSchema}
        calculateMetadata={calculatePreview}
        durationInFrames={120}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={{style: 'clean'}}
      />
      <Still id="FontSheet" component={FontSheet} width={1080} height={1920} />
    </>
  );
};
