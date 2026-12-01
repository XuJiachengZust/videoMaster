// 造测试素材：用 ffmpeg 生成竖屏、横屏两段“口播”（测试图案 + 正弦音），一张图、一张竖图、一小段视频，
// 手写 Caption[] 字幕和两份 props.json。只测包装，不需要像样的口播。
// 另有 showcase：版式（头像、上下分屏）、带标注的截图、带标记和印章的字卡、进度标签、关系图、顶部大字、配乐和音效，
// 配一个仿对标视频的客户模板 STY-0001（在 <目录>/showcase/ws/operations/styles/，渲染时 VC_WORKSPACE 指过去）；
// templates：新片型 quote-cards、data-cards（配音是正弦音，四种内置风格各一份）；
// cnt0005：仿 CNT-0005 的口播包装（艺术字标题、头像版式里的原文摘录卡、客户模板 STY-0004，在 <目录>/cnt0005/ws/）。
//
//   node test/fixtures.ts <目录>      生成到 <目录>/portrait、landscape、showcase、templates、cnt0005
import {execFile} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import type {Caption} from '../src/lib/captions.ts';

const run = promisify(execFile);

const ffmpeg = (args: string[]) => run('ffmpeg', ['-y', '-v', 'error', ...args]);

const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'];
const AAC = ['-c:a', 'aac', '-b:a', '128k'];

const makeTalk = (file: string, size: string, seconds: number, pattern: string, freq: number) =>
  ffmpeg([
    '-f', 'lavfi', '-i', `${pattern}=size=${size}:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `aevalsrc=0.25*sin(2*PI*${freq}*t)*(0.6+0.4*sin(2*PI*3*t)):s=48000:d=${seconds}`,
    ...H264, ...AAC, '-shortest', '-movflags', '+faststart', file,
  ]);

// 一句一句排时间：每个词 [文字, 毫秒]，词间留 40ms，句子之间按 pause 留空
const timeline = (sentences: {words: [string, number][]; pause: number}[], startMs = 300): Caption[] => {
  const captions: Caption[] = [];
  let t = startMs;
  for (const sentence of sentences) {
    for (const [text, ms] of sentence.words) {
      captions.push({text, startMs: t, endMs: t + ms, timestampMs: t + Math.round(ms / 2), confidence: null});
      t += ms + 40;
    }
    t += sentence.pause;
  }
  return captions;
};

export const PORTRAIT_CAPTIONS = timeline([
  {words: [['大家好，', 520], ['今天', 300], ['聊', 180], ['一个', 260], ['老板', 300], ['都', 160], ['关心', 300], ['的', 120], ['问题。', 380]], pause: 200},
  {words: [['为什么', 380], ['你', 160], ['拍了', 260], ['一百条', 420], ['口播，', 420]], pause: 100},
  {words: [['还是', 260], ['没有', 260], ['客户', 300], ['来', 160], ['找你？', 420]], pause: 1000},
  {words: [['其实', 300], ['问题', 300], ['不在', 260], ['拍得', 260], ['多不多，', 460]], pause: 100},
  {words: [['而在', 280], ['开头', 320], ['三秒', 360], ['有没有', 380], ['抓住', 300], ['人。', 300]], pause: 200},
  {words: [['所以，', 380], ['下次', 280], ['拍', 160], ['之前，', 360], ['先', 160], ['把', 120], ['开头', 300], ['写清楚。', 520]], pause: 0},
]);

export const LANDSCAPE_CAPTIONS = timeline([
  {words: [['用', 160], ['AI', 300], ['写', 160], ['方案，', 400]], pause: 100},
  {words: [['三个', 300], ['步骤', 300], ['就', 160], ['够了。', 380]], pause: 200},
  {words: [['第一步', 420], ['先', 160], ['把', 120], ['需求', 300], ['说清楚，', 460]], pause: 100},
  {words: [['第二步', 420], ['给', 160], ['它', 160], ['看', 160], ['例子。', 380]], pause: 0},
]);

const findWord = (captions: Caption[], text: string) => {
  const hit = captions.find((c) => c.text.startsWith(text));
  if (!hit) throw new Error(`字幕里没有 ${text}`);
  return hit;
};

// 四种内置风格各一份竖屏小样：同一套素材，只换 style
export const STYLE_SAMPLES = ['clean', 'knowledge', 'variety', 'business'] as const;

export const makeFixtures = async (root: string) => {
  const portrait = path.join(root, 'portrait');
  const landscape = path.join(root, 'landscape');
  for (const dir of [portrait, landscape]) {
    await mkdir(path.join(dir, 'cut'), {recursive: true});
    await mkdir(path.join(dir, 'assets'), {recursive: true});
  }

  await Promise.all([
    makeTalk(path.join(portrait, 'cut', 'a-roll.mp4'), '1080x1920', 15, 'testsrc2', 220),
    makeTalk(path.join(landscape, 'cut', 'a-roll.mp4'), '1920x1080', 8, 'testsrc', 330),
    // 横图（4:3）：全屏插入
    ffmpeg(['-f', 'lavfi', '-i', 'gradients=size=1200x900:c0=0xff7a1a:c1=0x1e3a8a:c2=0x22c55e:x0=0:y0=0:x1=1200:y1=900:nb_colors=3:seed=7', '-frames:v', '1', path.join(portrait, 'assets', '产品 实拍.jpg')]),
    // 竖图（3:4）：画中画
    ffmpeg(['-f', 'lavfi', '-i', 'mandelbrot=size=900x1200:rate=1', '-frames:v', '1', path.join(landscape, 'assets', 'chart.png')]),
    // 横屏小视频：画中画和全屏各用一次
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3', ...H264, ...AAC, '-shortest', path.join(portrait, 'assets', 'clip.mp4')]),
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=3', ...H264, path.join(landscape, 'assets', 'demo.mp4')]),
  ]);

  await writeFile(path.join(portrait, 'cut', 'captions.json'), JSON.stringify(PORTRAIT_CAPTIONS, null, 1));
  await writeFile(path.join(landscape, 'cut', 'captions.json'), JSON.stringify(LANDSCAPE_CAPTIONS, null, 1));

  const hundred = findWord(PORTRAIT_CAPTIONS, '一百条');
  const opening = findWord(PORTRAIT_CAPTIONS, '开头');
  const seconds = findWord(PORTRAIT_CAPTIONS, '三秒');
  const portraitProps = {
    aRoll: 'cut/a-roll.mp4',
    captions: 'cut/captions.json',
    title: '拍了一百条口播没客户？',
    subtitle: '问题出在开头三秒',
    highlights: [
      {text: '一百条', startMs: hundred.startMs, endMs: hundred.endMs},
      {text: '开头三秒', startMs: opening.startMs, endMs: seconds.endMs, pop: true},
    ],
    inserts: [
      {src: 'assets/产品 实拍.jpg', startMs: 4200, endMs: 6400, mode: 'full', caption: '门店实拍'},
      {src: 'assets/clip.mp4', startMs: 8800, endMs: 11000, mode: 'pip', caption: '客户反馈'},
    ],
    cards: [
      {startMs: 6600, endMs: 8700, number: '3 秒', title: '开头定生死', items: ['先说结论', '再给数字', '最后给理由']},
      {startMs: 11300, endMs: 14000, title: '下次这样拍', items: ['先把开头写清楚', '一句话说一个点']},
    ],
    outro: {text: '关注我，下期讲开头怎么写', durationMs: 2000},
    brand: {name: '老周讲经营', color: '#FF7A1A'},
    cover: {title: '口播没客户？先改开头三秒', atMs: 1500},
  };

  const steps = findWord(LANDSCAPE_CAPTIONS, '步骤');
  const landscapeProps = {
    aRoll: 'cut/a-roll.mp4',
    captions: 'cut/captions.json',
    title: '用AI写方案只要三步',
    highlights: [{text: 'AI', startMs: 0, endMs: 1200}, {text: '三个步骤', startMs: 1200, endMs: steps.endMs, pop: true}],
    inserts: [
      {src: 'assets/chart.png', startMs: 3000, endMs: 5000, mode: 'pip'},
      {src: 'assets/demo.mp4', startMs: 5600, endMs: 7400, mode: 'full', caption: '操作演示'},
    ],
    outro: {text: '关注我，带你把 AI 用进日常工作', durationMs: 1500},
    brand: {color: '#1E3A8A'},
  };

  await writeFile(path.join(portrait, 'props.json'), JSON.stringify(portraitProps, null, 2));
  for (const style of STYLE_SAMPLES) {
    // 不给品牌色，看各风格自己的配色
    await writeFile(path.join(portrait, `props-${style}.json`), JSON.stringify({...portraitProps, style, brand: {name: '老周讲经营'}}, null, 2));
  }
  await writeFile(path.join(landscape, 'props.json'), JSON.stringify(landscapeProps, null, 2));
  const showcase = await makeShowcase(path.join(root, 'showcase'), portrait);
  const templates = await makeTemplates(path.join(root, 'templates'));
  const cnt0005 = await makeCnt0005(path.join(root, 'cnt0005'), portrait);
  return {portrait, landscape, showcase, templates, cnt0005};
};

// 仿对标视频的客户模板：暗调、青色关键词、红色要害词和强调大字、钩子叠排、开头逐词出字、等宽标签、四角括角、自动音效
export const SHOWCASE_STYLE = {
  name: '暗调科技口播（测试）',
  base: 'clean',
  overrides: {
    fonts: {label: 'mono'},
    colors: {accent: '#22D3EE', accent2: '#FF3B30'},
    captions: {y: 1330, highlightColor: 'accent', alertColor: '#FF3B30', stroke: {width: 0}, shadow: 'soft', reveal: {type: 'word', untilMs: 3000}},
    pop: {placement: 'belowCaptions', look: 'flower', color: '#FF3B30', stroke: {color: '#FFFFFF', width: 0}, rotate: 0, fontSize: 150, kicker: {color: '#E5E7EB', fontSize: 40}},
    inserts: {pip: {frame: 'corners', borderColor: 'accent', borderWidth: 4, radius: 8}},
    marks: {color: 'accent', alertColor: '#FF3B30', stamp: {color: '#9CA3AF'}},
    headline: {lastLineColor: '#FF3B30', background: {type: 'none'}},
    audio: {sfx: {pop: 'whoosh', card: 'swish', insert: 'swish', mark: 'click', stamp: 'stamp', step: 'ding', layout: 'whoosh'}},
    grade: {brightness: 0.85, contrast: 1.1, saturation: 0.9, vignette: 0.5, tint: '#1E3A8A', tintOpacity: 0.25},
  },
};

const makeShowcase = async (dir: string, portrait: string) => {
  await mkdir(path.join(dir, 'cut'), {recursive: true});
  await mkdir(path.join(dir, 'assets'), {recursive: true});
  await mkdir(path.join(dir, 'ws', 'operations', 'styles'), {recursive: true});
  // 一张“截图”：白底上几块灰条当文字，一块蓝色当按钮
  const bars = [80, 200, 260, 320, 460, 520, 580, 720, 780]
    .map((y, i) => `drawbox=x=60:y=${y}:w=${i % 3 === 0 ? 520 : 760}:h=${i % 3 === 0 ? 56 : 30}:color=0x${i % 3 === 0 ? '333333' : 'BBBBBB'}:t=fill`)
    .join(',');
  await Promise.all([
    run('cp', [path.join(portrait, 'cut', 'a-roll.mp4'), path.join(dir, 'cut', 'a-roll.mp4')]),
    ffmpeg(['-f', 'lavfi', '-i', `color=c=white:s=900x1000,${bars},drawbox=x=60:y=880:w=300:h=70:color=0x2563EB:t=fill`, '-frames:v', '1', path.join(dir, 'assets', '截图.png')]),
    // 配乐：两个和弦来回换，10 秒，循环着用
    ffmpeg(['-f', 'lavfi', '-i', 'aevalsrc=0.2*(sin(2*PI*220*t)+sin(2*PI*277*t)+sin(2*PI*330*t))*(0.6+0.4*sin(2*PI*0.5*t)):s=44100:d=10', '-c:a', 'libmp3lame', '-b:a', '96k', path.join(dir, 'assets', '配乐.mp3')]),
  ]);
  await writeFile(path.join(dir, 'cut', 'captions.json'), JSON.stringify(PORTRAIT_CAPTIONS, null, 1));
  await writeFile(path.join(dir, 'ws', 'operations', 'styles', 'STY-0001.json'), JSON.stringify(SHOWCASE_STYLE, null, 2));
  const hundred = findWord(PORTRAIT_CAPTIONS, '一百条');
  const customers = findWord(PORTRAIT_CAPTIONS, '客户');
  const props = {
    style: 'STY-0001',
    aRoll: 'cut/a-roll.mp4',
    captions: 'cut/captions.json',
    title: '拍了一百条口播没客户？',
    subtitle: '老板必看',
    highlights: [
      {text: '一百条', startMs: hundred.startMs, endMs: hundred.endMs, pop: true, kicker: '近期新闻', tone: 'alert'},
      {text: '客户', startMs: customers.startMs, endMs: customers.endMs},
    ],
    layouts: [
      {startMs: 3600, endMs: 9000, mode: 'avatar'},
      {startMs: 9000, endMs: 14200, mode: 'split'},
    ],
    progress: {startMs: 3800, endMs: 9000, items: [{text: '交付', atMs: 3800}, {text: '权限', atMs: 6000}, {text: '验收', atMs: 7800}]},
    inserts: [
      {
        src: 'assets/截图.png',
        startMs: 3900,
        endMs: 6300,
        mode: 'pip',
        source: '来源：example.com 2026-10-21',
        annotations: [
          {type: 'box', x: 0.04, y: 0.05, w: 0.62, h: 0.1, atMs: 4300},
          {type: 'dashed', x: 0.04, y: 0.42, w: 0.9, h: 0.1, atMs: 4800},
          {type: 'check', x: 0.75, y: 0.17, w: 0.12, h: 0.12, atMs: 5200},
          {type: 'stamp', x: 0.45, y: 0.66, w: 0.5, h: 0.25, text: '拍板', tone: 'alert', atMs: 5600},
        ],
      },
    ],
    cards: [
      {
        startMs: 6400,
        endMs: 8900,
        label: '01 交付',
        title: '交付清单',
        items: ['需求说明', {text: '权限开通', mark: 'lock'}, {text: '验收标准', mark: 'missing', atMs: 7400}, {text: '上线', mark: 'check', atMs: 7800}],
        stamp: {text: '草稿 待审核', atMs: 8200},
      },
    ],
    diagrams: [
      {
        startMs: 9300,
        endMs: 14200,
        title: '谁管谁',
        nodes: [
          {id: 'boss', label: '老板', kind: 'person'},
          {id: 'w', label: '写稿员工', kind: 'ai'},
          {id: 'e', label: '剪辑员工', kind: 'ai'},
          {id: 'doc', label: '交付物', kind: 'doc'},
        ],
        links: [
          {from: 'boss', to: 'w', label: '派活'},
          {from: 'boss', to: 'e', label: '派活'},
          {from: 'w', to: 'doc', dashed: true},
          {from: 'e', to: 'doc', label: '验收'},
        ],
      },
    ],
    headlines: [{startMs: 12000, lines: ['老板只管拍板', '剩下交给员工']}],
    music: {src: 'assets/配乐.mp3'},
    sounds: [{atMs: 300, sound: 'whoosh'}],
  };
  await writeFile(path.join(dir, 'props.json'), JSON.stringify(props, null, 2));
  return dir;
};

// 一张“文件截图”：白底、标题条、几行灰条当正文，一行黄色高亮
const makeDocShot = (file: string) => {
  const rows = [190, 250, 310, 400, 460, 520, 610, 670]
    .map((y, i) => `drawbox=x=70:y=${y}:w=${i % 3 === 2 ? 480 : 760}:h=26:color=0x9CA3AF:t=fill`)
    .join(',');
  return ffmpeg([
    '-f', 'lavfi', '-i', `color=c=white:s=900x760,drawbox=x=70:y=70:w=560:h=60:color=0x1F2937:t=fill,${rows}`,
    '-frames:v', '1', file,
  ]);
};

export const VOICE_CAPTIONS = timeline([
  {words: [['先看', 300], ['原文', 360], ['怎么说。', 480]], pause: 400},
  {words: [['平均', 320], ['每天', 300], ['十二种', 420], ['以上', 300], ['食物，', 420]], pause: 200},
  {words: [['每周', 300], ['二十五种', 480], ['以上。', 420]], pause: 600},
  {words: [['再看', 300], ['警示', 320], ['用语：', 420]], pause: 200},
  {words: [['保健食品', 520], ['不是', 300], ['药物。', 420]], pause: 0},
]);

const QUOTE_CARDS = [
  {
    startMs: 1800,
    endMs: 5600,
    label: '原文摘录',
    org: '中国营养学会',
    heading: '《中国居民膳食指南（2022）》',
    lines: ['平均每天摄入12种以上食物，每周25种以上，合理搭配。', '食物多样是平衡膳食模式的基本原则。'],
    footnote: '据新华网转引（2026-03-10）',
    source: '中国营养学会《中国居民膳食指南（2022）》',
    marks: [
      {text: '12种以上', type: 'circle', atMs: 2600},
      {text: '每周25种以上', type: 'highlight', atMs: 3300},
      {text: '平衡膳食', type: 'underline', atMs: 4100},
    ],
  },
  {
    startMs: 5600,
    endMs: 9000,
    label: '截图',
    image: 'assets/文件截图.png',
    source: '来源：市场监管总局网站 2026-10-21',
    marks: [
      {type: 'box', x: 0.06, y: 0.07, w: 0.65, h: 0.12, atMs: 6100},
      {type: 'highlight', x: 0.06, y: 0.5, w: 0.88, h: 0.08, atMs: 6700},
      {type: 'strike', x: 0.06, y: 0.79, w: 0.6, h: 0.06, atMs: 7300},
    ],
    stamp: {text: '官方原文', atMs: 7900},
  },
];

const DATA_CARDS = [
  {startMs: 1800, endMs: 4600, label: '2025 年报', title: '全年营收', value: {number: 1280.5, prefix: '¥', suffix: '万'}, change: {value: 37.2, label: '同比'}, source: '来源：公司 2025 年报'},
  {
    startMs: 4600,
    endMs: 9000,
    title: '三家门店的客单价',
    compare: [
      {label: '老店', value: 86},
      {label: '新店', value: 132, highlight: true},
      {label: '线上', value: 58},
    ],
    unit: '元',
    change: {value: -12, label: '线上比去年'},
    note: '新店客单价最高，线上在往下掉',
  },
];

const makeTemplates = async (dir: string) => {
  await mkdir(path.join(dir, 'assets'), {recursive: true});
  await Promise.all([
    // 配音：9 秒“说话声”（调幅的正弦音）
    ffmpeg(['-f', 'lavfi', '-i', 'aevalsrc=0.25*sin(2*PI*196*t)*(0.55+0.45*sin(2*PI*4*t)):s=48000:d=9', '-c:a', 'pcm_s16le', path.join(dir, 'assets', '配音.wav')]),
    makeDocShot(path.join(dir, 'assets', '文件截图.png')),
  ]);
  await writeFile(path.join(dir, 'captions.json'), JSON.stringify(VOICE_CAPTIONS, null, 1));
  const common = {voice: {src: 'assets/配音.wav'}, captions: 'captions.json', outro: {text: '关注我，用数据说话', durationMs: 1000}, brand: {name: '老周讲经营'}};
  for (const style of STYLE_SAMPLES) {
    await writeFile(
      path.join(dir, `quote-${style}.json`),
      JSON.stringify({template: 'quote-cards', style, title: '原文到底怎么说', subtitle: '看原文', ...common, cards: QUOTE_CARDS, cover: {title: '原文怎么说'}}, null, 2),
    );
    await writeFile(
      path.join(dir, `data-${style}.json`),
      JSON.stringify({template: 'data-cards', style, title: '一年的账算清楚', ...common, cards: DATA_CARDS}, null, 2),
    );
  }
  return dir;
};

// 仿 CNT-0005 当时自建工程做的：艺术字（站酷快乐体）标题和字幕、薄荷配色，原文出现时真人缩到右上角，
// 原文摘录纸从下面进来，说到哪句框哪句，最后盖章；这里只靠风格（STY-0004）和 props 做出来
export const CNT0005_STYLE = {
  name: '薄荷清新（测试）',
  base: 'knowledge',
  overrides: {
    fonts: {title: 'kuaile', body: 'kuaile', label: 'sans'},
    colors: {accent: '#2DB46E', accent2: '#FFA94D'},
    captions: {color: '#1F4D3A', highlightColor: 'accent', background: {color: '#FFFFFF', opacity: 0.92}},
    stage: {background: {type: 'solid', color: '#F4FCF7', color2: 'transparent', glow: 'transparent'}, avatar: {x: 900, y: 360, size: 240, border: {color: '#FFFFFF', width: 6}}},
    quote: {font: 'sans', ink: '#1F2A24', muted: '#6B7C72', accent: 'accent', highlight: 'accent2', backdrop: '#F4FCF7', backdropOpacity: 0.85},
    marks: {color: 'accent2', stamp: {color: 'accent'}},
  },
};

const makeCnt0005 = async (dir: string, portrait: string) => {
  await mkdir(path.join(dir, 'cut'), {recursive: true});
  await mkdir(path.join(dir, 'ws', 'operations', 'styles'), {recursive: true});
  await run('cp', [path.join(portrait, 'cut', 'a-roll.mp4'), path.join(dir, 'cut', 'a-roll.mp4')]);
  await writeFile(path.join(dir, 'cut', 'captions.json'), JSON.stringify(PORTRAIT_CAPTIONS, null, 1));
  await writeFile(path.join(dir, 'ws', 'operations', 'styles', 'STY-0004.json'), JSON.stringify(CNT0005_STYLE, null, 2));
  const props = {
    style: 'STY-0004',
    aRoll: 'cut/a-roll.mp4',
    captions: 'cut/captions.json',
    title: '保健品买之前，先问这三个问题',
    highlights: [{text: '一百条', startMs: findWord(PORTRAIT_CAPTIONS, '一百条').startMs, endMs: findWord(PORTRAIT_CAPTIONS, '一百条').endMs, pop: true}],
    layouts: [{startMs: 4200, endMs: 10200, mode: 'avatar'}],
    quotes: [
      {
        startMs: 4400,
        endMs: 10000,
        label: '原文摘录',
        org: '中国营养学会',
        heading: '《中国居民膳食指南（2022）》',
        lines: ['平均每天摄入12种以上食物，', '每周25种以上，合理搭配。'],
        footnote: '据新华网转引（2026-03-10）',
        source: '中国营养学会《中国居民膳食指南（2022）》',
        marks: [
          {text: '平均每天摄入12种以上食物', type: 'box', atMs: 5400},
          {text: '每周25种以上', type: 'highlight', atMs: 6800},
        ],
        stamp: {text: '官方原文', atMs: 8200},
      },
    ],
    cards: [{startMs: 10600, endMs: 14000, label: '问题 01', title: '你真的缺吗', items: ['先调好三餐', '再谈补']}],
    outro: {text: '关注我，吃饭和营养的事，我用大白话讲给你听', durationMs: 1500},
    cover: {title: '保健品你真缺吗', atMs: 1500},
  };
  await writeFile(path.join(dir, 'props.json'), JSON.stringify(props, null, 2));
  return dir;
};

// 直接运行时（Node 23 还没有 import.meta.main）
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    process.stderr.write('用法：node test/fixtures.ts <目录>\n');
    process.exit(2);
  }
  const dirs = await makeFixtures(path.resolve(target));
  process.stdout.write(JSON.stringify(dirs) + '\n');
}
