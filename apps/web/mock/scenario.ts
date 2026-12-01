// mock 的剧本。
// 主线（新对话里开新视频）：选题 decision 卡 → 口播稿（确认卡）→ 录制指引 → 收素材剪辑交付成片（确认卡）→ 确认。
// 另有几句面板按钮会发的话（设默认风格、生成预览、拆模板、换风格），在任何会话里都认。
// 回复和文件的写法照真实数字员工的（文件路径用反引号，稿子有“完整口播”一节，录制指引有“分段提词稿”一节）。
import type { ContentItem, DecisionOption } from '../src/api/types.ts';

export interface TurnCtx {
  text: string;
  attachments: string[];
  /** 输入框里的引用标签（docs/mvp.md“一键加入对话”） */
  refs: { type: string; id?: string; path?: string; label?: string; atMs?: number; text?: string }[];
  /** 动作标签（mock 当 runner，用自己的表定 label） */
  intent?: { type: string; label: string };
  /** 点卡片带来的选项 */
  optionId?: string;
  /** 本会话这条内容的编号，比如 CNT-0001 */
  cid: string;
  wait(ms: number): Promise<void>;
  say(text: string): void;
  status(text: string): void;
  system(text: string): void;
  tool(name: string, summary: string, result?: string, isError?: boolean): Promise<void>;
  /** 协作员工；child 是它派出的嵌套协作员工（事件带 parentId） */
  agent(name: string, activities: string[], summary: string, child?: { name: string; activities: string[]; summary: string }): Promise<void>;
  /** 开一个决策（写决策页、进决策列表）并出卡；snapshot 是要抄进决策页的成果文件；content 为 null 时不挂视频 */
  decision(d: { kind: '选题' | '脚本' | '成片' | '其他'; title: string; question: string; options: DecisionOption[]; allowText?: boolean; snapshot?: string[]; content?: string | null; styleTarget?: string }): void;
  content(c: Partial<ContentItem>): void;
  deliver(): void;
  writeFile(path: string, text: string): void;
  render(seconds: number): void;
  attachmentPath(id: string): string | undefined;
  /** 这一轮结束（turn_end）之后发一条 compare 事件：改前改后的图（工作区相对路径） */
  compare(frame: number, before: string, after: string): void;
}

/** 返回 false 表示这一步没走完（比如还没传素材、客户要改），下次还停在这一步。 */
export type Step = (c: TurnCtx) => Promise<boolean | void>;

/** 确认类决策只有一个选项 confirm；没点它、文字里也没说确认，就当是修改意见。 */
const confirmed = (c: TurnCtx) => c.optionId === 'confirm' || (/确认|可以|没问题/.test(c.text) && !/不|改/.test(c.text));

const dir = (c: TurnCtx) => `operations/contents/${c.cid}`;

const topic: Step = async (c) => {
  c.content({ title: '新视频（选题中）', stage: '选题', status: '进行中', next: '选一个方向' });
  c.status('正在了解你的行业');
  await c.tool('Read', '读取 operations/ips/IP-0001.md', '定位：工业设备，老板本人出镜');
  await c.tool('WebSearch', '搜索：工业设备 售后 短视频', '找到 18 条');
  c.say('先看了你的定位和同行最近在讲什么，再挑几个适合你本人出镜讲的方向。');
  await c.agent('选题调研', ['读取 operations/ips/IP-0001.md', '搜索：中小企业老板 口播 热门话题', '对比 6 条同行爆款的开头', '整理 3 个方向'], '给出 3 个方向');
  c.status('正在整理选题');
  c.writeFile(`${dir(c)}/topics.md`, '# 选题对比\n\n| 方向 | 为什么能火 | 适合 |\n| --- | --- | --- |\n| 售后是我们的护城河 | 有具体的人和事 | 涨粉 |\n| 采购设备最常踩的三个坑 | 客户最常问，干货 | 收藏转发 |\n| 做企业第十年 | 个人故事 | 账号第一条 |\n\n**推荐**：售后是我们的护城河。\n');
  await c.wait(900);
  c.say(
    [
      '我挑了三个能拍的方向，推荐 **A「售后是我们的护城河」**。',
      '',
      '- **A**：讲一个凌晨两点赶去客户工厂修设备的真事，落到“卖设备只是开始”。同行很少讲售后，容易记住。',
      '- **B**：采购设备最常踩的三个坑。客户最常问的问题，干货型，适合收藏转发。',
      '- **C**：做企业第十年。个人故事，拉近距离，适合做账号的第一条。',
      '',
      `三个方向的对比写在 \`${dir(c)}/topics.md\`。`,
    ].join('\n'),
  );
  c.decision({
    kind: '选题',
    snapshot: [`${dir(c)}/topics.md`],
    title: '选题',
    question: '这条拍哪个？',
    options: [
      { id: 'A', label: '售后是我们的护城河', detail: '凌晨两点抢修的真事，落到“卖设备只是开始”' },
      { id: 'B', label: '采购设备最常踩的三个坑', detail: '客户最常问的问题，干货，适合收藏' },
      { id: 'C', label: '做企业第十年', detail: '个人故事，适合账号的第一条' },
    ],
    allowText: true,
  });
};

const SCRIPT = `# 脚本：做企业十年，我最想说的是售后

## 依据

- 选题：售后是护城河，客户已选。
- 讲一个真实抢修的事，数字只用“两点、四点、七点”这三个时间点。

## 完整口播

第 1 段：做企业十年，我最想说的不是产品，是售后。

第 2 段：去年冬天凌晨两点，一个客户的产线停了，电话打到我这儿。

第 3 段：我们的工程师四点到厂，七点恢复生产，没耽误他早班出货。

第 4 段：卖设备只是开始。能半夜赶过去的，才是你真正的合作伙伴。

## 封面和文案

- 封面字：卖设备只是开始
- 发布文案：凌晨两点的一通电话，让我明白卖设备只是开始。#企业老板 #售后服务
`;

const GUIDE = `# 录制指引：做企业十年，我最想说的是售后

一共 4 段，连起来大约 55 秒。对着手机一条录到底，录好直接在网页上传。

## 怎么录

- **竖屏**，手机放在眼睛高度，离你一米左右
- 面对窗户或补光灯，背景别太乱
- 戴领夹麦，录之前关掉空调和排风
- 说错了不用停，停两秒，从这一段开头重说
- 粗体是要加重的词，“／”是换气停一下的地方

## 分段提词稿

**第 1 段**（约 8 秒）　开口就说，不打招呼，看镜头。

做企业十年，／我最想说的**不是产品**，／是**售后**。

**第 2 段**（约 15 秒）

去年冬天**凌晨两点**，／一个客户的产线停了，／电话打到我这儿。

**第 3 段**（约 15 秒）

我们的工程师**四点到厂**，／**七点恢复生产**，／没耽误他早班出货。

**第 4 段**（约 12 秒）　放慢，看镜头。

卖设备**只是开始**。／能半夜赶过去的，／才是你**真正的合作伙伴**。

## 拍摄要求

- 竖屏，胸口以上
- 背景用车间或办公室
`;

const confirmScript = (c: TurnCtx, question: string) =>
  c.decision({
    kind: '脚本',
    snapshot: [`${dir(c)}/script.md`],
    title: '确认脚本',
    question,
    options: [{ id: 'confirm', label: '确认脚本' }],
    allowText: true,
  });

const script: Step = async (c) => {
  c.status('正在写口播稿');
  await c.tool('Skill', '使用 skill video-script');
  await c.wait(1200);
  c.writeFile(`${dir(c)}/script.md`, SCRIPT);
  await c.tool('Write', `修改 ${dir(c)}/script.md`, '已写入 312 字');
  c.status('正在检查时长和口语化');
  await c.tool('Bash', '$ vc check', '没有问题');
  c.content({ title: '做企业十年，我最想说的是售后', stage: '脚本', status: '待确认', next: '确认口播稿' });
  c.say(
    [
      '稿子写好了，约 55 秒。先抛结论“我最想说的是售后”，再讲一个凌晨两点抢修的真事，最后落到“卖设备只是开始”。',
      '',
      '有一处我替你定了：口播里不点客户的名字，只说“一个客户”。想改直接说。',
      '',
      `稿子在 \`${dir(c)}/script.md\`，封面字和发布文案也在里面。`,
    ].join('\n'),
  );
  confirmScript(c, '这版口播稿可以定稿吗？');
};

const guide: Step = async (c) => {
  if (!confirmed(c)) {
    c.status('正在按你的意见改稿');
    c.writeFile(`${dir(c)}/script.md`, SCRIPT.replace('## 封面和文案', `## 这一版改了什么\n\n- 按你的意见：${c.text}\n\n## 封面和文案`));
    await c.tool('Edit', `修改 ${dir(c)}/script.md`, '改了 2 处');
    c.say(`按你的意见改好了，其余不变。稿子还是 \`${dir(c)}/script.md\`，再看一眼？`);
    confirmScript(c, '改过的口播稿可以定稿吗？');
    return false;
  }
  c.status('正在写录制指引');
  await c.tool('Bash', `$ vc content set ${c.cid} --stage 录制 --status 进行中`, '已更新');
  c.writeFile(`${dir(c)}/recording-guide.md`, GUIDE);
  await c.tool('Write', `修改 ${dir(c)}/recording-guide.md`, '已写入');
  c.content({ stage: '录制', status: '进行中', next: '上传口播视频' });
  c.say(
    [
      '脚本定了，录制指引也写好了：一共 4 段，连起来 55 秒左右，照着一条录到底就行。',
      '',
      '- 说错了不用停，停两秒，从那一段开头重说，剪的时候我只留最后完整的一遍。',
      '- 不用准备别的材料，数字我后期做成字卡。',
      '',
      `指引在 \`${dir(c)}/recording-guide.md\`，里面有分段提词稿和拍摄要求。录好直接在网页上传给我。`,
    ].join('\n'),
  );
};

const confirmFinal = (c: TurnCtx, question: string) =>
  c.decision({
    kind: '成片',
    snapshot: [`data/media/${c.cid}/final/成片-v001.mp4`, `data/media/${c.cid}/final/封面-v001.jpg`, `${dir(c)}/final.md`],
    title: '确认成片',
    question,
    options: [{ id: 'confirm', label: '确认成片' }],
    allowText: true,
  });

const edit: Step = async (c) => {
  if (!c.attachments.length) {
    c.status('正在找你上传的素材');
    await c.wait(800);
    c.say('还没看到视频。点输入框左边的回形针把口播传上来（或者直接拖进页面），再跟我说一声。');
    return false;
  }
  const src = c.attachmentPath(c.attachments[0]) || 'data/media/_inbox/uploads/口播.mp4';
  c.status('正在转写口播');
  await c.agent('转写', [`ffprobe ${src}`, '1080×1920，62 秒', 'whisper 转写 312 字'], '转写完成，312 字', {
    name: '查漏段',
    activities: ['对照口播稿逐句比对', '四段都在，第二段一句重复'],
    summary: '没有漏段',
  });
  c.status('正在对照脚本查漏段');
  await c.tool('Read', `读取 ${src}.work/transcript.srt`, '312 字，4 段');
  c.say('四段都录全了。第二段有一句重复，第三段开头咳了一下，我会剪掉。');
  c.content({ stage: '剪辑', status: '进行中', next: '等成片' });
  c.status('正在粗剪');
  await c.tool('Bash', `$ python3 talking_cut.py cut data/media/${c.cid}/edit/cut`, '删去 7 处，粗剪 52.4 秒');
  await c.tool('Write', `修改 data/media/${c.cid}/edit/props.json`, '标题、字卡 3 张、片尾卡');
  // 有 props 以后切到专家模式，runner 会在后台展开工程
  c.writeFile(`data/media/${c.cid}/edit/props.json`, JSON.stringify({ aRoll: 'cut/a-roll.mp4', captions: 'cut/captions.json', title: '做企业十年，我最想说的是售后' }, null, 2));
  c.status('正在渲染成片');
  await c.tool('Bash', `$ vc-render --props data/media/${c.cid}/edit/props.json --out data/media/${c.cid}/final/成片-v001.mp4`, '1080×1920，52.4 秒');
  c.deliver();
  c.render(52);
  c.writeFile(`${dir(c)}/final.md`, '# 成片说明\n\n**标题文案**：做企业十年，我最想说的是售后\n\n**简介**：凌晨两点的一通电话，让我明白卖设备只是开始。#企业老板 #售后服务\n');
  c.content({ stage: '成片', status: '待确认', next: '确认成片' });
  c.say(
    [
      '成片出来了，你看完觉得可以就确认定稿。',
      '',
      `- 成片：\`data/media/${c.cid}/final/成片-v001.mp4\`（54 秒，口播 52 秒，加 2 秒片尾卡）`,
      `- 封面：\`data/media/${c.cid}/final/封面-v001.jpg\``,
      '',
      '**删了什么**',
      '- 第二段“凌晨两点”说了两遍，删了前一遍。',
      '- 第三段开头的咳嗽删了。',
      '- 长停顿都压短了。原片 62 秒，剪完 52 秒。',
      '',
      '**标题文案**：做企业十年，我最想说的是售后',
    ].join('\n'),
  );
  confirmFinal(c, '这版成片可以定稿吗？');
};

const done: Step = async (c) => {
  if (!confirmed(c)) {
    c.status('正在按你的意见改片');
    await c.tool('Edit', `修改 data/media/${c.cid}/edit/props.json`, '字幕放大，开头提前 0.5 秒');
    c.status('正在渲染成片');
    await c.tool('Bash', `$ vc-render --props data/media/${c.cid}/edit/props.json`, '1080×1920，51.9 秒');
    c.render(52);
    c.say(`改好了，还是这个文件：\`data/media/${c.cid}/final/成片-v001.mp4\`\n\n再看一眼？`);
    confirmFinal(c, '改过的成片可以定稿吗？');
    return false;
  }
  c.status('正在收尾');
  await c.tool('Bash', `$ vc content set ${c.cid} --stage 已交付 --status 已确认`, '已更新');
  c.content({ stage: '已交付', status: '已确认', next: '发布（你来发）' });
  c.say(`成片定稿了，可以发了。成片、封面和标题文案都在 \`data/media/${c.cid}/final/\`，发布要你自己操作。下一条想拍什么，随时找我。`);
};

export const STEPS: Step[] = [topic, script, guide, edit, done];
