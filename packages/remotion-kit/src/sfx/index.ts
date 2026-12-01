// 内置音效（scripts/make-sfx.ts 合成）：webpack 把 wav 打进 bundle，这里拿到它们的地址和时长。只给 Remotion 组件用，Node 测试不 import。
import click from './click.wav';
import ding from './ding.wav';
import pop from './pop.wav';
import stamp from './stamp.wav';
import swish from './swish.wav';
import whoosh from './whoosh.wav';
import type {SoundName} from '../schema.ts';

export const SFX: Record<SoundName, {url: string; ms: number}> = {
  pop: {url: pop, ms: 140},
  whoosh: {url: whoosh, ms: 500},
  swish: {url: swish, ms: 220},
  ding: {url: ding, ms: 1000},
  click: {url: click, ms: 60},
  stamp: {url: stamp, ms: 380},
};
