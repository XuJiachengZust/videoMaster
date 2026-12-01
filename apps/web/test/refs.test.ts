import { describe, expect, it } from 'vitest';
import { uploadUrl } from '../src/api/upload.ts';
import { actions, intent, intentLabel, intentPlaceholder, normalizeIntent, normalizeIntentLabels } from '../src/lib/intents.ts';
import { followAfterScroll, nearBottom } from '../src/lib/scroll.ts';
import { selectionQuote } from '../src/lib/quote.ts';
import { addRef, normalizeRefs, refChip, refKey, refOf, refPanel, removeRef, sendBody, type Ref } from '../src/lib/refs.ts';

const kb: Ref = { type: 'knowledge', id: 'KB-0003', label: '售后做好了，客户自己会回来' };
const final = (atMs?: number) => refOf.media('data/media/CNT-0001/final/成片-v001.mp4', '成片 v001', atMs);

describe('引用标签：增删去重', () => {
  it('同一样东西不重复加；成片再加一次只更新播放位置', () => {
    let r = addRef([], kb);
    expect(r).toEqual({ list: [kb], added: true });
    r = addRef(r.list, { ...kb });
    expect(r.added).toBe(false);
    expect(r.list).toHaveLength(1);
    r = addRef(r.list, final(12000));
    r = addRef(r.list, final(30500));
    expect(r.added).toBe(false);
    expect(r.list).toEqual([kb, { type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 30500 }]);
    // 同一个文件里不同的两段话是两个引用
    r = addRef(r.list, refOf.quote('operations/contents/CNT-0001/script.md', '口播稿', '第一句'));
    r = addRef(r.list, refOf.quote('operations/contents/CNT-0001/script.md', '口播稿', '第二句'));
    expect(r.list).toHaveLength(4);
    expect(removeRef(r.list, refKey(kb))).toHaveLength(3);
  });

  it('标签上的字：类别 + 名字，成片带位置，片段只显示前几十个字', () => {
    expect(refChip(kb)).toMatchObject({ kind: '资料', text: '售后做好了，客户自己会回来' });
    expect(refChip(final(12000))).toMatchObject({ kind: '画面', text: '成片 v001 @00:12' });
    expect(refChip(refOf.content({ id: 'CNT-0001', title: '做企业十年' }))).toMatchObject({ kind: '视频', text: 'CNT-0001 做企业十年' });
    const q = refChip(refOf.quote('a.md', '口播稿', '一'.repeat(40)));
    expect(q.kind).toBe('引用');
    expect(q.text).toBe(`“${'一'.repeat(24)}…”`);
    expect(q.title).toContain('口播稿');
  });

  it('点标签在右侧面板打开对应的东西', () => {
    expect(refPanel(kb)).toEqual({ id: 'kb', item: 'KB-0003' });
    expect(refPanel(refOf.content({ id: 'CNT-0002', title: 'x' }))).toEqual({ id: 'video', cid: 'CNT-0002' });
    expect(refPanel(final(12000))).toEqual({ id: 'doc', path: 'data/media/CNT-0001/final/成片-v001.mp4', at: 12000 });
    expect(refPanel(refOf.ip({ id: 'IP-0001', name: '李总' }), { ips: [{ id: 'IP-0001', name: '李总', doc: 'operations/ips/IP-0001.md' }] })).toEqual({ id: 'doc', path: 'operations/ips/IP-0001.md' });
    expect(refPanel({ type: 'decision', id: 'DEC-0003', label: '确认脚本' })).toEqual({ id: 'decision', dec: 'DEC-0003' });
  });

  it('user 事件里的 refs：字段不全的丢掉', () => {
    expect(
      normalizeRefs([
        kb,
        { type: 'media', path: 'a.mp4', label: '成片', atMs: 1000 },
        { type: 'quote', path: 'a.md', label: '口播稿', text: '那一句' },
        { type: 'knowledge' },
        { type: 'unknown', id: 'x' },
        null,
      ]),
    ).toEqual([kb, { type: 'media', path: 'a.mp4', label: '成片', atMs: 1000 }, { type: 'quote', path: 'a.md', label: '口播稿', text: '那一句' }]);
    expect(normalizeRefs(undefined)).toEqual([]);
  });
});

describe('发消息的请求体', () => {
  it('引用放进 refs，动作只发 type（动作名和提示词由 runner 定）；只有标签没写字也能发', () => {
    const body = sendBody({ text: '  ', attachments: [], contentId: 'CNT-0001', refs: [kb, final(12000)], intent: intent('revise', '这里要改') });
    expect(body).toEqual({
      text: '',
      attachments: [],
      contentId: 'CNT-0001',
      refs: [kb, { type: 'media', path: 'data/media/CNT-0001/final/成片-v001.mp4', label: '成片 v001', atMs: 12000 }],
      intent: { type: 'revise' },
    });
    // 不带模式：runner 按对话绑定的视频算
    expect(sendBody({ text: '你好', attachments: ['m1'] })).toEqual({ text: '你好', attachments: ['m1'] });
  });
});

describe('动作标签', () => {
  it('各处按钮对应的动作：标签 + 相关对象的引用，没有提示词', () => {
    expect(actions.newIp()).toEqual({ intent: { type: 'new_ip', label: '新建 IP' }, refs: [] });
    expect(actions.findTopics({ id: 'KB-0003', name: 'x', title: '售后做好了，客户自己会回来' })).toEqual({ intent: { type: 'find_topics', label: '找选题' }, refs: [kb] });
    expect(actions.reviseAt('data/media/CNT-0001/final/成片-v001.mp4', '1', 12400).refs).toEqual([final(12400)]);
    expect(actions.reviseAt('v.mp4', null, 0).refs[0]).toMatchObject({ type: 'media', atMs: 1 });
    expect(actions.setDefaultStyle({ id: 'knowledge', name: '知识卡片' }, { id: 'IP-0001', name: '李总' }).refs.map((r) => r.type)).toEqual(['style', 'ip']);
    expect(intentPlaceholder(intent('new_ip'))).toBe('说说这个 IP 的定位，也可以直接发送');
  });
  it('动作名以 GET /api/intents 为准；拉不到用本地的短名字；像句子的长名字不要', () => {
    const labels = normalizeIntentLabels([
      { type: 'revise', label: '改一下' },
      { type: 'improve_ip', label: '补充定位' },
      { type: 'new_ip', label: '请根据客户的描述帮他建立一个新的 IP 定位说明' },
      { type: '', label: 'x' },
    ]);
    expect([...labels]).toEqual([
      ['revise', '改一下'],
      ['improve_ip', '补充定位'],
    ]);
    expect(intentLabel('revise', labels)).toBe('改一下');
    expect(intentLabel('new_ip', labels)).toBe('新建 IP');
    expect(intentLabel('revise', null)).toBe('这里要改');
    expect(normalizeIntentLabels({ intents: [{ type: 'continue', label: '接着做' }] }).get('continue')).toBe('接着做');
  });

  it('补充定位：动作标签 + IP 引用；补传带 replaces', () => {
    expect(actions.improveIp({ id: 'IP-0001', name: '李总' })).toEqual({ intent: { type: 'improve_ip', label: '补充定位' }, refs: [{ type: 'ip', id: 'IP-0001', label: '李总' }] });
    expect(uploadUrl('口播.mp4', '_inbox', '20261029-152354-003')).toBe('/api/uploads?name=%E5%8F%A3%E6%92%AD.mp4&scope=_inbox&replaces=20261029-152354-003');
    expect(uploadUrl('a.pdf', 'CNT-0001')).toBe('/api/uploads?name=a.pdf&scope=CNT-0001');
  });

  it('user 事件里的 intent：认识的类型才显示，名字以事件里的为准', () => {
    expect(normalizeIntent({ type: 'revise', label: '把这句改成' })).toEqual({ type: 'revise', label: '把这句改成' });
    expect(normalizeIntent({ type: 'new_ip' })).toEqual({ type: 'new_ip', label: '新建 IP' });
    expect(normalizeIntent({ type: 'hack' })).toBeNull();
    expect(normalizeIntent({ type: 'improve_ip' }, new Map([['improve_ip', '补定位']]))).toEqual({ type: 'improve_ip', label: '补定位' });
    expect(normalizeIntent(null)).toBeNull();
  });
});

describe('滚动跟随', () => {
  it('离底部不超过 48 像素算在最底部', () => {
    expect(nearBottom({ scrollHeight: 2000, scrollTop: 1000, clientHeight: 960 })).toBe(true);
    expect(nearBottom({ scrollHeight: 2000, scrollTop: 900, clientHeight: 960 })).toBe(false);
  });
  it('只有客户自己滚才改变跟随：往上翻停，滚回底部再跟；内容变高、锚定、程序滚动不改', () => {
    expect(followAfterScroll({ follow: true, user: true, atBottom: false })).toBe(false);
    expect(followAfterScroll({ follow: false, user: true, atBottom: true })).toBe(true);
    expect(followAfterScroll({ follow: true, user: false, atBottom: false })).toBe(true);
    expect(followAfterScroll({ follow: false, user: false, atBottom: true })).toBe(false);
  });
});

describe('选中一段引用', () => {
  it('选区整段在同一个来源里才算，返回来源路径、名字和原文', () => {
    document.body.innerHTML = `<div id="panel"><div data-quote-path="operations/contents/CNT-0001/script.md" data-quote-label="口播稿 · CNT-0001"><p id="a">做企业十年，我最想说的不是产品，是售后。</p><p id="b">客户最在意的是坏了多久能修好。</p></div><div data-quote-path="x.md"><p id="c">别的文件</p></div></div><p id="out">面板外</p>`;
    const root = document.getElementById('panel')!;
    const sel = document.getSelection()!;
    const pick = (startId: string, s: number, endId: string, e: number) => {
      const r = document.createRange();
      r.setStart(document.getElementById(startId)!.firstChild!, s);
      r.setEnd(document.getElementById(endId)!.firstChild!, e);
      sel.removeAllRanges();
      sel.addRange(r);
      return selectionQuote(sel, root);
    };
    expect(pick('a', 0, 'a', 9)).toEqual({ path: 'operations/contents/CNT-0001/script.md', label: '口播稿 · CNT-0001', text: '做企业十年，我最想' });
    expect(pick('a', 15, 'b', 4)?.text).toContain('售后');
    expect(pick('a', 0, 'c', 2)).toBeNull();
    expect(pick('out', 0, 'out', 2)).toBeNull();
    sel.removeAllRanges();
    expect(selectionQuote(sel, root)).toBeNull();
  });
});
