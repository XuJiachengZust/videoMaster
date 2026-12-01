// 版式和资料区、关系图排布、标注时间、自动音效：都是纯函数。
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {layoutDiagram, diagramLayers} from '../src/lib/diagram.ts';
import {soundEvents} from '../src/lib/sounds.ts';
import {annotationMs, cardMarkMs, cardStampMs, diagramTimes} from '../src/lib/timing.ts';
import {captionsTop} from '../src/layout.ts';
import {
  contentArea,
  coverPlacement,
  frameAt,
  fullRect,
  layoutChanges,
  makeScene,
  modeAt,
  progressHeight,
  progressTop,
  type LayoutSpan,
} from '../src/scene.ts';
import {builtinStyle, deepMerge, styleSchema, type StyleSpec} from '../src/style.ts';

const clean = builtinStyle('clean');
const portrait = {width: 1080, height: 1920};
const with_ = (overrides: object): StyleSpec => styleSchema.parse(deepMerge(builtinStyle('clean'), overrides));

describe('版式', () => {
  const layouts: LayoutSpan[] = [
    {startMs: 4000, endMs: 50000, mode: 'avatar'},
    {startMs: 50000, endMs: 64000, mode: 'split'},
  ];

  test('某一刻是哪种版式；连着的两段中间不回全屏', () => {
    assert.equal(modeAt(layouts, 0), 'full');
    assert.equal(modeAt(layouts, 4000), 'avatar');
    assert.equal(modeAt(layouts, 50000), 'split');
    assert.equal(modeAt(layouts, 64000), 'full');
    assert.deepEqual(layoutChanges(layouts), [
      {atMs: 4000, from: 'full', to: 'avatar'},
      {atMs: 50000, from: 'avatar', to: 'split'},
      {atMs: 64000, from: 'split', to: 'full'},
    ]);
    assert.deepEqual(layoutChanges([{startMs: 0, endMs: 1000, mode: 'avatar'}, {startMs: 3000, endMs: 5000, mode: 'avatar'}]).map((c) => c.to), [
      'avatar',
      'full',
      'avatar',
      'full',
    ]);
  });

  test('真人画面：全屏铺满，头像在风格给的位置，切换时平滑变过去', () => {
    const full = frameAt(clean, layouts, portrait, 1000);
    assert.deepEqual(full.rect, {left: 0, top: 0, width: 1080, height: 1920});
    assert.equal(full.stage, 0);
    const a = clean.stage.avatar;
    const avatar = frameAt(clean, layouts, portrait, 10000);
    assert.deepEqual(avatar.rect, {left: a.x - a.size / 2, top: a.y - a.size / 2, width: a.size, height: a.size});
    assert.equal(avatar.radius, a.size / 2);
    assert.equal(avatar.stage, 1);
    const half = frameAt(clean, layouts, portrait, 4000 + clean.stage.transitionMs / 2);
    assert.ok(half.rect.width < 1080 && half.rect.width > a.size);
    assert.ok(half.stage > 0 && half.stage < 1);
    const split = frameAt(clean, layouts, portrait, 60000);
    assert.equal(split.rect.top, clean.stage.split.top);
    assert.equal(split.rect.height, clean.stage.split.bottom - clean.stage.split.top);
    assert.equal(split.look, 'split');
    // 横屏口播全屏时按宽度放在中间
    assert.deepEqual(fullRect(1920, 1080), {left: 0, top: 656, width: 1080, height: 608});
  });

  test('取景：cover 铺满，对准 focus，不露空边', () => {
    assert.deepEqual(coverPlacement({left: 0, top: 0, width: 1080, height: 1920}, portrait, 1, 0.5, 0.5), {left: 0, top: 0, width: 1080, height: 1920});
    const p = coverPlacement({left: 0, top: 0, width: 260, height: 260}, portrait, 2, 0.5, 0.36);
    assert.equal(p.width, 520);
    assert.equal(p.left, -130);
    assert.ok(Math.abs(p.top - (130 - 0.36 * p.height)) < 1e-9);
    // focus 贴边时不露空
    assert.equal(coverPlacement({left: 0, top: 0, width: 260, height: 260}, portrait, 2, 0, 0).top, 0);
  });
});

describe('资料区', () => {
  test('真人全屏、没有让位时是原来的范围', () => {
    const area = contentArea(clean, {mode: 'full'});
    assert.deepEqual(area, {top: clean.title.bar.y + 110, bottom: captionsTop(clean) - 40, reserved: false});
  });

  test('头像在上半部：资料放在头像下面；在下半部：放在头像上面', () => {
    const a = clean.stage.avatar;
    assert.equal(contentArea(clean, {mode: 'avatar'}).top, a.y + a.size / 2 + 28);
    const low = with_({stage: {avatar: {y: 1200}}});
    const area = contentArea(low, {mode: 'avatar'});
    assert.equal(area.bottom, 1200 - low.stage.avatar.size / 2 - 28);
    assert.equal(area.reserved, true);
  });

  test('分屏：资料在下半屏框上面；进度标签、顶部大字让位', () => {
    assert.equal(contentArea(clean, {mode: 'split'}).bottom, clean.stage.split.top - 28);
    assert.equal(contentArea(clean, {mode: 'full', progress: true}).bottom, progressTop(clean) - 28);
    const withHeadline = contentArea(clean, {mode: 'split', headline: ['老板只管拍板', '剩下交给员工']});
    assert.ok(withHeadline.top > clean.headline.y + 200);
  });

  test('进度标签压到字幕时挪到字幕上面', () => {
    const style = with_({captions: {y: 1300}, progress: {y: 1280}});
    assert.equal(progressTop(style), captionsTop(style) - 20 - progressHeight(style));
    assert.equal(progressTop(with_({progress: {y: 400}})), 400);
  });

  test('资料中途有顶部大字出现也要让位', () => {
    const scene = makeScene(clean, {headlines: [{startMs: 12000, endMs: 20000, lines: ['一行大字']}]});
    assert.equal(scene.areaFor({startMs: 9000, endMs: 14000}).reserved, true);
    assert.equal(scene.areaFor({startMs: 1000, endMs: 5000}).reserved, false);
  });
});

describe('关系图排布', () => {
  const nodes = [{id: 'boss'}, {id: 'a'}, {id: 'b'}, {id: 'doc'}];
  const links = [
    {from: 'boss', to: 'a'},
    {from: 'boss', to: 'b'},
    {from: 'a', to: 'doc'},
  ];

  test('自动分层：没有箭头指向的在第一层', () => {
    const down = layoutDiagram(nodes, links);
    assert.deepEqual(down.get('boss'), {x: 0.5, y: 0.14});
    assert.deepEqual(down.get('a'), {x: 0.1, y: 0.5});
    assert.deepEqual(down.get('b'), {x: 0.9, y: 0.5});
    assert.deepEqual(down.get('doc'), {x: 0.5, y: 0.86});
    assert.deepEqual(diagramLayers(nodes, links), {layers: 3, breadth: 2});
    // 左右排：层沿着 x 走
    assert.deepEqual(layoutDiagram(nodes, links, 'across').get('boss'), {x: 0.14, y: 0.5});
  });

  test('写了坐标就照写的放；没有连线的节点和起点同一层，起点够不到的环放最后一层', () => {
    const manual = layoutDiagram([{id: 'x', x: 0.2, y: 0.3}, {id: 'y', x: 0.8, y: 0.7}], []);
    assert.deepEqual(manual.get('y'), {x: 0.8, y: 0.7});
    const loose = layoutDiagram([{id: 'a'}, {id: 'b'}, {id: 'c'}], [{from: 'a', to: 'b'}]);
    assert.equal(loose.get('c')!.y, 0.14);
    const ring = layoutDiagram([{id: 'a'}, {id: 'b'}, {id: 'p'}, {id: 'q'}], [{from: 'a', to: 'b'}, {from: 'p', to: 'q'}, {from: 'q', to: 'p'}]);
    assert.equal(ring.get('p')!.y, 0.86);
  });
});

describe('标注时间和自动音效', () => {
  test('没写 atMs 的按缺省排', () => {
    const insert = {startMs: 1000, annotations: [{}, {atMs: 1800}, {}]};
    assert.deepEqual([0, 1, 2].map((i) => annotationMs(insert, i)), [1500, 1800, 2300]);
    const card = {startMs: 2000, items: [{}, {atMs: 5000}], stamp: {}};
    assert.equal(cardMarkMs(clean, card, 1), 5000);
    assert.equal(cardMarkMs(clean, card, 0), 2000 + clean.cards.enter.durationMs * 0.5 + 130);
    assert.ok(cardStampMs(clean, card) > cardMarkMs(clean, card, 0));
    const times = diagramTimes(clean, {startMs: 0, nodes: [{id: 'a'}, {id: 'b'}], links: [{from: 'a', to: 'b'}]});
    assert.deepEqual(times.nodes, [200, 200 + clean.diagram.staggerMs]);
    assert.ok(times.links[0]! > times.nodes[1]!);
  });

  const input = {
    highlights: [{startMs: 1000, pop: true}, {startMs: 1500}],
    cards: [{startMs: 3000, items: [{mark: 'check', atMs: 3600}], stamp: {atMs: 4000}}],
    inserts: [{startMs: 5000, annotations: [{type: 'box'}, {type: 'stamp', atMs: 6000}]}],
    progress: {items: [{atMs: 3000}, {atMs: 7000}]},
    diagrams: [],
    headlines: [{startMs: 8000}],
    layouts: [{startMs: 2000, endMs: 9000, mode: 'avatar' as const}],
    sounds: [{atMs: 300, sound: 'whoosh' as const}, {atMs: 400, url: 'http://x/叮.wav', volume: 0.3}],
  };

  test('内置风格不自动配音效，只有 props 点名的', () => {
    assert.deepEqual(soundEvents(clean, input, 10000), [
      {atMs: 300, sound: 'whoosh', url: undefined, volume: clean.audio.sfxVolume},
      {atMs: 400, sound: undefined, url: 'http://x/叮.wav', volume: 0.3},
    ]);
  });

  test('按事件自动配，同一个音效 120ms 内只响一次，超出片长的不要', () => {
    const style = with_({audio: {sfxVolume: 0.5, sfx: {pop: 'whoosh', card: 'swish', insert: 'swish', mark: 'click', stamp: 'stamp', step: 'ding', layout: 'whoosh'}}});
    const events = soundEvents(style, input, 8500).filter((e) => !e.url && e.atMs !== 300);
    assert.deepEqual(
      events.map((e) => [e.atMs, e.sound]),
      [
        [1000, 'whoosh'],
        [2000, 'whoosh'],
        [3000, 'swish'],
        [3000, 'ding'],
        [3600, 'click'],
        [4000, 'stamp'],
        [5000, 'swish'],
        [5500, 'click'],
        [6000, 'stamp'],
        [7000, 'ding'],
        [8000, 'swish'],
      ],
    );
    assert.ok(events.every((e) => e.volume === 0.5));
  });
});
