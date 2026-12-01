import { describe, expect, it } from 'vitest';
import type { ContentItem, Material } from '../src/api/types.ts';
import { applyTrigger, commandItems, detectVideoLink, findTrigger, insertMention, mentionItems, mentionToken, removeTokens, tokenAt, tokenSegments } from '../src/lib/compose.ts';
import { refOf } from '../src/lib/refs.ts';

const contents: ContentItem[] = [
  { id: 'CNT-0001', title: '做企业十年，我最想说的是售后', stage: '成片', status: '待确认' },
  { id: 'CNT-0003', title: '劳动合同里最容易忽略的三条', stage: '脚本', status: '待确认' },
];
const materials: Material[] = [
  { id: 'm1', name: '公司介绍.pdf', scope: '_inbox', kind: 'doc', path: 'data/media/_inbox/uploads/1-公司介绍.pdf', size: 1, status: 'stored', steps: [] },
  { id: 'm2', name: '劳动法讲座录音.m4a', scope: 'CNT-0003', kind: 'audio', path: 'data/media/CNT-0003/uploads/2-劳动法讲座录音.m4a', size: 1, status: 'done', steps: [] },
];

describe('@ 引用和 / 指令', () => {
  it('认出光标前正在打的 @ 和行首的 /', () => {
    expect(findTrigger('把这条和 @劳动', 8)).toEqual({ kind: '@', start: 5, query: '劳动' });
    expect(findTrigger('@', 1)).toEqual({ kind: '@', start: 0, query: '' });
    expect(findTrigger('/', 1)).toEqual({ kind: '/', start: 0, query: '' });
    expect(findTrigger('第一行\n/换风', 7)).toEqual({ kind: '/', start: 4, query: '换风' });
  });
  it('邮箱、路径里的 @ 和 / 不算；打了空格就收起', () => {
    expect(findTrigger('写信到 a@b.com', 12)).toBeNull();
    expect(findTrigger('看 data/media/a.mp4', 18)).toBeNull();
    expect(findTrigger('@劳动 合同', 7)).toBeNull();
  });
  it('选中后把触发符到光标这一段换掉，光标落在插入的字后面', () => {
    const t = findTrigger('把这条和 @劳动 对比', 8)!;
    expect(applyTrigger('把这条和 @劳动 对比', t, 8, 'CNT-0003 ')).toEqual({ text: '把这条和 CNT-0003  对比', caret: 14 });
  });
  it('@ 候选显示名字和类型，不显示路径；选中的是引用（refs），不是路径文字', () => {
    const src = {
      contents,
      materials,
      contentId: 'CNT-0003',
      files: [{ name: 'script.md', path: 'operations/contents/CNT-0003/script.md', kind: 'script', updatedAt: null }],
      finals: [{ version: '1', video: 'data/media/CNT-0003/final/成片-v001.mp4', cover: null }],
      decisions: [{ id: 'DEC-0003', kind: '脚本', title: '确认口播稿', status: '待决定', content: 'CNT-0003', createdAt: null, decidedAt: null, page: null }],
      styles: [{ id: 'knowledge', name: '知识卡片', kind: 'builtin' }],
    };
    const all = mentionItems('', src, 20);
    expect(all.map((m) => `${m.kind}:${m.label}`)).toEqual([
      '文件:口播稿',
      '成片:成片 v001',
      '视频:做企业十年，我最想说的是售后',
      '视频:劳动合同里最容易忽略的三条',
      '资料:劳动法讲座录音.m4a',
      '资料:公司介绍.pdf',
      '决策:确认口播稿',
      '风格:知识卡片',
    ]);
    expect(JSON.stringify(all.map((m) => [m.label, m.hint]))).not.toMatch(/data\/media|operations\//);
    expect(all[0].ref).toEqual({ type: 'file', path: 'operations/contents/CNT-0003/script.md', label: '口播稿' });
    expect(mentionItems('劳动', src).map((m) => m.key)).toEqual(['content:CNT-0003', 'knowledge:m2']);
    expect(mentionItems('0001', src).map((m) => m.label)).toEqual(['做企业十年，我最想说的是售后']);
  });
  it('选中后 @关键词 换成「名字」（保留在句子里的位置），输入框里没有路径', () => {
    const text = '把 @口播 第二段改短';
    const t = findTrigger(text, 5)!;
    const r = insertMention(text, t, 5, refOf.file('operations/contents/CNT-0003/script.md', '口播稿'));
    expect(r).toEqual({ text: '把 「口播稿」 第二段改短', caret: 7 });
    expect(r.text).not.toMatch(/operations|\.md/);
  });
  it('退格紧挨着「名字」时整个删掉；删掉引用时名字也一起去掉；高亮层认出名字', () => {
    const ref = refOf.file('operations/contents/CNT-0003/script.md', '口播稿');
    const text = '把 「口播稿」 第二段改短';
    expect(tokenAt(text, 7, [ref], 'before')).toEqual({ start: 2, end: 7, ref });
    expect(tokenAt(text, 6, [ref], 'before')).toBeNull();
    expect(tokenAt(text, 2, [ref], 'after')).toEqual({ start: 2, end: 7, ref });
    expect(removeTokens(text, ref)).toBe('把  第二段改短');
    expect(mentionToken(refOf.knowledge({ id: 'KB-1', name: 'x', title: '一条特别特别特别长的资料标题超过了十六个字' }))).toBe('「一条特别特别特别长的资料标题超过…」');
    expect(tokenSegments(text, [ref])).toEqual([
      { text: '把 ', mark: false },
      { text: '「口播稿」', mark: true },
      { text: ' 第二段改短', mark: false },
    ]);
  });
  it('指令：没绑视频时没有“继续下一步”“提词器”；拼音首字母也能筛', () => {
    const outside = commandItems('', false).map((c) => c.key);
    expect(outside).not.toContain('next');
    expect(outside).not.toContain('prompter');
    expect(commandItems('', true).map((c) => c.key)).toContain('prompter');
    expect(commandItems('tcq', true).map((c) => c.key)).toEqual(['prompter']);
    expect(commandItems('换', true).map((c) => c.key)).toEqual(['style']);
    // 指令也是动作标签，不带任何提示词
    const next = commandItems('下一步', true)[0];
    expect(next.act!()).toEqual({ intent: { type: 'continue', label: '继续下一步' }, refs: [] });
    expect(commandItems('xjip', false)[0].act!().intent.type).toBe('new_ip');
  });
});

describe('粘贴对标视频链接', () => {
  it('认出抖音、小红书、B 站、YouTube 的链接（分享文案里也认）', () => {
    expect(detectVideoLink('7.89 复制打开抖音，看看【某老板的作品】 https://v.douyin.com/iRNBho6u/ 12/31')).toEqual({ platform: '抖音', url: 'https://v.douyin.com/iRNBho6u/', importable: true });
    expect(detectVideoLink('http://xhslink.com/a/b1c2，复制本条信息')?.platform).toBe('小红书');
    expect(detectVideoLink('https://www.bilibili.com/video/BV1xx')).toMatchObject({ platform: 'B 站', importable: true });
    expect(detectVideoLink('https://youtu.be/abc')).toMatchObject({ platform: 'YouTube', importable: true });
    expect(detectVideoLink('https://example.com/a')).toBeNull();
    expect(detectVideoLink('没有链接')).toBeNull();
  });
});
