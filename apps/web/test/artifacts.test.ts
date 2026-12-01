import { describe, expect, it } from 'vitest';
import type { DecisionRecord } from '../src/api/types.ts';
import { bindArtifacts, decisionVariant, extractArtifacts, parsePrompter, parseScript, timecode, type CardItem } from '../src/lib/artifacts.ts';
import { fastView } from '../src/lib/derive.ts';
import { build } from './fixtures.ts';

// 真实环境里数字员工的写法（摘自试用环境 CNT-0001 的对话）
const FINAL_TEXT = '成片出来了，你看完觉得可以就确认定稿。\n\n- 成片：`data/media/CNT-0001/final/成片-v001.mp4`（91 秒）\n- 封面：`data/media/CNT-0001/final/封面-v001.jpg`\n\n**删了什么**\n- 长停顿都压短了。';
const SCRIPT_TEXT = '稿子写好了，约一分钟。\n\n稿子在 `operations/contents/CNT-0001/script.md`，封面字和发布文案也在里面。';
const GUIDE_TEXT = '指引在 `operations/contents/CNT-0001/recording-guide.md`，里面有分段提词稿和拍摄要求。';

describe('认出交付物', () => {
  it('口播稿、录制指引、成片（配上同版本的封面）', () => {
    expect(extractArtifacts(SCRIPT_TEXT)).toEqual([{ kind: 'script', path: 'operations/contents/CNT-0001/script.md', contentId: 'CNT-0001' }]);
    expect(extractArtifacts(GUIDE_TEXT)).toEqual([{ kind: 'guide', path: 'operations/contents/CNT-0001/recording-guide.md', contentId: 'CNT-0001' }]);
    expect(extractArtifacts(FINAL_TEXT)).toEqual([
      { kind: 'final', path: 'data/media/CNT-0001/final/成片-v001.mp4', contentId: 'CNT-0001', cover: 'data/media/CNT-0001/final/封面-v001.jpg', version: '001' },
    ]);
  });
  it('包装预览、选题说明这类不做成卡；同一个文件只算一次', () => {
    expect(extractArtifacts('预览：`data/media/CNT-0001/edit/placeholder/包装预览-v003.mp4`，说明在 `operations/contents/CNT-0001/brief.md`')).toEqual([]);
    expect(extractArtifacts(`${SCRIPT_TEXT}\n再说一次 operations/contents/CNT-0001/script.md`)).toHaveLength(1);
  });
});

describe('决策卡长什么样', () => {
  it('只有 confirm 是确认条，选项都是风格编号是风格横排，其余是选项块', () => {
    expect(decisionVariant({ options: [{ id: 'confirm', label: '确认成片' }] })).toBe('confirm');
    expect(decisionVariant({ options: [{ id: 'clean', label: '简洁口播' }, { id: 'STY-0002', label: '律师干货卡片' }] })).toBe('style');
    expect(decisionVariant({ options: [{ id: 'A', label: '卖AI的赚翻了' }, { id: 'B', label: 'AI开始替你点鼠标了' }] })).toBe('choice');
    expect(decisionVariant({ options: [{ id: 'tech', label: '科技' }, { id: 'clean', label: '简洁' }] }, [{ id: 'tech' }])).toBe('style');
  });
});

describe('交付物和确认卡并成一张', () => {
  const ev = build([
    { kind: 'user', text: '选择：确认选题', attachments: [] },
    { kind: 'assistant', text: SCRIPT_TEXT },
    { kind: 'decision', id: 'd3', decisionId: 'DEC-0003', title: '确认脚本', question: '这版口播稿可以定稿吗？', options: [{ id: 'confirm', label: '确认脚本' }], allowText: true },
    { kind: 'turn_end', ok: true, lastAssistantSeq: 2 },
    { kind: 'user', text: '选择：确认脚本', attachments: [] },
    { kind: 'assistant', text: GUIDE_TEXT },
    { kind: 'decision', id: 'd5', decisionId: 'DEC-0005', title: '录制前准备', question: '按这份指引准备录制？', options: [{ id: 'confirm', label: '按这个准备录制' }], allowText: true },
    { kind: 'turn_end', ok: true, lastAssistantSeq: 6 },
  ]);

  it('口播稿后面的确认并进口播稿卡；录制指引不并（它的确认留作单独的卡）', () => {
    const shown = bindArtifacts(fastView(ev, false));
    expect(shown.map((i) => i.type + ':' + i.seq)).toEqual(['user:1', 'assistant:2', 'user:5', 'assistant:6', 'decision:7']);
    const card = shown[1] as CardItem;
    expect(card.artifacts[0].kind).toBe('script');
    expect(card.bound?.event.decisionId).toBe('DEC-0003');
    expect(card.bound?.answer).toBe('选择：确认脚本');
  });
  it('库里记的类型对不上（比如是“其他”）就不并', () => {
    const records = new Map<string, DecisionRecord>([['DEC-0003', { id: 'DEC-0003', kind: '其他', title: '', status: '待决定', content: null, createdAt: null, decidedAt: null, page: null }]]);
    const shown = bindArtifacts(fastView(ev, false), records);
    expect(shown.some((i) => i.type === 'decision' && i.seq === 3)).toBe(true);
  });
  it('风格卡前面那条回复里的预览图不再内嵌', () => {
    const e2 = build([
      { kind: 'user', text: '换风格', attachments: [] },
      { kind: 'assistant', text: '可以换成：\n- 简洁口播：data/media/_styles/clean.jpg\n- 知识卡片：data/media/_styles/knowledge.jpg' },
      { kind: 'decision', id: 'd', title: '换风格', question: '', options: [{ id: 'clean', label: '简洁口播' }, { id: 'knowledge', label: '知识卡片' }], allowText: true },
    ]);
    const card = bindArtifacts(fastView(e2, false))[1] as CardItem;
    expect(card.skip).toEqual(['data/media/_styles/clean.jpg', 'data/media/_styles/knowledge.jpg']);
  });
});

describe('稿子解析', () => {
  // 摘自真实的 script.md 和 recording-guide.md
  const script = `# CNT-0001 · 脚本\n\n## 依据\n\n- 选题：\`brief.md\`\n\n## 完整口播\n\n第 1 段：一家卖 AI 的公司，半年收入涨到了去年同期的十四倍。可美国除了科技巨头，别的大公司，利润几乎没动。\n\n第 2 段：10 月 26 号，做 Claude 的那家 AI 公司递交了上市材料：上半年收入一百六十多亿美元，去年同期才十一亿多。\n\n## 口播与分镜\n\n| 段 | 时段 |\n| --- | --- |\n| 1 | 0–9 秒 |\n`;
  const guide = `# 录制指引\n\n## 怎么录\n\n- 一条录到底\n\n## 分段提词稿\n\n**第 1 段**（约 9 秒）　开口就说，不打招呼，看镜头。\n\n一家卖 AI 的公司，／半年收入涨到了去年同期的**十四倍**。／可美国除了科技巨头，别的大公司，／利润**几乎没动**。\n\n**第 2 段**（约 10 秒）\n\n10 月 26 号，／做 Claude 的那家 AI 公司递交了上市材料。\n\n## 拍摄要求\n\n- 竖屏\n`;

  it('口播稿取“完整口播”一节，按段、按句切', () => {
    const segs = parseScript(script);
    expect(segs.map((s) => s.label)).toEqual(['第 1 段', '第 2 段']);
    expect(segs[0].sentences).toEqual(['一家卖 AI 的公司，半年收入涨到了去年同期的十四倍。', '可美国除了科技巨头，别的大公司，利润几乎没动。']);
  });
  it('没有“完整口播”一节时用正文段落，认“开头”“第一条”这类标签', () => {
    const segs = parseScript('# 口播稿\n\n**开头**：签劳动合同，这三条不看清，吃亏的是你。\n\n**第一条：工作地点**。写“全国”，公司就能随时把你调到外地。\n');
    expect(segs.map((s) => s.label)).toEqual(['开头', '第一条']);
    expect(segs[1].sentences[0]).toBe('工作地点。');
  });
  it('提词稿取“分段提词稿”，／ 是换气，**加重** 保留', () => {
    const segs = parsePrompter(guide, script);
    expect(segs.map((s) => s.label)).toEqual(['第 1 段', '第 2 段']);
    expect(segs[0].note).toBe('约 9 秒 开口就说，不打招呼，看镜头。');
    expect(segs[0].beats).toHaveLength(4);
    expect(segs[0].beats[1]).toEqual([
      { text: '半年收入涨到了去年同期的', strong: false },
      { text: '十四倍', strong: true },
      { text: '。', strong: false },
    ]);
  });
  it('没有提词稿就退回口播稿，一句一行', () => {
    const segs = parsePrompter(null, script);
    expect(segs[0]).toMatchObject({ label: '第 1 段', note: '' });
    expect(segs[0].beats).toHaveLength(2);
    expect(parsePrompter(null, null)).toEqual([]);
  });
});

describe('时间码', () => {
  it('分秒，超过一小时带小时', () => {
    expect(timecode(12.7)).toBe('00:12');
    expect(timecode(3725)).toBe('1:02:05');
  });
});
