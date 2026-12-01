// props.json 校验和路径解析。
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, test} from 'node:test';
import {UsageError, parseCliArgs} from '../cli/args.ts';
import {chromePlatform, guessChromeMode} from '../cli/browser.ts';
import {PKG_ROOT, cacheCandidates, findCached, readonlyCacheDir, writableCacheDir, writableCandidates} from '../cli/cache.ts';
import {JobError, loadJob, resolveAsset} from '../cli/job.ts';
import {isoBeijing, recordUsage} from '../cli/usage.ts';
import {assetKind, joinAssetUrl, normalizeRelPath} from '../src/lib/assets.ts';
import {formatIssues, propsSchema} from '../src/schema.ts';

// docs/mvp.md 里的示例
const EXAMPLE = {
  aRoll: 'cut/a-roll.mp4',
  captions: 'cut/captions.json',
  title: '开头大标题，≤16 字',
  subtitle: '副标题',
  highlights: [{text: '关键词', startMs: 1200, endMs: 2600, pop: true}],
  inserts: [{src: 'assets/product.jpg', startMs: 5000, endMs: 8000, mode: 'full', caption: '可选说明'}],
  outro: {text: '关注我，下期讲……', durationMs: 2000},
  brand: {name: '账号名', color: '#FF7A1A'},
  cover: {title: '封面大字', atMs: 1500},
};

const errorsOf = (value: unknown) => {
  const result = propsSchema.safeParse(value);
  assert.equal(result.success, false, '应该校验不过');
  return formatIssues(result.error!).join('\n');
};

describe('propsSchema', () => {
  test('mvp.md 的示例能过', () => {
    assert.equal(propsSchema.safeParse(EXAMPLE).success, true);
  });

  test('只有必填项也能过', () => {
    const result = propsSchema.safeParse({aRoll: 'a.mp4', captions: 'c.json', title: '标题'});
    assert.equal(result.success, true);
  });

  test('缺必填项', () => {
    const message = errorsOf({captions: 'c.json'});
    assert.match(message, /aRoll/);
    assert.match(message, /title/);
  });

  test('拼错的字段名报出来，不悄悄忽略', () => {
    assert.match(errorsOf({...EXAMPLE, hightlights: []}), /hightlights/);
    assert.match(errorsOf({...EXAMPLE, brand: {name: 'x', colour: '#fff'}}), /colour/);
  });

  test('标题最多 16 个字，英文算半个', () => {
    assert.match(errorsOf({...EXAMPLE, title: '一二三四五六七八九十一二三四五六七'}), /^title：最多 16 个字/m);
    assert.equal(propsSchema.safeParse({...EXAMPLE, title: '用ChatGPT写方案只要三步就够了'}).success, true);
  });

  test('时间范围和取值', () => {
    assert.match(errorsOf({...EXAMPLE, highlights: [{text: '词', startMs: 3000, endMs: 1000}]}), /highlights\[0\]\.endMs/);
    assert.match(errorsOf({...EXAMPLE, inserts: [{src: 'a.jpg', startMs: -1, endMs: 10}]}), /inserts\[0\]\.startMs/);
    assert.match(errorsOf({...EXAMPLE, inserts: [{src: 'a.jpg', startMs: 0, endMs: 10, mode: 'side'}]}), /inserts\[0\]\.mode/);
    assert.match(errorsOf({...EXAMPLE, outro: {text: '再见', durationMs: 60000}}), /outro\.durationMs/);
  });

  test('颜色要是十六进制', () => {
    assert.match(errorsOf({...EXAMPLE, brand: {color: 'orange'}}), /brand\.color：颜色写成 #RRGGBB/);
    assert.equal(propsSchema.safeParse({...EXAMPLE, brand: {color: '#f70'}}).success, true);
  });

  test('素材类型按扩展名判断', () => {
    assert.match(errorsOf({...EXAMPLE, aRoll: 'cut/a-roll.jpg'}), /aRoll：粗剪片要是视频文件/);
    assert.match(errorsOf({...EXAMPLE, inserts: [{src: 'assets/a.pdf', startMs: 0, endMs: 10}]}), /inserts\[0\]\.src/);
    assert.match(errorsOf({...EXAMPLE, captions: 'cut/captions.srt'}), /captions：字幕要是 Caption\[\] 的 JSON/);
  });

  test('路径不能是绝对路径或跑出素材目录', () => {
    assert.match(errorsOf({...EXAMPLE, aRoll: '/tmp/a.mp4'}), /aRoll：路径要相对 --assets 目录/);
    assert.match(errorsOf({...EXAMPLE, aRoll: '../other/a.mp4'}), /aRoll：路径要相对/);
    assert.equal(propsSchema.safeParse({...EXAMPLE, aRoll: './cut/../cut/a-roll.mp4'}).success, true);
  });

  test('报错是中文', () => {
    assert.match(errorsOf({...EXAMPLE, title: 123}), /title：无效输入/);
  });

  test('style：内置编号或 STY-XXXX', () => {
    for (const style of ['clean', 'knowledge', 'variety', 'business', 'STY-0001', 'STY-12345']) {
      assert.equal(propsSchema.safeParse({...EXAMPLE, style}).success, true, style);
    }
    assert.match(errorsOf({...EXAMPLE, style: 'fancy'}), /^style：风格写内置编号/m);
    assert.match(errorsOf({...EXAMPLE, style: 'STY-1'}), /^style：/m);
    // 合并好的风格只能由 vc-render 填，props.json 里写了报错
    assert.match(errorsOf({...EXAMPLE, styleSpec: {}}), /styleSpec/);
  });

  test('cards：字数上限、最多 4 条、不能是空卡', () => {
    const card = {startMs: 1000, endMs: 3000, title: '三个关键数字', items: ['毛利率 37%', '回款周期 45 天'], number: '37%'};
    assert.equal(propsSchema.safeParse({...EXAMPLE, cards: [card]}).success, true);
    assert.equal(propsSchema.safeParse({...EXAMPLE, cards: [{startMs: 0, endMs: 10, items: [], number: '¥1200 万'}]}).success, true);
    assert.match(errorsOf({...EXAMPLE, cards: [{...card, items: ['一', '二', '三', '四', '五']}]}), /cards\[0\]\.items：要点最多 4 条/);
    assert.match(errorsOf({...EXAMPLE, cards: [{...card, title: '一二三四五六七八九十一二三四五'}]}), /cards\[0\]\.title：最多 14 个字/);
    assert.match(errorsOf({...EXAMPLE, cards: [{...card, items: ['一二三四五六七八九十一二三四五六七']}]}), /cards\[0\]\.items\[0\]：最多 16 个字/);
    assert.match(errorsOf({...EXAMPLE, cards: [{...card, number: '一二三四五六七八九'}]}), /cards\[0\]\.number：最多 8 个字/);
    assert.match(errorsOf({...EXAMPLE, cards: [{startMs: 0, endMs: 10, items: []}]}), /cards\[0\]\.items：字卡至少要有/);
    assert.match(errorsOf({...EXAMPLE, cards: [{...card, endMs: 500}]}), /cards\[0\]\.endMs/);
    assert.match(errorsOf({...EXAMPLE, cards: [{startMs: 0, endMs: 10, title: '缺 items'}]}), /cards\[0\]\.items/);
  });
});

describe('版式、标注、配乐', () => {
  const base = {aRoll: 'a.mp4', captions: 'c.json', title: '标题'};
  const ok = (extra: object) => {
    const result = propsSchema.safeParse({...base, ...extra});
    assert.equal(result.success, true, result.success ? '' : formatIssues(result.error).join('\n'));
  };
  const bad = (extra: object) => errorsOf({...base, ...extra});

  test('highlights：tone、kicker（只配强调大字）', () => {
    ok({highlights: [{text: '要害', startMs: 0, endMs: 500, tone: 'alert', pop: true, kicker: '近期新闻'}]});
    assert.match(bad({highlights: [{text: '词', startMs: 0, endMs: 500, tone: 'red'}]}), /highlights\[0\]\.tone/);
    assert.match(bad({highlights: [{text: '词', startMs: 0, endMs: 500, kicker: '小字'}]}), /highlights\[0\]\.kicker：kicker 只配强调大字用/);
  });

  test('inserts：出处和标注', () => {
    const insert = {src: 'a.png', startMs: 1000, endMs: 5000, mode: 'pip', source: '来源：example.com 2026-10-21'};
    ok({
      inserts: [
        {
          ...insert,
          annotations: [
            {type: 'box', x: 0.1, y: 0.1, w: 0.5, h: 0.1, atMs: 1500},
            {type: 'dashed', x: 0, y: 0.4, w: 1, h: 0.1},
            {type: 'stamp', x: 0.5, y: 0.6, w: 0.5, h: 0.4, text: '拍板', tone: 'alert'},
          ],
        },
      ],
    });
    const one = (a: object) => bad({inserts: [{...insert, annotations: [{type: 'box', x: 0.1, y: 0.1, w: 0.2, h: 0.2, ...a}]}]});
    assert.match(one({type: 'stamp'}), /annotations\[0\]\.text：印章要写 text/);
    assert.match(one({text: '框'}), /annotations\[0\]\.text：只有 stamp 和 dashed 能写 text/);
    assert.match(one({atMs: 6000}), /annotations\[0\]\.atMs：atMs 要落在这条插入素材/);
    assert.match(one({x: 0.9, w: 0.3}), /annotations\[0\]\.w：区域超出了图片/);
    assert.match(one({type: 'arrow'}), /annotations\[0\]\.type/);
    assert.match(bad({inserts: [{...insert, src: 'a.mp4', annotations: [{type: 'box', x: 0, y: 0, w: 0.5, h: 0.5}]}]}), /inserts\[0\]\.annotations：只有图片能加标注/);
    assert.match(bad({inserts: [{...insert, source: 'x'.repeat(61)}]}), /inserts\[0\]\.source：最多 30 个字/);
  });

  test('cards：小标签、要点标记、印章', () => {
    const card = {startMs: 1000, endMs: 5000, label: '01 交付', title: '交付清单'};
    ok({cards: [{...card, items: ['需求说明', {text: '权限开通', mark: 'lock'}, {text: '验收标准', mark: 'missing', atMs: 3000}], stamp: {text: '草稿 待审核'}}]});
    assert.match(bad({cards: [{...card, items: [{text: '一条', mark: 'star'}]}]}), /cards\[0\]\.items\[0\]：要点写一句话，或/);
    assert.match(bad({cards: [{...card, items: [{text: '一条', mark: 'check', atMs: 9000}]}]}), /cards\[0\]\.items\[0\]\.atMs：atMs 要落在这张字卡/);
    assert.match(bad({cards: [{...card, items: [], stamp: {text: '拍板', atMs: 100}}]}), /cards\[0\]\.stamp\.atMs/);
    assert.match(bad({cards: [{...card, items: [], label: '一二三四五六七八九十一'}]}), /cards\[0\]\.label：最多 10 个字/);
  });

  test('layouts：不能重叠，每段至少 1 秒', () => {
    ok({layouts: [{startMs: 4000, endMs: 50000, mode: 'avatar'}, {startMs: 50000, endMs: 64000, mode: 'split'}]});
    assert.match(bad({layouts: [{startMs: 0, endMs: 5000, mode: 'avatar'}, {startMs: 4000, endMs: 8000, mode: 'split'}]}), /^layouts：版式段不能重叠/m);
    assert.match(bad({layouts: [{startMs: 0, endMs: 500, mode: 'avatar'}]}), /layouts\[0\]\.endMs：一段版式至少 1000ms/);
    assert.match(bad({layouts: [{startMs: 0, endMs: 5000, mode: 'full'}]}), /layouts\[0\]\.mode/);
  });

  test('progress：2–5 个，atMs 按顺序且在范围里', () => {
    ok({progress: {startMs: 1000, items: [{text: '交付', atMs: 1000}, {text: '权限', atMs: 5000}, {text: '验收', atMs: 9000}]}});
    assert.match(bad({progress: {startMs: 0, items: [{text: '交付', atMs: 0}]}}), /progress\.items：进度标签至少 2 个/);
    assert.match(bad({progress: {startMs: 0, items: [{text: '交付', atMs: 5000}, {text: '权限', atMs: 1000}]}}), /progress\.items\[1\]\.atMs：atMs 要按顺序/);
    assert.match(bad({progress: {startMs: 0, endMs: 3000, items: [{text: '交付', atMs: 0}, {text: '权限', atMs: 4000}]}}), /progress\.items\[1\]\.atMs：atMs 要落在/);
    assert.match(bad({progress: {startMs: 0, items: [{text: '一二三四五六七', atMs: 0}, {text: '权限', atMs: 1}]}}), /progress\.items\[0\]\.text：最多 6 个字/);
  });

  test('diagrams：节点 id 唯一、连线指向有的节点、坐标要么都写要么都不写', () => {
    const diagram = {
      startMs: 0,
      endMs: 5000,
      nodes: [
        {id: 'boss', label: '老板', kind: 'person'},
        {id: 'ai-1', label: '写稿员工', kind: 'ai'},
      ],
      links: [{from: 'boss', to: 'ai-1', label: '派活'}],
    };
    ok({diagrams: [diagram]});
    ok({diagrams: [{...diagram, nodes: diagram.nodes.map((n, i) => ({...n, x: 0.5, y: i * 0.8 + 0.1}))}]});
    assert.match(bad({diagrams: [{...diagram, nodes: [diagram.nodes[0], {...diagram.nodes[0]}]}]}), /diagrams\[0\]\.nodes\[1\]\.id：id 重复：boss/);
    assert.match(bad({diagrams: [{...diagram, links: [{from: 'boss', to: 'nobody'}]}]}), /diagrams\[0\]\.links\[0\]\.to：没有这个节点：nobody/);
    assert.match(bad({diagrams: [{...diagram, links: [{from: 'boss', to: 'boss'}]}]}), /两头不能是同一个节点/);
    assert.match(bad({diagrams: [{...diagram, nodes: [{...diagram.nodes[0], x: 0.5, y: 0.2}, diagram.nodes[1]]}]}), /diagrams\[0\]\.nodes：节点的 x、y 要么都写/);
    assert.match(bad({diagrams: [{...diagram, nodes: [{...diagram.nodes[0], x: 0.5}, diagram.nodes[1]]}]}), /diagrams\[0\]\.nodes\[0\]\.x：x、y 要一起写/);
    assert.match(bad({diagrams: [{...diagram, nodes: [{id: '老板', label: '老板'}, diagram.nodes[1]]}]}), /diagrams\[0\]\.nodes\[0\]\.id：id 用英文字母/);
  });

  test('headlines、music、sounds', () => {
    ok({headlines: [{startMs: 60000, lines: ['白字一行', '红字一行']}]});
    assert.match(bad({headlines: [{startMs: 0, lines: ['一', '二', '三']}]}), /headlines\[0\]\.lines：最多两行/);
    assert.match(bad({headlines: [{startMs: 5000, endMs: 1000, lines: ['一']}]}), /headlines\[0\]\.endMs/);
    ok({music: {src: 'assets/配乐.mp3', volume: 0.1}, sounds: [{atMs: 300, sound: 'whoosh'}, {atMs: 900, src: 'assets/叮.wav', volume: 0.5}]});
    assert.match(bad({music: {src: 'assets/配乐.mp4'}}), /music\.src：音频要是 mp3/);
    assert.match(bad({sounds: [{atMs: 0}]}), /sounds\[0\]\.sound：sound（内置音效）和 src（音频文件）写一个/);
    assert.match(bad({sounds: [{atMs: 0, sound: 'pop', src: 'a.wav'}]}), /sounds\[0\]\.sound/);
    assert.match(bad({sounds: [{atMs: 0, sound: 'boom'}]}), /sounds\[0\]\.sound/);
  });
});

describe('路径工具', () => {
  test('normalizeRelPath', () => {
    assert.equal(normalizeRelPath('cut/a-roll.mp4'), 'cut/a-roll.mp4');
    assert.equal(normalizeRelPath('./cut//a.mp4'), 'cut/a.mp4');
    assert.equal(normalizeRelPath('assets/x/../产品 图.jpg'), 'assets/产品 图.jpg');
    assert.equal(normalizeRelPath('../a.mp4'), null);
    assert.equal(normalizeRelPath('a/../../b.mp4'), null);
    assert.equal(normalizeRelPath('/abs/a.mp4'), null);
    assert.equal(normalizeRelPath('C:\\a.mp4'), null);
    assert.equal(normalizeRelPath('.'), null);
  });

  test('joinAssetUrl 逐段编码中文和空格', () => {
    assert.equal(
      joinAssetUrl('http://127.0.0.1:1234/', 'assets/产品 实拍.jpg'),
      'http://127.0.0.1:1234/assets/%E4%BA%A7%E5%93%81%20%E5%AE%9E%E6%8B%8D.jpg',
    );
    assert.equal(joinAssetUrl('http://h', './cut/a#1.mp4'), 'http://h/cut/a%231.mp4');
  });

  test('assetKind', () => {
    assert.equal(assetKind('a/B.JPG'), 'image');
    assert.equal(assetKind('a.webm'), 'video');
    assert.equal(assetKind('配乐.M4A'), 'audio');
    assert.equal(assetKind('a.txt'), null);
    assert.equal(assetKind('noext'), null);
  });
});

describe('loadJob', () => {
  let dir = '';
  const write = async (rel: string, content: string | object) => {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };
  const captions = [{text: '你好，', startMs: 0, endMs: 400, timestampMs: 200, confidence: null}];

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'vc-render-job-'));
    await write('cut/a-roll.mp4', 'video');
    await write('cut/captions.json', captions);
    await write('assets/产品 实拍.jpg', 'image');
  });
  after(() => rm(dir, {recursive: true, force: true}));

  test('解析出各文件的绝对路径', async () => {
    const props = await write('props.json', {
      aRoll: 'cut/a-roll.mp4',
      captions: './cut/captions.json',
      title: '标题',
      inserts: [{src: 'assets/产品 实拍.jpg', startMs: 0, endMs: 1000}],
    });
    const job = await loadJob(props, dir);
    assert.equal(job.files.aRoll, path.join(dir, 'cut', 'a-roll.mp4'));
    assert.equal(job.files.captions, path.join(dir, 'cut', 'captions.json'));
    assert.deepEqual(job.files.inserts, [path.join(dir, 'assets', '产品 实拍.jpg')]);
    assert.equal(job.captionCount, 1);
    assert.deepEqual(job.warnings, []);
  });

  test('--assets 可以是相对路径', async () => {
    const props = await write('props.json', {aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题'});
    const job = await loadJob(props, path.relative(process.cwd(), dir));
    assert.equal(job.assetsDir, dir);
  });

  test('文件不在就报哪个字段', async () => {
    const props = await write('props.json', {
      aRoll: 'cut/a-roll.mp4',
      captions: 'cut/captions.json',
      title: '标题',
      inserts: [{src: 'assets/没有.jpg', startMs: 0, endMs: 1000}],
    });
    await assert.rejects(loadJob(props, dir), (error: Error) => {
      assert.ok(error instanceof JobError);
      assert.match(error.message, /inserts\[0\]\.src：找不到文件 .*没有\.jpg/);
      return true;
    });
  });

  test('props 不是 JSON、字段不对、字幕格式不对', async () => {
    await assert.rejects(loadJob(await write('bad.json', '{'), dir), /不是合法 JSON/);
    await assert.rejects(loadJob(await write('p1.json', {aRoll: 'cut/a-roll.mp4'}), dir), /props 不对：\n {2}captions/);
    await write('cut/bad-captions.json', [{text: '缺时间'}]);
    const props = await write('p2.json', {aRoll: 'cut/a-roll.mp4', captions: 'cut/bad-captions.json', title: '标题'});
    await assert.rejects(loadJob(props, dir), /不是 Caption\[\]/);
  });

  test('--assets 不是目录', async () => {
    const props = await write('props.json', {aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题'});
    await assert.rejects(loadJob(props, path.join(dir, 'nope')), /--assets 不是目录/);
  });

  test('插入素材时间重叠给提示', async () => {
    const props = await write('props.json', {
      aRoll: 'cut/a-roll.mp4',
      captions: 'cut/captions.json',
      title: '标题',
      inserts: [
        {src: 'assets/产品 实拍.jpg', startMs: 0, endMs: 2000},
        {src: 'assets/产品 实拍.jpg', startMs: 1500, endMs: 3000, mode: 'pip'},
      ],
    });
    const job = await loadJob(props, dir);
    assert.equal(job.warnings.length, 1);
    assert.match(job.warnings[0]!, /时间重叠/);
  });

  test('风格：缺省 clean；STY-XXXX 读不到时报 style 字段', async () => {
    const props = await write('props.json', {aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题'});
    assert.equal((await loadJob(props, dir)).style.id, 'clean');
    const saved = process.env.VC_WORKSPACE;
    process.env.VC_WORKSPACE = dir;
    try {
      const sty = await write('p-sty.json', {aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题', style: 'STY-0007'});
      await assert.rejects(loadJob(sty, dir), /style：找不到风格文件 .*operations\/styles\/STY-0007\.json/);
      await write('operations/styles/STY-0007.json', {name: '模板七', base: 'business', overrides: {captions: {fontSize: 58}}});
      const job = await loadJob(sty, dir);
      assert.equal(job.style.id, 'STY-0007');
      assert.equal(job.style.spec.captions.fontSize, 58);
      assert.equal(job.style.spec.captions.background.type, 'bar');
    } finally {
      if (saved === undefined) delete process.env.VC_WORKSPACE;
      else process.env.VC_WORKSPACE = saved;
    }
  });

  test('字卡和插入素材时间重叠给提示', async () => {
    const props = await write('props.json', {
      aRoll: 'cut/a-roll.mp4',
      captions: 'cut/captions.json',
      title: '标题',
      inserts: [{src: 'assets/产品 实拍.jpg', startMs: 0, endMs: 2000, mode: 'pip'}],
      cards: [{startMs: 1500, endMs: 3000, items: ['一条']}],
    });
    const job = await loadJob(props, dir);
    assert.deepEqual(job.warnings, ['cards[0] 和插入素材 assets/产品 实拍.jpg 时间重叠，字卡和画中画会叠在一起']);
  });

  test('配乐和音效文件：解析路径，找不到报字段', async () => {
    await write('assets/配乐.mp3', 'audio');
    const props = await write('p-audio.json', {
      aRoll: 'cut/a-roll.mp4',
      captions: 'cut/captions.json',
      title: '标题',
      music: {src: 'assets/配乐.mp3'},
      sounds: [{atMs: 0, sound: 'pop'}, {atMs: 100, src: 'assets/配乐.mp3'}],
    });
    const job = await loadJob(props, dir);
    assert.equal(job.files.music, path.join(dir, 'assets', '配乐.mp3'));
    assert.deepEqual(job.files.sounds, [path.join(dir, 'assets', '配乐.mp3')]);
    const missing = await write('p-audio2.json', {aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '标题', sounds: [{atMs: 0, src: 'assets/没有.wav'}]});
    await assert.rejects(loadJob(missing, dir), /sounds\[0\]\.src：找不到文件/);
  });

  test('钩子叠排的强调大字和资料同时出现给提示', async () => {
    const saved = process.env.VC_WORKSPACE;
    process.env.VC_WORKSPACE = dir;
    try {
      await write('operations/styles/STY-0008.json', {name: '叠排', base: 'clean', overrides: {pop: {placement: 'belowCaptions'}}});
      const props = await write('p-hook.json', {
        aRoll: 'cut/a-roll.mp4',
        captions: 'cut/captions.json',
        title: '标题',
        style: 'STY-0008',
        highlights: [{text: '词', startMs: 1000, endMs: 1200, pop: true}],
        cards: [{startMs: 1500, endMs: 3000, items: ['一条']}],
      });
      const job = await loadJob(props, dir);
      assert.deepEqual(job.warnings, ['highlights[0] 的强调大字压在字幕下方（风格 pop.placement 是 belowCaptions），和 cards[0] 同时出现会挤在一起']);
    } finally {
      if (saved === undefined) delete process.env.VC_WORKSPACE;
      else process.env.VC_WORKSPACE = saved;
    }
  });

  test('resolveAsset 拒绝跑出目录的路径和目录', async () => {
    await assert.rejects(resolveAsset(dir, '../x.mp4', 'aRoll'), /不能用 \.\. 跑出去/);
    await assert.rejects(resolveAsset(dir, 'cut', 'aRoll'), /不是文件/);
  });
});

describe('命令行参数', () => {
  test('正常参数', () => {
    const args = parseCliArgs(['--props', 'p.json', '--assets=edit', '--out', 'final/成片-v001.mp4', '--cover', 'c.jpg']);
    assert.deepEqual(args, {kind: 'render', props: 'p.json', assets: 'edit', out: 'final/成片-v001.mp4', cover: 'c.jpg', verbose: false});
  });

  test('缺参数、未知参数、扩展名不对', () => {
    assert.throws(() => parseCliArgs(['--props', 'p.json']), /缺少参数：--assets、--out/);
    assert.throws(() => parseCliArgs(['--props', 'p', '--assets', 'a', '--out', 'o.mp4', '--fps', '60']), UsageError);
    assert.throws(() => parseCliArgs(['--props', 'p', '--assets', 'a', '--out', 'o.mov']), /--out 要是 \.mp4/);
    assert.throws(() => parseCliArgs(['--props', 'p', '--assets', 'a', '--out', 'o.mp4', '--cover', 'c.png']), /--cover 要是 \.jpg/);
  });

  test('--preview 的 --layout', () => {
    assert.deepEqual(parseCliArgs(['--preview', '--style', 'clean', '--out', 'p.jpg', '--layout', 'avatar']), {
      kind: 'preview',
      style: 'clean',
      out: 'p.jpg',
      frame: undefined,
      atMs: undefined,
      layout: 'avatar',
      verbose: false,
    });
    assert.equal((parseCliArgs(['--preview', '--style', 'clean', '--out', 'p.jpg']) as {layout: string}).layout, 'full');
    assert.throws(() => parseCliArgs(['--preview', '--style', 'clean', '--out', 'p.jpg', '--layout', 'grid']), /--layout 要是 avatar 或 split/);
    assert.throws(() => parseCliArgs(['--props', 'p', '--assets', 'a', '--out', 'o.mp4', '--layout', 'avatar']), /只用于 --preview/);
  });

  test('--prepare 和 --help', () => {
    assert.deepEqual(parseCliArgs(['--prepare']), {kind: 'prepare', verbose: false});
    assert.deepEqual(parseCliArgs(['-h']), {kind: 'help'});
  });
});

describe('浏览器和用量', () => {
  test('平台名和 chromeMode', () => {
    assert.equal(chromePlatform('darwin', 'arm64'), 'mac-arm64');
    assert.equal(chromePlatform('linux', 'x64'), 'linux64');
    assert.equal(chromePlatform('linux', 'arm64'), 'linux-arm64');
    assert.equal(guessChromeMode('/usr/bin/chromium'), 'chrome-for-testing');
    assert.equal(guessChromeMode('/x/chrome-headless-shell'), 'headless-shell');
  });

  test('有 .video-core/ 才记用量', async () => {
    const ws = await mkdtemp(path.join(os.tmpdir(), 'vc-render-ws-'));
    const saved = process.env.VC_WORKSPACE;
    process.env.VC_WORKSPACE = ws;
    try {
      assert.equal(await recordUsage({seconds: 12.5, durationMs: 30000}), null);
      await mkdir(path.join(ws, '.video-core'));
      const now = new Date('2026-10-27T08:00:00Z');
      const file = await recordUsage({seconds: 12.5, durationMs: 30000}, now);
      assert.equal(file, path.join(ws, '.video-core', 'usage.jsonl'));
      await recordUsage({seconds: 3, durationMs: 1000}, now);
      const lines = (await import('node:fs/promises').then((fs) => fs.readFile(file!, 'utf8'))).trim().split('\n');
      assert.equal(lines.length, 2);
      assert.deepEqual(JSON.parse(lines[0]!), {ts: '2026-10-27T16:00:00+08:00', kind: 'render', seconds: 12.5, durationMs: 30000});
    } finally {
      if (saved === undefined) delete process.env.VC_WORKSPACE;
      else process.env.VC_WORKSPACE = saved;
      await rm(ws, {recursive: true, force: true});
    }
  });

  test('缓存先找 VC_RENDER_CACHE，--prepare 时只认目标目录', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vc-render-cache-'));
    const saved = process.env.VC_RENDER_CACHE;
    process.env.VC_RENDER_CACHE = dir;
    try {
      assert.equal(cacheCandidates()[0], dir);
      await mkdir(path.join(dir, 'bundle', 'k'), {recursive: true});
      const exists = async (p: string) => (await import('node:fs/promises').then((fs) => fs.stat(p))).isDirectory();
      const safe = (p: string) => exists(p).catch(() => false);
      assert.equal(await findCached(path.join('bundle', 'k'), safe), path.join(dir, 'bundle', 'k'));
      assert.equal(await findCached(path.join('bundle', 'k'), safe, path.join(dir, 'other')), null);
    } finally {
      if (saved === undefined) delete process.env.VC_RENDER_CACHE;
      else process.env.VC_RENDER_CACHE = saved;
      await rm(dir, {recursive: true, force: true});
    }
  });

  test('VC_RENDER_CACHE_READONLY 最先查、从不往里写，也不往包目录写', async () => {
    const ro = await mkdtemp(path.join(os.tmpdir(), 'vc-render-ro-'));
    const rw = await mkdtemp(path.join(os.tmpdir(), 'vc-render-rw-'));
    const saved = {ro: process.env.VC_RENDER_CACHE_READONLY, rw: process.env.VC_RENDER_CACHE};
    process.env.VC_RENDER_CACHE_READONLY = ro;
    process.env.VC_RENDER_CACHE = rw;
    try {
      assert.equal(readonlyCacheDir(), ro);
      assert.deepEqual(cacheCandidates().slice(0, 2), [ro, rw]);
      assert.ok(!writableCandidates().includes(ro));
      assert.ok(!writableCandidates().includes(path.join(PKG_ROOT, '.cache')));
      assert.equal(await writableCacheDir(), rw);
      await mkdir(path.join(ro, 'bundle', 'k'), {recursive: true});
      await mkdir(path.join(rw, 'bundle', 'k'), {recursive: true});
      const safe = (p: string) => import('node:fs/promises').then((fs) => fs.stat(p)).then((s) => s.isDirectory(), () => false);
      assert.equal(await findCached(path.join('bundle', 'k'), safe), path.join(ro, 'bundle', 'k'));
      // 只读目录和可写目录是同一个时也不当可写
      process.env.VC_RENDER_CACHE = ro;
      assert.ok(!writableCandidates().includes(ro));
      delete process.env.VC_RENDER_CACHE_READONLY;
      assert.equal(readonlyCacheDir(), null);
      assert.ok(writableCandidates().includes(path.join(PKG_ROOT, '.cache')));
    } finally {
      for (const [k, v] of [['VC_RENDER_CACHE_READONLY', saved.ro], ['VC_RENDER_CACHE', saved.rw]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await rm(ro, {recursive: true, force: true});
      await rm(rw, {recursive: true, force: true});
    }
  });

  test('isoBeijing', () => {
    assert.equal(isoBeijing(new Date('2026-12-31T20:30:05.999Z')), '2027-01-01T04:30:05+08:00');
  });
});
