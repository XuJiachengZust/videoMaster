import { describe, expect, it } from 'vitest';
import { effectivePanel, hrefFor, parseRoute, samePanel, type Panel, type View } from '../src/lib/route.ts';

const loc = (pathname: string, search = '', hash = '') => ({ pathname, search, hash });

describe('路由：对话是主体，面板在查询参数里', () => {
  it('新对话、某个对话、某条视频', () => {
    expect(parseRoute(loc('/'))).toEqual({ view: { kind: 'new' }, panel: undefined });
    expect(parseRoute(loc('/chat/abc-1')).view).toEqual({ kind: 'chat', sessionId: 'abc-1' });
    expect(parseRoute(loc('/chat/a%20b/')).view).toEqual({ kind: 'chat', sessionId: 'a b' });
    expect(parseRoute(loc('/videos/CNT-0003')).view).toEqual({ kind: 'video', contentId: 'CNT-0003', fresh: false });
    expect(parseRoute(loc('/videos/CNT-0003', '?new=1')).view).toEqual({ kind: 'video', contentId: 'CNT-0003', fresh: true });
  });

  it('面板：六个视图、文件、决策页；none 是明确收起，乱写的当没写', () => {
    expect(parseRoute(loc('/chat/s1', '?panel=knowledge')).panel).toEqual({ id: 'knowledge' });
    expect(parseRoute(loc('/chat/s1', '?panel=video&tab=%E8%84%9A%E6%9C%AC')).panel).toEqual({ id: 'video', tab: '脚本' });
    expect(parseRoute(loc('/chat/s1', '?panel=doc&path=operations/contents/CNT-0001/script.md')).panel).toEqual({ id: 'doc', path: 'operations/contents/CNT-0001/script.md' });
    expect(parseRoute(loc('/chat/s1', '?panel=decision&id=DEC-0003')).panel).toEqual({ id: 'decision', dec: 'DEC-0003' });
    expect(parseRoute(loc('/chat/s1', '?panel=none')).panel).toBeNull();
    expect(parseRoute(loc('/chat/s1', '?panel=xx')).panel).toBeUndefined();
    expect(parseRoute(loc('/chat/s1', '?panel=doc')).panel).toBeUndefined();
  });

  it('旧地址照样能开：/sessions/<id>、/knowledge、/videos/<CNT>?tab=、#session=', () => {
    expect(parseRoute(loc('/sessions/s9')).view).toEqual({ kind: 'chat', sessionId: 's9' });
    expect(parseRoute(loc('/knowledge'))).toEqual({ view: { kind: 'new' }, panel: { id: 'knowledge' } });
    expect(parseRoute(loc('/videos')).panel).toEqual({ id: 'board' });
    expect(parseRoute(loc('/videos/CNT-0002', '?tab=%E6%88%90%E7%89%87')).panel).toEqual({ id: 'video', tab: '成片' });
    expect(parseRoute(loc('/', '', '#session=s1'))).toEqual({ view: { kind: 'chat', sessionId: 's1' }, panel: undefined });
  });

  it('没有全局模式：旧地址里的 mode=process／boss 不认，生成的地址也不写', () => {
    expect(parseRoute(loc('/chat/s1', '?mode=process'))).toEqual({ view: { kind: 'chat', sessionId: 's1' }, panel: undefined });
    expect(parseRoute(loc('/', '', '#session=s1&mode=boss'))).toEqual({ view: { kind: 'chat', sessionId: 's1' }, panel: undefined });
    expect(hrefFor({ kind: 'chat', sessionId: 's1' }, undefined)).toBe('/chat/s1');
  });

  it('生成地址：收起写 panel=none，来回不变', () => {
    expect(hrefFor({ kind: 'chat', sessionId: 's1' }, { id: 'styles' })).toBe('/chat/s1?panel=styles');
    expect(hrefFor({ kind: 'new' }, null)).toBe('/?panel=none');
    expect(hrefFor({ kind: 'video', contentId: 'CNT-0001', fresh: true }, undefined)).toBe('/videos/CNT-0001?new=1');
    const cases: [View, Panel | null | undefined][] = [
      [{ kind: 'chat', sessionId: 'x/y' }, { id: 'doc', path: 'data/media/CNT-0001/final/成片-v001.mp4' }],
      [{ kind: 'video', contentId: 'CNT-0009', fresh: false }, { id: 'video', tab: '录制' }],
      [{ kind: 'new' }, { id: 'decision', dec: 'DEC-0001' }],
      [{ kind: 'chat', sessionId: 's2' }, null],
    ];
    for (const [view, panel] of cases) {
      const href = hrefFor(view, panel);
      const [path, search] = href.split('?');
      expect(parseRoute(loc(path, `?${search}`))).toEqual({ view, panel });
    }
  });
});

describe('面板缺省开不开', () => {
  it('地址里写了就照写；没写时桌面上专家模式的视频的对话打开“这条视频”，快速模式收起', () => {
    expect(effectivePanel(undefined, 'expert', 'CNT-0001')).toEqual({ id: 'video' });
    expect(effectivePanel(undefined, 'fast', 'CNT-0001')).toBeNull();
    expect(effectivePanel(undefined, 'fast', 'CNT-0001', { defaultVideo: true })).toEqual({ id: 'video' });
    expect(effectivePanel(null, 'expert', 'CNT-0001')).toBeNull();
    expect(effectivePanel({ id: 'styles' }, 'fast', null)).toEqual({ id: 'styles' });
  });
  it('窄屏不自动打开（会盖住对话）；没绑视频时“这条视频”收起', () => {
    expect(effectivePanel(undefined, 'expert', 'CNT-0001', { side: false })).toBeNull();
    expect(effectivePanel(undefined, 'fast', 'CNT-0001', { side: false, defaultVideo: true })).toBeNull();
    expect(effectivePanel({ id: 'video' }, 'expert', null)).toBeNull();
  });
  it('同一个面板', () => {
    expect(samePanel({ id: 'doc', path: 'a' }, { id: 'doc', path: 'a' })).toBe(true);
    expect(samePanel({ id: 'doc', path: 'a' }, { id: 'doc', path: 'b' })).toBe(false);
    expect(samePanel(null, null)).toBe(true);
    expect(samePanel({ id: 'video', tab: '脚本' }, { id: 'video' })).toBe(true);
  });
});
