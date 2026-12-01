// 字幕分页、高亮标记、标题拆行、配色。
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {activeTokenIndex, buildPages, markHighlights, type Caption} from '../src/lib/captions.ts';
import {luminance} from '../src/lib/color.ts';
import {makePalette, paint, solid} from '../src/look.ts';
import {builtinStyle} from '../src/style.ts';
import {displayText, splitBalanced, textUnits} from '../src/lib/text.ts';

// 按顺序排词：[文字, 时长]，词间隔 gap 毫秒
const words = (items: [string, number][], gap = 40, start = 0): Caption[] => {
  let t = start;
  return items.map(([text, ms]) => {
    const caption = {text, startMs: t, endMs: t + ms, timestampMs: null, confidence: null};
    t += ms + gap;
    return caption;
  });
};

const texts = (captions: Caption[]) => buildPages(captions).map((page) => page.text);

describe('文字工具', () => {
  test('textUnits：中文 1，英文数字半个', () => {
    assert.equal(textUnits('你好'), 2);
    assert.equal(textUnits('AI时代'), 3);
    assert.equal(textUnits('2026 年'), 3.5);
  });

  test('displayText 去掉结尾标点，保留问号感叹号', () => {
    assert.equal(displayText('你好，'), '你好');
    assert.equal(displayText('问题。'), '问题');
    assert.equal(displayText('找你？'), '找你？');
    assert.equal(displayText(' 好！ '), '好！');
    assert.equal(displayText('，'), '');
  });

  test('splitBalanced', () => {
    assert.deepEqual(splitBalanced('拍了一百条口播没客户？', 2), ['拍了一百条', '口播没客户？']);
    assert.deepEqual(splitBalanced('用ChatGPT写方案', 2), ['用ChatGPT', '写方案']);
    // 不拆开“方案”
    assert.deepEqual(splitBalanced('用AI写方案只要三步', 2), ['用AI写方案', '只要三步']);
    assert.deepEqual(splitBalanced('短标题', 1), ['短标题']);
    const three = splitBalanced('口播没客户？先改开头三秒', 3);
    assert.equal(three.length, 3);
    assert.equal(three.join(''), '口播没客户？先改开头三秒');
    assert.ok(three.every((line) => !/^[，。？！]/.test(line)), '标点不放行首');
    assert.deepEqual(splitBalanced('口播没客户？先改开头三秒', 2), ['口播没客户？', '先改开头三秒']);
    // 标题里的空格当指定断行处
    assert.deepEqual(splitBalanced('拍了一百条口播 没客户？', 2), ['拍了一百条口播', '没客户？']);
    assert.deepEqual(splitBalanced('用 AI 写方案', 1), ['用 AI 写方案']);
  });
});

describe('buildPages', () => {
  test('按标点分页，去掉逗号句号', () => {
    const captions = words([['各位老板好，', 600], ['今天', 300], ['聊', 200], ['一个', 260], ['问题。', 380]]);
    assert.deepEqual(texts(captions), ['各位老板好', '今天聊一个问题']);
    // 不到 4 个字的短语往后拼
    const short = words([['大家好，', 400], ['今天', 300], ['聊', 200], ['一个', 260], ['问题。', 380]]);
    assert.deepEqual(texts(short), ['大家好 今天聊一个问题']);
  });

  test('短短语和后面拼成一页，中间留空格', () => {
    const captions = words([['所以，', 300], ['下次', 280], ['拍', 160], ['之前', 300], ['先', 160], ['写稿。', 400]]);
    assert.deepEqual(texts(captions), ['所以 下次拍之前先写稿']);
  });

  test('句末短句跟前一页走', () => {
    const captions = words([['这样', 300], ['更', 160], ['省事', 300], ['对吧？', 400]]);
    assert.deepEqual(texts(captions), ['这样更省事对吧？']);
    const two = words([['这样', 300], ['做', 160], ['更', 160], ['省事，', 300], ['对吧？', 400]]);
    assert.deepEqual(texts(two), ['这样做更省事 对吧？']);
  });

  test('超过 12 个字按词边界均匀切开', () => {
    const captions = words([
      ['其实', 200], ['大部分', 200], ['老板', 200], ['拍', 200], ['口播', 200], ['最大的', 200], ['问题', 200], ['是', 200], ['没有', 200], ['想清楚', 200], ['给谁看', 200],
    ]);
    // 24 个字：两页装不下（词边界上凑不出 12+12），切成三页各 8 个字
    assert.deepEqual(texts(captions), ['其实大部分老板拍', '口播最大的问题是', '没有想清楚给谁看']);
    const tight = buildPages(captions, {maxUnits: 10});
    assert.ok(tight.every((p) => p.units <= 10), tight.map((p) => p.text).join('|'));
    assert.equal(tight.map((p) => p.text).join(''), '其实大部分老板拍口播最大的问题是没有想清楚给谁看');
  });

  test('停顿超过 800ms 必断，且不跨停顿拼短页', () => {
    const captions = [
      ...words([['好', 200]]),
      ...words([['我们', 300], ['开始', 300]], 40, 1300),
    ];
    assert.deepEqual(texts(captions), ['好', '我们开始']);
  });

  test('pageBreakAfter', () => {
    const captions = words([['第一', 300], ['第二', 300], ['第三', 300]]);
    captions[0]!.pageBreakAfter = true;
    assert.deepEqual(texts(captions), ['第一', '第二第三']);
  });

  test('英文和数字之间补空格', () => {
    const captions = words([['用', 200], ['Claude', 300], ['Code', 300], ['写', 200], ['3', 100], ['个', 100], ['脚本', 300]]);
    assert.deepEqual(texts(captions), ['用Claude Code写3个脚本']);
  });

  test('单独成项的标点、空词、乱序都能处理', () => {
    const captions: Caption[] = [
      {text: '问题', startMs: 600, endMs: 900, timestampMs: null, confidence: null},
      {text: '今天', startMs: 0, endMs: 300, timestampMs: null, confidence: null},
      {text: '聊', startMs: 320, endMs: 560, timestampMs: null, confidence: null},
      {text: '。', startMs: 900, endMs: 900, timestampMs: null, confidence: null},
      {text: ' ', startMs: 950, endMs: 1000, timestampMs: null, confidence: null},
      {text: '好的', startMs: 1000, endMs: 1300, timestampMs: null, confidence: null},
      {text: '开始', startMs: 1340, endMs: 1600, timestampMs: null, confidence: null},
    ];
    assert.deepEqual(texts(captions), ['今天聊问题', '好的开始']);
  });

  test('页的显示时间：短空当接上，长空当按 400ms 收尾', () => {
    const captions = [
      ...words([['第一', 300], ['句话。', 300]]),
      ...words([['第二', 300], ['句话。', 300]], 40, 1000),
      ...words([['第三', 300], ['句话。', 300]], 40, 3000),
    ];
    const pages = buildPages(captions);
    assert.equal(pages[0]!.startMs, 0);
    assert.equal(pages[0]!.endMs, 1000, '离下一页不到 600ms，留到下一页出现');
    assert.equal(pages[1]!.endMs, 1640 + 400);
    assert.equal(pages[2]!.endMs, 3640 + 400);
  });

  test('空字幕', () => {
    assert.deepEqual(buildPages([]), []);
  });
});

describe('markHighlights', () => {
  const highlighted = (captions: Caption[], highlights: Parameters<typeof markHighlights>[1]) =>
    markHighlights(buildPages(captions), highlights).map((page) =>
      page.tokens
        .flatMap((t) => t.pieces)
        .map((p) => (p.highlight ? `[${p.text}]` : p.text))
        .join('')
        .replaceAll('][', ''),
    );

  test('跨词的关键词按字标出', () => {
    const captions = words([['而在', 280], ['开头', 320], ['三秒', 360], ['有没有', 380], ['抓住', 300], ['人。', 300]]);
    const opening = captions[1]!;
    const seconds = captions[2]!;
    assert.deepEqual(highlighted(captions, [{text: '开头三秒', startMs: opening.startMs, endMs: seconds.endMs}]), [
      '而在[开头三秒]有没有抓住人',
    ]);
  });

  test('词的一部分也能标', () => {
    const captions = words([['拍了', 260], ['一百条', 420], ['口播', 420]]);
    assert.deepEqual(highlighted(captions, [{text: '百条', startMs: 0, endMs: 2000}]), ['拍了一[百条]口播']);
  });

  test('同一页出现两次时取时间对得上的那处', () => {
    const captions = words([['开头', 300], ['不是', 300], ['开头', 300]]);
    const second = captions[2]!;
    assert.deepEqual(highlighted(captions, [{text: '开头', startMs: second.startMs, endMs: second.endMs}]), ['开头不是[开头]']);
  });

  test('时间不重叠的页不标；文字对不上时按时间落到词上', () => {
    const captions = [...words([['第一', 300], ['句。', 300]]), ...words([['第二', 300], ['句。', 300]], 40, 2000)];
    assert.deepEqual(highlighted(captions, [{text: '第二', startMs: 2000, endMs: 2300}]), ['第一句', '[第二]句']);
    assert.deepEqual(highlighted(captions, [{text: '对不上', startMs: 2000, endMs: 2300}]), ['第一句', '[第二]句']);
  });

  test('分隔空格不标', () => {
    const captions = words([['所以，', 300], ['下次', 280]]);
    assert.deepEqual(highlighted(captions, [{text: '错字', startMs: 0, endMs: 700}]), ['[所以] [下次]']);
  });

  test('要害词（tone: alert）单独标出来，和关键词重叠时按要害词', () => {
    const captions = words([['拍了', 300], ['一百条', 400], ['口播', 300]]);
    const [page] = markHighlights(buildPages(captions), [
      {text: '一百条', startMs: 0, endMs: 2000, tone: 'alert'},
      {text: '百条口播', startMs: 0, endMs: 2000},
    ]);
    const pieces = page!.tokens.flatMap((t) => t.pieces);
    assert.deepEqual(pieces, [
      {text: '拍了', highlight: false},
      {text: '一百条', highlight: true, alert: true},
      {text: '口播', highlight: true},
    ]);
  });
});

describe('activeTokenIndex', () => {
  const [page] = buildPages(words([['今天', 300], ['聊', 200], ['问题', 300]], 400));
  test('当前词和停顿', () => {
    assert.equal(activeTokenIndex(page!, -10), -1);
    assert.equal(activeTokenIndex(page!, 100), 0);
    assert.equal(activeTokenIndex(page!, 500), 0, '说完后 250ms 内还亮着');
    assert.equal(activeTokenIndex(page!, 600), -1, '停顿里不亮');
    assert.equal(activeTokenIndex(page!, 750), 1);
  });
});

describe('配色', () => {
  const clean = builtinStyle('clean');
  const knowledge = builtinStyle('knowledge');

  test('不给品牌色用风格的强调色；auto 按底色取黑白', () => {
    const palette = makePalette(clean);
    assert.equal(palette.accent, '#FFD23F');
    assert.equal(solid('auto', palette, {on: palette.accent}), '#111111');
    assert.equal(solid('auto', palette, {on: '#1E3A8A'}), '#FFFFFF');
    assert.equal(solid('auto', palette), '#FFFFFF');
    assert.equal(solid('transparent', palette), null);
    assert.equal(paint('#000', palette, {opacity: 0.5}), 'rgba(0, 0, 0, 0.5)');
  });

  test('品牌色代替强调色；太深当字色看不清时字用风格自己的强调色', () => {
    const orange = makePalette(knowledge, '#FF7A1A');
    assert.equal(orange.accent, '#FF7A1A');
    assert.equal(orange.accentText, '#FF7A1A');
    const navy = makePalette(clean, '#0a0f2c');
    assert.equal(navy.accent, '#0A0F2C');
    assert.equal(solid('accent', navy), '#0A0F2C');
    assert.equal(solid('accent', navy, {text: true}), '#FFD23F');
    assert.ok(luminance(solid('accent', navy, {text: true})!) > 0.3);
  });

  test('accent2 不受品牌色影响', () => {
    assert.equal(makePalette(knowledge, '#FF7A1A').accent2, '#FFC940');
  });
});
