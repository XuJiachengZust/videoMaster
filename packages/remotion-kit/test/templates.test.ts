// 新片型（quote-cards、data-cards）和口播包装里的原文摘录卡：props 校验、JSON Schema、标注落点和时间、排版估算、
// 数字显示、音效、命令行参数、渲染前的检查。
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, test} from 'node:test';
import {UsageError, parseCliArgs} from '../cli/args.ts';
import {loadJob} from '../cli/job.ts';
import {changeDirection, changeText, compareText, countText, dataCardLayout, decimalsOf, formatNumber} from '../src/lib/data.ts';
import {quoteLayout, quoteMarkMs, quoteSegments, quoteStampMs, sourceText} from '../src/lib/quote.ts';
import {soundEvents} from '../src/lib/sounds.ts';
import {introTitleBottom, templateArea} from '../src/scene.ts';
import {
  COMPOSITIONS,
  TEMPLATES,
  dataCardsPropsSchema,
  formatIssues,
  propsJsonSchema,
  propsSchema,
  quoteCardsPropsSchema,
  templateOf,
} from '../src/schema.ts';
import {builtinStyle} from '../src/style.ts';

const QUOTE = {
  startMs: 1000,
  endMs: 6000,
  label: '原文摘录',
  heading: '《中国居民膳食指南（2022）》',
  lines: ['平均每天摄入12种以上食物，每周25种以上，合理搭配。'],
  source: '中国营养学会',
  marks: [{text: '12种以上', type: 'circle'}, {text: '每周25种以上'}],
  stamp: {text: '官方原文'},
};

const QUOTE_PROPS = {template: 'quote-cards', title: '原文怎么说', cards: [QUOTE]};
const DATA_PROPS = {
  template: 'data-cards',
  title: '一年的账',
  cards: [{startMs: 0, endMs: 3000, title: '营收', value: {number: 1280.5, suffix: '万'}, change: {value: 37, label: '同比'}}],
};

const errorsOf = (schema: {safeParse: (v: unknown) => {success: boolean; error?: unknown}}, value: unknown) => {
  const result = schema.safeParse(value);
  assert.equal(result.success, false, '应该校验不过');
  return formatIssues(result.error as never).join('\n');
};

describe('片型', () => {
  test('template 不写是 talking-head，写错返回 null', () => {
    assert.equal(templateOf({aRoll: 'a.mp4'}), 'talking-head');
    assert.equal(templateOf({template: 'quote-cards'}), 'quote-cards');
    assert.equal(templateOf({template: 'data-cards'}), 'data-cards');
    assert.equal(templateOf({template: 'slides'}), null);
    assert.deepEqual(Object.keys(COMPOSITIONS), [...TEMPLATES]);
  });

  test('口播包装可以显式写 template，也能放原文摘录卡', () => {
    const base = {aRoll: 'a.mp4', captions: 'c.json', title: '标题'};
    assert.equal(propsSchema.safeParse({...base, template: 'talking-head'}).success, true);
    assert.equal(propsSchema.safeParse({...base, quotes: [QUOTE]}).success, true);
    assert.match(errorsOf(propsSchema, {...base, template: 'quote-cards'}), /template/);
  });

  test('--print-props-schema：三种片型都带中文说明，摘录卡的标注写成两种之一', () => {
    for (const template of TEMPLATES) {
      const schema = propsJsonSchema(template) as {properties: Record<string, {description?: string}>};
      assert.match(schema.properties.template!.description!, /片型/);
      assert.match(schema.properties.title!.description!, /标题/);
    }
    const quote = JSON.stringify(propsJsonSchema('quote-cards'));
    assert.match(quote, /荧光笔/);
    assert.match(quote, /"anyOf"/);
    assert.match(JSON.stringify(propsJsonSchema('data-cards')), /红涨绿跌|涨跌/);
    assert.match(JSON.stringify(propsJsonSchema()), /quotes/);
  });
});

describe('原文摘录卡的校验', () => {
  test('示例能过', () => {
    assert.equal(quoteCardsPropsSchema.safeParse(QUOTE_PROPS).success, true);
  });

  test('lines 和 image 写一个', () => {
    const {lines: _lines, ...noBody} = QUOTE;
    assert.match(errorsOf(quoteCardsPropsSchema, {...QUOTE_PROPS, cards: [{...noBody, marks: []}]}), /lines（文字摘录）和 image（截图）写一个/);
    assert.match(errorsOf(quoteCardsPropsSchema, {...QUOTE_PROPS, cards: [{...QUOTE, image: 'a.png'}]}), /写一个/);
  });

  test('标注的字要在原文里找得到，圈的字不能太长，时间要在卡片里', () => {
    const text = errorsOf(quoteCardsPropsSchema, {
      ...QUOTE_PROPS,
      cards: [
        {
          ...QUOTE,
          marks: [
            {text: '每天吃12种'},
            {text: '平均每天摄入12种以上食物每周25种以上', type: 'circle'},
            {text: '合理搭配', atMs: 9000},
            {text: '合理', type: 'wave'},
          ],
        },
      ],
    });
    assert.match(text, /cards\[0\]\.marks\[0\]\.text：原文里找不到“每天吃12种”/);
    assert.match(text, /marks\[1\]\.text：circle、box 圈的字最多 16 个/);
    assert.match(text, /marks\[2\]\.atMs：atMs 要落在这张卡的 startMs–endMs 里/);
    assert.match(text, /marks\[3\]\.type/);
  });

  test('截图的标注按 annotations 的写法校验；出处必填', () => {
    const shot = {startMs: 0, endMs: 3000, image: 'a.png', source: '来源：网站', marks: [{type: 'box', x: 0.5, y: 0, w: 0.6, h: 0.1}]};
    assert.match(errorsOf(quoteCardsPropsSchema, {...QUOTE_PROPS, cards: [shot]}), /区域超出了图片/);
    const {source: _source, ...noSource} = QUOTE;
    assert.match(errorsOf(quoteCardsPropsSchema, {...QUOTE_PROPS, cards: [noSource]}), /cards\[0\]\.source/);
    assert.equal(quoteCardsPropsSchema.safeParse({...QUOTE_PROPS, cards: [{...shot, marks: [{type: 'highlight', x: 0, y: 0.5, w: 0.9, h: 0.1}]}]}).success, true);
  });

  test('卡片时间不能重叠，最多 12 张', () => {
    assert.match(errorsOf(quoteCardsPropsSchema, {...QUOTE_PROPS, cards: [QUOTE, {...QUOTE, startMs: 5000, endMs: 7000, marks: []}]}), /不能重叠/);
    assert.match(errorsOf(quoteCardsPropsSchema, {...QUOTE_PROPS, cards: []}), /至少 1 张卡/);
  });
});

describe('数据卡片的校验', () => {
  test('示例能过；至少要有 value、change、compare 之一', () => {
    assert.equal(dataCardsPropsSchema.safeParse(DATA_PROPS).success, true);
    assert.match(errorsOf(dataCardsPropsSchema, {...DATA_PROPS, cards: [{startMs: 0, endMs: 1000, title: '空的'}]}), /至少要有 value、change、compare/);
  });

  test('对比 2–5 项，数值不小于 0', () => {
    const one = {startMs: 0, endMs: 1000, compare: [{label: '老店', value: 1}]};
    assert.match(errorsOf(dataCardsPropsSchema, {...DATA_PROPS, cards: [one]}), /对比至少 2 项/);
    const negative = {startMs: 0, endMs: 1000, compare: [{label: 'a', value: -1}, {label: 'b', value: 2}]};
    assert.match(errorsOf(dataCardsPropsSchema, {...DATA_PROPS, cards: [negative]}), /compare\[0\]\.value/);
  });
});

describe('原文摘录卡的排版和时间', () => {
  test('标注落到第一次出现的地方，和前面重叠的不标', () => {
    const lines = ['每天12种，每周25种', '12种以上'];
    const segments = quoteSegments(lines, [{text: '12种'}, {text: '每周25种'}, {text: '天12'}, {text: '以上'}]);
    assert.deepEqual(segments[0], [
      {text: '每天', mark: null},
      {text: '12种', mark: 0},
      {text: '，', mark: null},
      {text: '每周25种', mark: 1},
    ]);
    assert.deepEqual(segments[1], [
      {text: '12种', mark: null},
      {text: '以上', mark: 3},
    ]);
  });

  test('没写 atMs 的标注一个接一个，印章等标注画完', () => {
    const quote = {startMs: 1000, marks: [{}, {atMs: 4000}, {}], stamp: {}};
    assert.deepEqual([0, 1, 2].map((i) => quoteMarkMs(quote, i)), [1700, 4000, 2900]);
    assert.equal(quoteStampMs(quote), 4700);
    assert.equal(quoteStampMs({...quote, stamp: {atMs: 5000}}), 5000);
  });

  test('放不下时先缩正文字号，再整张缩小；印章多留地方', () => {
    const style = builtinStyle('knowledge');
    const roomy = quoteLayout(style, QUOTE, {top: 300, bottom: 1300});
    assert.equal(roomy.scale, 1);
    assert.equal(roomy.bodySize, style.quote.fontSize);
    assert.ok(roomy.stampRoom > 0);
    const long = {...QUOTE, lines: Array.from({length: 6}, () => '平均每天摄入12种以上食物，每周25种以上，合理搭配，食物多样是平衡膳食的基本原则。')};
    const tight = quoteLayout(style, long, {top: 600, bottom: 1200});
    assert.ok(tight.bodySize < style.quote.fontSize);
    assert.ok(tight.height * tight.scale <= 600 + 1);
  });

  test('出处前面自动加“出处：”', () => {
    assert.equal(sourceText('中国营养学会'), '出处：中国营养学会');
    assert.equal(sourceText('来源：新华网'), '来源：新华网');
    assert.equal(sourceText('据界面新闻报道'), '据界面新闻报道');
  });

  test('卡片出现、标注、印章都按风格自动配音效', () => {
    const style = builtinStyle('clean');
    const auto = {...style, audio: {...style.audio, sfx: {...style.audio.sfx, insert: 'swish' as const, mark: 'click' as const, stamp: 'stamp' as const, card: 'pop' as const}}};
    const events = soundEvents(
      auto,
      {
        highlights: [],
        cards: [],
        inserts: [],
        quotes: [{startMs: 1000, marks: [{}, {atMs: 3000}], stamp: {}}],
        dataCards: [{startMs: 5000}],
        progress: null,
        diagrams: [],
        headlines: [],
        layouts: [],
        sounds: [],
      },
      10000,
    );
    assert.deepEqual(
      events.map((e) => [e.atMs, e.sound]),
      [
        [1000, 'swish'],
        [1700, 'click'],
        [3000, 'click'],
        [3700, 'stamp'],
        [5000, 'pop'],
      ],
    );
  });

  test('新片型的卡片区：开头大标题还在时放在大标题下面，有字幕时在字幕上面', () => {
    const style = builtinStyle('clean');
    const opts = {title: '原文怎么说', introMs: 3000, captions: true};
    const early = templateArea(style, opts, {startMs: 0, endMs: 2000});
    const late = templateArea(style, opts, {startMs: 3000, endMs: 5000});
    assert.ok(early.top >= introTitleBottom(style, '原文怎么说'));
    assert.equal(late.top, style.title.bar.y + 110);
    assert.ok(templateArea(style, {...opts, captions: false}, {startMs: 3000, endMs: 5000}).bottom > late.bottom);
  });
});

describe('数据卡片的数字', () => {
  test('小数位、千分位、滚动', () => {
    assert.equal(decimalsOf(1280.5), 1);
    assert.equal(decimalsOf(12), 0);
    assert.equal(decimalsOf(1.23456), 3);
    assert.equal(decimalsOf(3, 2), 2);
    assert.equal(formatNumber(1234567.891, 2), '1,234,567.89');
    const value = {number: 1280.5, prefix: '¥', suffix: '万'};
    assert.equal(countText(value, 0, 1000), '¥0.0万');
    assert.equal(countText(value, 1000, 1000), '¥1,280.5万');
    assert.equal(countText(value, 99, 0), '¥1,280.5万');
    const mid = Number(countText({number: 100}, 500, 1000));
    assert.ok(mid > 50 && mid < 100, String(mid));
  });

  test('涨跌和对比的文字', () => {
    assert.equal(changeText({value: 37.2}), '37.2%');
    assert.equal(changeText({value: -12, suffix: '个百分点'}), '12个百分点');
    assert.equal(changeText({value: 0}), '持平');
    assert.deepEqual([37, -1, 0].map((v) => changeDirection({value: v})), ['up', 'down', 'flat']);
    assert.equal(compareText({value: 1200}, '元'), '1,200元');
    assert.equal(compareText({value: 1200, display: '一千二'}, '元'), '一千二');
  });

  test('卡片太高时等比缩小', () => {
    const style = builtinStyle('business');
    const card = {
      startMs: 0,
      endMs: 1000,
      label: '年报',
      title: '营收',
      value: {number: 1280},
      change: {value: 3},
      compare: [1, 2, 3, 4, 5].map((v) => ({label: `第${v}项`, value: v})),
      note: '说明',
      source: '来源',
    };
    assert.equal(dataCardLayout(style, card, {top: 0, bottom: 2000}).scale, 1);
    const small = dataCardLayout(style, card, {top: 0, bottom: 500});
    assert.ok(small.scale < 1 && small.height * small.scale <= 500.5);
  });
});

describe('命令行参数', () => {
  test('--still', () => {
    assert.deepEqual(parseCliArgs(['--still', '--props', 'p.json', '--assets', 'edit', '--at-ms', '1500', '--out', 'f.png']), {
      kind: 'still',
      props: 'p.json',
      assets: 'edit',
      atMs: 1500,
      out: 'f.png',
      verbose: false,
    });
    assert.throws(() => parseCliArgs(['--still', '--props', 'p.json', '--assets', 'edit', '--out', 'f.png']), /--still 缺少参数：--at-ms/);
    assert.throws(() => parseCliArgs(['--still', '--props', 'p', '--assets', 'a', '--at-ms=-1', '--out', 'f.jpg']), /--at-ms 要是不小于 0/);
    assert.throws(() => parseCliArgs(['--still', '--props', 'p', '--assets', 'a', '--at-ms', '1', '--out', 'f.mp4']), /\.jpg 或 \.png/);
    assert.throws(() => parseCliArgs(['--still', '--preview', '--style', 'clean', '--out', 'f.jpg']), /不能一起用/);
  });

  test('--list-fonts、--font-sheet、--print-props-schema', () => {
    assert.deepEqual(parseCliArgs(['--list-fonts']), {kind: 'list-fonts'});
    assert.deepEqual(parseCliArgs(['--font-sheet', '--out', 'fonts.jpg']), {kind: 'font-sheet', out: 'fonts.jpg', verbose: false});
    assert.throws(() => parseCliArgs(['--font-sheet']), /--font-sheet 缺少参数：--out/);
    assert.deepEqual(parseCliArgs(['--print-props-schema']), {kind: 'print-props-schema', template: 'talking-head'});
    assert.deepEqual(parseCliArgs(['--print-props-schema', '--template', 'data-cards']), {kind: 'print-props-schema', template: 'data-cards'});
    assert.throws(() => parseCliArgs(['--print-props-schema', '--template', 'slides']), UsageError);
    assert.throws(() => parseCliArgs(['--props', 'p', '--assets', 'a', '--out', 'o.mp4', '--template', 'quote-cards']), /--template 只用于/);
  });
});

describe('新片型的渲染前检查', () => {
  let dir = '';
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'vc-templates-'));
    await mkdir(path.join(dir, 'assets'), {recursive: true});
    await writeFile(path.join(dir, 'assets', '配音.wav'), 'RIFF');
    await writeFile(path.join(dir, 'assets', '截图.png'), 'PNG');
    await writeFile(path.join(dir, 'captions.json'), JSON.stringify([{text: '原文', startMs: 0, endMs: 500, timestampMs: null, confidence: null}]));
  });
  after(() => rm(dir, {recursive: true, force: true}));

  const write = async (name: string, value: unknown) => {
    const file = path.join(dir, name);
    await writeFile(file, JSON.stringify(value));
    return file;
  };

  test('quote-cards：配音、字幕、截图都查；字体列表带摘录卡的字体', async () => {
    const props = await write('q.json', {
      ...QUOTE_PROPS,
      style: 'business',
      voice: {src: 'assets/配音.wav'},
      captions: 'captions.json',
      cards: [QUOTE, {startMs: 6000, endMs: 9000, image: 'assets/截图.png', source: '来源：网站'}],
    });
    const job = await loadJob(props, dir);
    assert.equal(job.template, 'quote-cards');
    assert.equal(job.files.voice, path.join(dir, 'assets', '配音.wav'));
    assert.deepEqual(job.files.images, [path.join(dir, 'assets', '截图.png')]);
    assert.equal(job.captionCount, 1);
    assert.deepEqual(job.fonts, ['serif', 'sans', 'serif', 'serif']);
    assert.deepEqual(job.warnings, []);
  });

  test('data-cards：没有声音时提示；缺文件、片型写错都报出字段', async () => {
    const job = await loadJob(await write('d.json', DATA_PROPS), dir);
    assert.equal(job.template, 'data-cards');
    assert.deepEqual(job.warnings, ['没有配音也没有配乐，成片是静音的']);
    await assert.rejects(loadJob(await write('m.json', {...QUOTE_PROPS, cards: [{startMs: 0, endMs: 1000, image: 'assets/没有.png', source: 's'}]}), dir), /cards\[0\]\.image：找不到文件/);
    await assert.rejects(loadJob(await write('t.json', {template: 'slides', title: 'x'}), dir), /template：片型要是 talking-head、quote-cards、data-cards 之一/);
    await assert.rejects(loadJob(await write('v.json', {...DATA_PROPS, voice: {src: 'assets/截图.png'}}), dir), /voice\.src：音频要是/);
  });
});
