// mock 的预置档案：两个 IP、几条处在不同阶段的视频和它们的成果文件。文字是写给截图和试用看的，不是真实客户。

export const IPS = [
  {
    id: 'IP-0001',
    name: '李总',
    style: 'knowledge',
    doc: `# 李总 · 定位说明

## 是谁

工业设备厂创始人，做了十年设备，团队 60 人。本人出镜，说话直、举例多，口头禅是“说白了”。

## 讲什么

- **售后和服务**：凌晨抢修、备件、保养，客户最在意但同行很少讲的部分
- **采购避坑**：客户常问的问题，干货型
- **创业故事**：十年里踩过的坑，拉近距离

## 给谁看

中小工厂老板、采购负责人。他们不缺产品信息，缺的是“这家靠不靠谱”的判断依据。

## 怎么说

- 每条 60 秒以内，开头三秒抛结论
- 少用行业黑话，数字要具体（“四点到厂，七点恢复生产”）
- 不贬低同行，不承诺做不到的事
`,
  },
  {
    id: 'IP-0002',
    name: '王律师',
    style: null,
    doc: `# 王律师 · 定位说明

## 是谁

执业十二年的劳动法律师，主做企业用工合规，也接员工维权咨询。

## 讲什么

- 劳动合同、试用期、离职补偿这些人人会碰到的事
- 一条讲清一个问题，给出能照做的步骤

## 怎么说

- 先说结论，再说依据（法条只点名，不念全文）
- 不做个案结论，结尾提醒“具体情况具体看”
`,
  },
];

export const ACCOUNTS = [
  { id: 'ACC-0001', ip: 'IP-0001', platform: 'douyin', handle: '李总聊售后', url: null },
  { id: 'ACC-0002', ip: 'IP-0001', platform: 'xiaohongshu', handle: '李总的工厂日常', url: null },
  { id: 'ACC-0003', ip: 'IP-0002', platform: 'douyin', handle: '王律师说劳动法', url: null },
];

export const BUILTIN_STYLES = [
  { id: 'clean', name: '简洁口播' },
  { id: 'knowledge', name: '知识卡片' },
  { id: 'variety', name: '综艺花字' },
  { id: 'business', name: '商务稳重' },
];

export const CUSTOM_STYLES = [
  {
    id: 'STY-0001',
    name: '老板讲故事',
    base: 'business',
    preview: true,
    doc: `# 老板讲故事 · 模板说明

来源：抖音对标视频“做了二十年工厂，我只信一句话”（链接导入，拆完已删除原视频）。

## 包装

- 标题：上方深色条，白字，金色强调
- 字幕：底部两行，关键词金色描边
- 强调大字：数字和结论单独弹出，停留 1 秒
- **做不到**：原片的胶片颗粒和手绘箭头，我们的模板没有，已用简洁的强调框代替

## 内容结构

1. **开头 3 秒**：一句反常识的结论（“我做售后，从来不是为了服务”）
2. **事件 20 秒**：一个具体的人和时间点
3. **转折 15 秒**：结果和数字
4. **落点 10 秒**：回到观点，一句话总结
5. **结尾**：“关注我，下期讲……”
`,
  },
  {
    id: 'STY-0002',
    name: '律师干货卡片',
    base: 'knowledge',
    preview: false,
    doc: `# 律师干货卡片 · 模板说明

来源：小红书对标笔记“试用期被辞退，这三种情况能拿补偿”。

## 包装

- 每个要点一张字卡：编号 + 一句话 + 关键数字
- 字幕：白字黑描边，法条名称用强调色

## 内容结构

1. 开头：一个具体的场景提问
2. 三个要点，每点 10–15 秒
3. 结尾提醒“具体情况具体看，可以留言”
`,
  },
];

export interface SeedContent {
  id: string;
  title: string;
  stage: string;
  status: string;
  next: string;
  ip: string;
  account: string;
  platform: string;
  style: string | null;
  /** 快速（缺省）还是专家模式 */
  mode?: 'fast' | 'expert';
  files: Record<string, string>;
  roughCut?: boolean;
  finals?: number;
  daysAgo: number;
}

const topics = (a: string, b: string, c: string) => `# 选题对比

| 方向 | 为什么能火 | 适合 |
| --- | --- | --- |
| ${a} | 客户最常问，干货 | 收藏转发 |
| ${b} | 有具体的人和事 | 涨粉 |
| ${c} | 观点鲜明 | 评论区讨论 |

**推荐**：${a}。
`;

export const CONTENTS: SeedContent[] = [
  {
    id: 'CNT-0002',
    title: '采购设备最常踩的三个坑',
    stage: '已交付',
    status: '已确认',
    next: '发布（你来发）',
    ip: 'IP-0001',
    account: 'ACC-0001',
    platform: 'douyin',
    style: null,
    daysAgo: 5,
    finals: 2,
    files: {
      'topics.md': topics('采购设备最常踩的三个坑', '凌晨两点的抢修电话', '为什么我不打价格战'),
      'brief.md': `# 选题说明\n\n讲采购新手最容易踩的三个坑：只比单价、不问备件、不看售后响应时间。目标是让客户觉得“这家懂行”。\n`,
      'script.md': `# 口播稿\n\n**开头**：买设备最贵的，从来不是设备本身。\n\n**第一个坑**：只比单价。便宜两万，一年停机三次，亏的是二十万。\n\n**第二个坑**：不问备件。坏了等配件一个月，产线就停一个月。\n\n**第三个坑**：不看售后响应时间。合同里写清楚：几小时到场。\n\n**落点**：说白了，买的是这台设备十年不出事。\n`,
      'recording-guide.md': `# 录制指引\n\n- 竖屏，手机放在眼睛高度\n- 三个坑分三段录，每段开头停两秒\n- 背景用车间，别太乱\n`,
      'final.md': `# 成片说明\n\n**标题文案**：采购设备最常踩的三个坑\n\n**简介**：便宜两万，一年停机三次，亏的是二十万。#采购 #工厂老板\n\n**封面字**：买设备最贵的不是设备\n\n第二版按意见把字幕放大了，开头提前了 0.5 秒。\n`,
    },
  },
  {
    id: 'CNT-0003',
    title: '劳动合同里最容易忽略的三条',
    stage: '脚本',
    status: '待确认',
    next: '确认口播稿',
    ip: 'IP-0002',
    account: 'ACC-0003',
    platform: 'douyin',
    style: null,
    daysAgo: 1,
    files: {
      'topics.md': topics('劳动合同里最容易忽略的三条', '试用期被辞退能拿补偿吗', '加班费到底怎么算'),
      'brief.md': `# 选题说明\n\n面向刚入职的员工：签合同时最容易忽略的三条——工作地点、试用期长度、竞业限制。\n`,
      'script.md': `# 口播稿\n\n**开头**：签劳动合同，这三条不看清，吃亏的是你。\n\n**第一条：工作地点**。写“全国”，公司就能随时把你调到外地。\n\n**第二条：试用期**。合同一年以上不满三年，试用期最长两个月，超了就是违法。\n\n**第三条：竞业限制**。没有约定补偿金的竞业条款，你可以不遵守。\n\n**结尾**：具体情况具体看，拿不准的留言问我。\n`,
    },
  },
  {
    id: 'CNT-0004',
    title: '离职补偿到底怎么算',
    stage: '录制',
    status: '进行中',
    next: '上传口播视频',
    ip: 'IP-0002',
    account: 'ACC-0003',
    platform: 'douyin',
    style: null,
    daysAgo: 2,
    files: {
      'topics.md': topics('离职补偿到底怎么算', '被裁员要不要签字', '年终奖能不能要'),
      'script.md': `# 口播稿\n\n**开头**：被辞退，补偿不是你想要多少就多少，是有公式的。\n\n**公式**：N = 工作年限，每满一年一个月工资；不满半年按半个月。\n\n**上限**：月工资超过当地平均工资三倍的，按三倍算，最多十二年。\n\n**结尾**：先算清楚，再去谈。\n`,
      'recording-guide.md': `# 录制指引\n\n## 拍摄要求\n\n- **竖屏**，坐姿，背景是书架\n- 戴领夹麦，关掉空调\n- 分两段录：公式一段、上限一段\n\n## 要准备的\n\n- 一张写着公式的白纸（会拍特写）\n`,
      'storyboard.md': `# 分镜\n\n| 时间 | 画面 | 字幕/字卡 |\n| --- | --- | --- |\n| 0–3s | 正面中景 | 补偿是有公式的 |\n| 3–20s | 白纸特写 | 字卡：N = 工作年限 |\n| 20–40s | 正面中景 | 字卡：上限 3 倍、12 年 |\n`,
    },
  },
  {
    id: 'CNT-0005',
    title: '客户凌晨两点打来电话',
    stage: '剪辑',
    status: '进行中',
    next: '等成片渲染',
    ip: 'IP-0001',
    account: 'ACC-0002',
    platform: 'xiaohongshu',
    style: 'variety',
    daysAgo: 0.2,
    roughCut: true,
    files: {
      'topics.md': topics('客户凌晨两点打来电话', '售后是护城河', '创业第十年'),
      'script.md': `# 口播稿\n\n**开头**：凌晨两点，客户的电话。\n\n**事件**：产线停了，早上六点要出货。\n\n**转折**：我们的工程师四点到厂，七点恢复生产。\n\n**落点**：能半夜赶过去的，才是真正的合作伙伴。\n`,
      'recording-guide.md': `# 录制指引\n\n- 竖屏，站在车间门口\n- 一镜到底，说错了停两秒重来\n`,
      'production-plan.md': `# 制作规划\n\n1. 粗剪：删掉第二段的重复（已完成）\n2. 包装：综艺花字风格，本条单独指定\n3. 插入：车间夜景两张照片\n4. 渲染成片和封面\n`,
    },
  },
  {
    id: 'CNT-0006',
    title: '设备保养的三个误区（选题中）',
    stage: '选题',
    status: '进行中',
    next: '选一个方向',
    ip: 'IP-0001',
    account: 'ACC-0001',
    platform: 'douyin',
    style: null,
    daysAgo: 0.05,
    files: {
      'topics.md': topics('设备保养的三个误区', '保养周期怎么定', '保养记录怎么记'),
    },
  },
  {
    id: 'CNT-0007',
    title: '一台设备的十年',
    stage: '剪辑',
    status: '进行中',
    next: '在工作台里细改字卡',
    ip: 'IP-0001',
    account: 'ACC-0001',
    platform: 'douyin',
    style: 'business',
    mode: 'expert',
    daysAgo: 0.1,
    roughCut: true,
    finals: 1,
    files: {
      'topics.md': topics('一台设备的十年', '凌晨两点的抢修电话', '为什么我不打价格战'),
      'script.md': `# 口播稿\n\n**开头**：这台设备，我们修了十年。\n\n**故事**：客户换了三任厂长，设备没换过；坏过七次，没有一次停产超过半天。\n\n**落点**：卖设备只是开始，十年不出事才是我们卖的东西。\n`,
    },
  },
];
