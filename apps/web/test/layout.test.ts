import { describe, expect, it } from 'vitest';
import type { ContentItem, DecisionRecord, SessionMeta } from '../src/api/types.ts';
import { chrome, latestSession, layoutFor, railGroups, recentVideo } from '../src/lib/layout.ts';
import { paletteItems } from '../src/lib/palette.ts';

const c = (id: string, stage: string, status: string, updatedAt: string, title = id): ContentItem => ({ id, title, stage, status, updatedAt });
const s = (id: string, content: string | null, updatedAt: string, source = 'web'): SessionMeta => ({ id, title: id, source, createdAt: updatedAt, updatedAt, running: false, content });

describe('手机、平板、桌面的布局', () => {
  it('按宽度分档', () => {
    expect(layoutFor(390)).toBe('mobile');
    expect(layoutFor(759)).toBe('mobile');
    expect(layoutFor(1024)).toBe('tablet');
    expect(layoutFor(1440)).toBe('desktop');
  });
  it('手机上左栏是抽屉、面板全屏；平板面板盖在对话上；桌面并排', () => {
    expect(chrome('mobile')).toEqual({ rail: 'drawer', panel: 'fullscreen' });
    expect(chrome('tablet')).toEqual({ rail: 'drawer', panel: 'overlay' });
    expect(chrome('desktop')).toEqual({ rail: 'docked', panel: 'side' });
  });
});

describe('左栏按视频分组', () => {
  const contents = [
    c('CNT-0001', '已交付', '已确认', '2026-10-28T08:00:00Z'),
    c('CNT-0002', '脚本', '待确认', '2026-10-27T08:00:00Z'),
    c('CNT-0003', '录制', '进行中', '2026-10-26T08:00:00Z'),
    c('CNT-0004', '剪辑', '取消', '2026-10-29T08:00:00Z'),
  ];
  const sessions = [s('a', 'CNT-0003', '2026-10-29T09:00:00Z'), s('b', 'CNT-0003', '2026-10-29T07:00:00Z'), s('c', null, '2026-10-29T06:00:00Z'), s('f', null, '2026-10-29T10:00:00Z', 'feishu'), s('x', 'CNT-9999', '2026-10-29T01:00:00Z')];
  const decisions: DecisionRecord[] = [{ id: 'DEC-1', kind: '脚本', title: '', status: '待决定', content: 'CNT-0002', createdAt: null, decidedAt: null, page: null }];

  it('进行中的视频按最近动静排（对话的更新也算），已交付和取消收起；未归属里有飞书会话和不认识视频的会话', () => {
    const g = railGroups(contents, sessions, decisions, (id) => id === 'a');
    expect(g.active.map((x) => x.content.id)).toEqual(['CNT-0003', 'CNT-0002']);
    expect(g.active[0].sessions.map((x) => x.id)).toEqual(['a', 'b']);
    expect(g.active[0].running).toBe(true);
    expect(g.active[1].pending).toBe(1);
    expect(g.done.map((x) => x.content.id)).toEqual(['CNT-0004', 'CNT-0001']);
    expect(g.loose.map((x) => x.id)).toEqual(['f', 'c', 'x']);
  });
  it('打开一条视频：用它最近的对话；没有就开新对话', () => {
    expect(latestSession(sessions, 'CNT-0003')).toBe('a');
    expect(latestSession(sessions, 'CNT-0002')).toBeNull();
  });
  it('一个对话动过几条视频：几条视频下都列出它、打开哪条都能进到它，不放进未归属；旧 runner 没有 videos 时按 content 算', () => {
    const both = { ...s('m', null, '2026-10-30T09:00:00Z'), videos: ['CNT-0002', 'CNT-0003'] };
    const g = railGroups(contents, [...sessions, both], decisions);
    expect(g.active.find((x) => x.content.id === 'CNT-0002')!.sessions.map((x) => x.id)).toEqual(['m']);
    expect(g.active.find((x) => x.content.id === 'CNT-0003')!.sessions.map((x) => x.id)).toEqual(['m', 'a', 'b']);
    expect(g.loose.map((x) => x.id)).not.toContain('m');
    expect(latestSession([...sessions, both], 'CNT-0002')).toBe('m');
    const old = { ...s('o', 'CNT-0002', '2026-10-30T10:00:00Z'), videos: undefined };
    expect(latestSession([old], 'CNT-0002')).toBe('o');
  });
  it('“继续最近的视频”：没交付、没取消的里最近更新的', () => {
    expect(recentVideo(contents)?.id).toBe('CNT-0002');
    expect(recentVideo([])).toBeNull();
  });
});

describe('⌘K', () => {
  const contents = [c('CNT-0001', '成片', '待确认', 't', '做企业十年，我最想说的是售后'), c('CNT-0003', '脚本', '待确认', 't', '劳动合同里最容易忽略的三条')];
  const sessions = [s('s1', 'CNT-0001', 't')];
  it('空着时：新对话、面板、视频、对话；在视频对话里多出“这条视频”', () => {
    const items = paletteItems('', contents, sessions, null);
    expect(items[0]).toMatchObject({ key: 'new', view: { kind: 'new' }, panel: null });
    expect(items.map((i) => i.group)).toEqual(['操作', '面板', '面板', '面板', '面板', '面板', '视频', '视频', '对话']);
    expect(items.some((i) => i.key === 'panel-settings')).toBe(false);
    expect(paletteItems('', contents, sessions, 'CNT-0001').some((i) => i.key === 'panel-video')).toBe(true);
  });
  it('按标题、编号、拼音首字母筛', () => {
    expect(paletteItems('劳动', contents, sessions, null).map((i) => i.key)).toEqual(['video-CNT-0003']);
    expect(paletteItems('kb', contents, sessions, null).map((i) => i.key)).toEqual(['panel-board']);
    expect(paletteItems('CNT-0001', contents, sessions, null)[0]).toMatchObject({ view: { kind: 'video', contentId: 'CNT-0001', fresh: false } });
  });
});
