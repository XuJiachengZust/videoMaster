// 快速／专家模式、主题、字体库、视频工作台、对比图：接口规整和纯函数（docs/mvp.md“视频的模式：快速和专家”“Remotion 底座：快速模式和专家模式”）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/api/client.ts';
import { normalizeContent, normalizeFont, normalizeModeSwitch, normalizeStudio, normalizeTheme, normalizeVersion } from '../src/api/normalize.ts';
import { deriveView } from '../src/lib/derive.ts';
import { actions, INTENT_TYPES, intentPlaceholder, normalizeIntent } from '../src/lib/intents.ts';
import { chrome } from '../src/lib/layout.ts';
import { addRef, frameLabel, normalizeRefs, refChip, refKey, refOf, refPanel, sendBody, type Ref } from '../src/lib/refs.ts';
import { benchChatWidth, canOpenBench, nextSelection, sortVersions, versionFiles, versionName } from '../src/lib/studio.ts';
import { fontName, fontOptions, fontPreviews, friendlyField, normalizeHex, themeErrors, themeSummary } from '../src/lib/theme.ts';
import { MODE_NAME, viewModeFor } from '../src/lib/viewmode.ts';
import type { FontRecord, StudioState } from '../src/api/types.ts';
import { build } from './fixtures.ts';

afterEach(() => vi.unstubAllGlobals());

const font = (id: string, extra: Partial<FontRecord> = {}): FontRecord => ({ id, name: id, use: null, license: 'OFL', available: true, preview: null, ...extra });

describe('视频的模式', () => {
  it('只有明确是 expert 才算专家，没给（老 runner）和别的值都当快速', () => {
    expect(normalizeContent({ id: 'CNT-0007', mode: 'expert' })!.mode).toBe('expert');
    expect(normalizeContent({ id: 'CNT-0001', mode: 'fast' })!.mode).toBe('fast');
    expect(normalizeContent({ id: 'CNT-0001' })!.mode).toBe('fast');
    expect(normalizeContent({ id: 'CNT-0001', mode: 'pro' })!.mode).toBe('fast');
  });

  it('对话按它绑的视频的模式显示：专家的视频才按专家；快速的视频、没绑视频、飞书会话都按快速', () => {
    expect(viewModeFor({ mode: 'expert' }, { source: 'web' })).toBe('expert');
    expect(viewModeFor({ mode: 'expert' })).toBe('expert');
    expect(viewModeFor({ mode: 'fast' }, { source: 'web' })).toBe('fast');
    expect(viewModeFor({}, { source: 'web' })).toBe('fast');
    expect(viewModeFor(undefined, { source: 'web' })).toBe('fast');
    expect(viewModeFor(null)).toBe('fast');
    expect(viewModeFor({ mode: 'expert' }, { source: 'feishu' })).toBe('fast');
    expect(MODE_NAME).toEqual({ fast: '快速模式', expert: '专家模式' });
  });

  it('列表里的 studio 只认 ready／preparing／none；切模式的返回没给 studio 当 none', () => {
    expect(normalizeContent({ id: 'CNT-0007', mode: 'expert', studio: 'ready' })!.studio).toBe('ready');
    expect(normalizeContent({ id: 'CNT-0007', mode: 'expert', studio: 'yes' })).not.toHaveProperty('studio');
    expect(normalizeContent({ id: 'CNT-0007', mode: 'expert' })).not.toHaveProperty('studio');
    expect(normalizeModeSwitch({ id: 'CNT-0005', mode: 'expert', studio: 'preparing' }, 'CNT-0005')).toEqual({ id: 'CNT-0005', mode: 'expert', studio: 'preparing' });
    expect(normalizeModeSwitch({ mode: 'fast' }, 'CNT-0005')).toEqual({ id: 'CNT-0005', mode: 'fast', studio: 'none' });
  });

  it('切模式：POST /api/contents/:cnt/mode {mode}；409 时带上 runner 给的原因，没给原因用默认的一句', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let reply = () => new Response(JSON.stringify({ id: 'CNT-0005', mode: 'expert', studio: 'preparing' }), { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (calls.push({ url, init }), reply())));
    expect(await api.setMode('CNT-0005', 'expert')).toEqual({ id: 'CNT-0005', mode: 'expert', studio: 'preparing' });
    expect(calls[0].url).toBe('/api/contents/CNT-0005/mode');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ mode: 'expert' });
    reply = () => new Response(JSON.stringify({ error: '这条视频已经在视频工作台里精修过，不能退回快速模式' }), { status: 409 });
    const err = await api.setMode('CNT-0007', 'fast').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
    expect(err.message).toBe('这条视频已经在视频工作台里精修过，不能退回快速模式');
    reply = () => new Response('', { status: 409 });
    expect((await api.setMode('CNT-0007', 'fast').catch((e) => e)).message).toBe('这条视频已经在视频工作台里精修过，不能退回快速模式');
  });

  it('能不能开工作台：专家模式，手机上不给', () => {
    expect(canOpenBench({ mode: 'expert' }, 'desktop')).toBe(true);
    expect(canOpenBench({ mode: 'expert' }, 'tablet')).toBe(true);
    expect(canOpenBench({ mode: 'expert' }, 'mobile')).toBe(false);
    expect(canOpenBench({ mode: 'fast' }, 'desktop')).toBe(false);
    expect(canOpenBench(undefined, 'desktop')).toBe(false);
  });

  it('工作台开着：左栏收成抽屉，参考面板盖在 Studio 上；手机照旧', () => {
    expect(chrome('desktop', true)).toEqual({ rail: 'drawer', panel: 'overlay' });
    expect(chrome('tablet', true)).toEqual({ rail: 'drawer', panel: 'overlay' });
    expect(chrome('desktop')).toEqual({ rail: 'docked', panel: 'side' });
    expect(chrome('mobile', true)).toEqual({ rail: 'drawer', panel: 'fullscreen' });
  });

  it('切到专家模式不再是动作（直接调接口）；老会话里的 to_expert 动作标签照旧按记下的名字显示', () => {
    expect(INTENT_TYPES).not.toContain('to_expert');
    expect('switchToExpert' in actions).toBe(false);
    expect(intentPlaceholder({ type: 'to_expert' } as never)).toBeNull();
    expect(normalizeIntent({ type: 'to_expert', label: '切到专家模式' })).toEqual({ type: 'to_expert', label: '切到专家模式' });
    expect(normalizeIntent({ type: 'to_expert' })).toBeNull();
  });
});

describe('主题', () => {
  it('show 的结果：嵌套的 overrides 算“改过”，没改的取合并后的值（resolved），都没有就是 null', () => {
    const t = normalizeTheme({
      target: 'CNT-0007',
      mode: 'expert',
      style: 'CNT-0007 的工程主题',
      from: 'studio',
      file: 'data/media/CNT-0007/studio/theme.json',
      base: 'business',
      overrides: { fonts: { title: 'wenkai' } },
      resolved: { fonts: { title: 'wenkai', body: 'sans' }, colors: { accent: '#C9A45C' } },
    })!;
    expect(t.mode).toBe('expert');
    expect(t.file).toBe('data/media/CNT-0007/studio/theme.json');
    expect(t.fields['fonts.title']).toEqual({ value: 'wenkai', overridden: true });
    expect(t.fields['fonts.body']).toEqual({ value: 'sans', overridden: false });
    expect(t.fields['colors.accent']).toEqual({ value: '#C9A45C', overridden: false });
    expect(t.fields['colors.accent2']).toEqual({ value: null, overridden: false });
  });

  it('扁平写法的 overrides、包一层 {theme} 也认；target 没给用请求的那个', () => {
    const t = normalizeTheme({ theme: { mode: 'fast', base: 'clean', style: { id: 'STY-0009', name: '售后的主题' }, overrides: { 'colors.accent': '#FF7A1A' } } }, 'CNT-0001')!;
    expect(t.target).toBe('CNT-0001');
    expect(t.style).toBe('STY-0009');
    expect(t.styleName).toBe('售后的主题');
    expect(t.fields['colors.accent']).toEqual({ value: '#FF7A1A', overridden: true });
    expect(normalizeTheme(null)).toBeNull();
  });

  it('摘要一行：标题、正文的字体名，不知道的写“随风格”', () => {
    const fonts = [font('wenkai', { name: '霞鹜文楷' }), font('sans', { name: '思源黑体' })];
    const t = normalizeTheme({ overrides: { fonts: { title: 'wenkai' } } }, 'CNT-0001')!;
    expect(themeSummary(t, fonts)).toBe('标题 霞鹜文楷　正文 随风格');
    expect(fontName('serif', [])).toBe('宋体');
    expect(fontName(null, fonts)).toBeNull();
  });

  it('颜色写法统一成大写 #RRGGBB，#RGB 展开，不是颜色返回 null', () => {
    expect(normalizeHex('#ff7a1a')).toBe('#FF7A1A');
    expect(normalizeHex('ff7a1a')).toBe('#FF7A1A');
    expect(normalizeHex('#f80')).toBe('#FF8800');
    expect(normalizeHex('accent')).toBeNull();
    expect(normalizeHex('#12345')).toBeNull();
  });

  it('改主题失败的原因：一行一个，字段路径换成中文名（第二强调色不会被换成“强调色2”）', () => {
    expect(friendlyField('colors.accent2: 和强调色一样')).toBe('第二强调色：和强调色一样');
    expect(themeErrors({ error: 'colors.accent：不是颜色，要写成 #RRGGBB\nfonts.title：字体库里没有 abc' })).toEqual(['强调色：不是颜色，要写成 #RRGGBB', '标题字体：字体库里没有 abc']);
    expect(themeErrors({ error: { 'fonts.body': '字体库里没有 x' } })).toEqual(['正文字体：字体库里没有 x']);
    expect(themeErrors({ error: '检查没通过', errors: [{ field: 'colors.accent', error: '太暗' }] })).toEqual(['强调色：太暗']);
    // runner 的写法：{error: 笼统的一段, fields: [{field, reason}]}，只取逐项的
    expect(themeErrors({ error: '主题没改：\n  colors.accent：不是颜色', fields: [{ field: 'colors.accent', reason: '不是颜色，要写成 #RRGGBB' }, { field: '', reason: '风格检查没通过' }] })).toEqual([
      '强调色：不是颜色，要写成 #RRGGBB',
      '风格检查没通过',
    ]);
    expect(themeErrors({})).toEqual([]);
  });

  it('PATCH 不通过（400）：ApiError.reasons 是逐项原因；请求体只带有内容的 set、reset', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'colors.accent2：和强调色一样，画面上分不出来' }), { status: 400 }));
    vi.stubGlobal('fetch', fetch);
    const err = await api.patchTheme('CNT-0005', { set: { 'colors.accent2': '#FF2E88' }, reset: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.reasons).toEqual(['第二强调色：和强调色一样，画面上分不出来']);
    expect(err.message).toBe('第二强调色：和强调色一样，画面上分不出来');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/themes/CNT-0005');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ set: { 'colors.accent2': '#FF2E88' } });
  });

  it('PATCH 成功返回新的主题', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ target: 'CNT-0005', mode: 'fast', base: 'variety', overrides: { fonts: { title: 'smiley' } } }), { status: 200 })));
    const t = await api.patchTheme('CNT-0005', { set: { 'fonts.title': 'smiley' } });
    expect(t.fields['fonts.title']).toEqual({ value: 'smiley', overridden: true });
  });
});

describe('字体库', () => {
  it('规整：use 是列表时连起来，available 没给当在，preview 是工作区路径', () => {
    expect(normalizeFont({ id: 'wenkai', name: '霞鹜文楷', use: ['标题', '字卡'], license: 'OFL-1.1', preview: 'data/media/_styles/fonts/wenkai.jpg' })).toEqual({
      id: 'wenkai',
      name: '霞鹜文楷',
      use: '标题、字卡',
      license: 'OFL-1.1',
      available: true,
      preview: 'data/media/_styles/fonts/wenkai.jpg',
    });
    expect(normalizeFont({ id: 'mashan', available: false })!.available).toBe(false);
    expect(normalizeFont({ name: '没有编号' })).toBeNull();
  });

  it('标题、正文下拉不列等宽；文件不在的排后面', () => {
    const list = fontOptions([font('mono'), font('mashan', { available: false }), font('sans'), font('wenkai')]);
    expect(list.map((f) => f.id)).toEqual(['sans', 'wenkai', 'mashan']);
  });

  it('预览图：每款一张就各放各的；都是同一张就是字体表，放在下拉顶上', () => {
    expect(fontPreviews([font('a', { preview: 'a.jpg' }), font('b', { preview: 'b.jpg' })])).toEqual({ kind: 'each' });
    expect(fontPreviews([font('a', { preview: 'fonts.jpg' }), font('b', { preview: 'fonts.jpg' })])).toEqual({ kind: 'sheet', path: 'fonts.jpg' });
    expect(fontPreviews([font('a'), font('b')])).toEqual({ kind: 'none' });
  });

  it('接口包一层 {fonts, preview}：外层的 preview 当作所有字体共用的字体表', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ fonts: [{ id: 'sans', name: '思源黑体' }, { id: 'serif', name: '思源宋体' }], preview: 'data/media/_styles/fonts.jpg' }), { status: 200 })));
    const fonts = await api.fonts();
    expect(fonts.map((f) => f.preview)).toEqual(['data/media/_styles/fonts.jpg', 'data/media/_styles/fonts.jpg']);
    expect(fontPreviews(fontOptions(fonts))).toEqual({ kind: 'sheet', path: 'data/media/_styles/fonts.jpg' });
  });
});

describe('视频工作台', () => {
  const state = (seq: number | null, extra: Record<string, unknown> = {}): StudioState =>
    normalizeStudio({
      running: true,
      url: 'http://127.0.0.1:3101',
      ...(seq === null ? {} : { selection: { seq, frame: 361, composition: 'Main', element: 'CardTitle', label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', image: 'data/media/CNT-0008/studio/stills/361.png', ...extra } }),
    });

  it('状态规整：running、url、selection（帧取整）', () => {
    expect(normalizeStudio({ running: false })).toEqual({ running: false, starting: false, url: null, selection: null });
    expect(normalizeStudio({ running: false, starting: true }).starting).toBe(true);
    const s = state(3, { frame: 360.6 });
    expect(s.selection).toMatchObject({ seq: 3, frame: 361, label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42' });
    expect(normalizeStudio({ running: true, selection: { frame: 1 } }).selection).toBeNull();
  });

  it('选中变成画面引用：刚打开时只记下 seq（以前选的不加），seq 变了才加', () => {
    let r = nextSelection(undefined, state(4), 'CNT-0008');
    expect(r).toEqual({ seen: 4, ref: null });
    r = nextSelection(r.seen, state(4), 'CNT-0008');
    expect(r.ref).toBeNull();
    r = nextSelection(r.seen, state(5), 'CNT-0008');
    expect(r.seen).toBe(5);
    expect(r.ref).toEqual({
      type: 'frame',
      id: 'CNT-0008',
      frame: 361,
      label: '<CardTitle> 字卡标题',
      source: 'src/scenes/Hook.tsx:42',
      composition: 'Main',
      path: 'data/media/CNT-0008/studio/stills/361.png',
    });
    // 刚打开时还没选过，之后第一次选就加
    r = nextSelection(undefined, state(null), 'CNT-0008');
    expect(r).toEqual({ seen: null, ref: null });
    expect(nextSelection(r.seen, state(1), 'CNT-0008').ref).not.toBeNull();
    // Studio 选中被清掉：不加，记住的 seq 不丢
    expect(nextSelection(5, state(null), 'CNT-0008')).toEqual({ seen: 5, ref: null });
  });

  it('版本：v003 的写法、改了几个文件、新的在前', () => {
    const vs = [normalizeVersion({ version: '001', at: '2026-11-03T08:00:00Z', files: 5 })!, normalizeVersion({ version: '2', at: '2026-11-03T09:00:00Z', files: ['src/scenes/Hook.tsx'] })!];
    expect(versionName('2')).toBe('v002');
    expect(versionName('v010')).toBe('v010');
    expect(versionFiles(vs[0])).toBe('改了 5 个文件');
    expect(versionFiles(vs[1])).toBe('改了 1 个文件');
    expect(sortVersions(vs).map((v) => v.version)).toEqual(['2', '001']);
    expect(normalizeVersion({ at: 'x' })).toBeNull();
  });

  it('对话栏宽度：缺省约三分之一，360–560 之间，并且给 Studio 留至少 560', () => {
    expect(benchChatWidth(null, 1440)).toBe(461);
    expect(benchChatWidth(200, 1440)).toBe(360);
    expect(benchChatWidth(900, 1440)).toBe(560);
    expect(benchChatWidth(500, 1000)).toBe(440);
    expect(benchChatWidth(500, 800)).toBe(360);
  });
});

describe('画面引用', () => {
  const frame = (frame: number, cid = 'CNT-0008'): Ref => ({ type: 'frame', id: cid, frame, label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', composition: 'Main' });

  it('标签：画面 第 361 帧 · 字卡标题（元件名和源码位置只在悬停提示里）', () => {
    expect(refChip(frame(361))).toEqual({ kind: '画面', text: '第 361 帧 · 字卡标题', title: '<CardTitle> 字卡标题 · src/scenes/Hook.tsx:42' });
    expect(frameLabel('<Caption>')).toBe('Caption');
    expect(frameLabel('字幕')).toBe('字幕');
  });

  it('一条视频只留一个画面引用：新选的替换旧的；别的视频的、别的引用不动', () => {
    const kb: Ref = { type: 'knowledge', id: 'KB-0003', label: '资料' };
    let r = addRef([kb], frame(361));
    expect(r).toEqual({ list: [kb, frame(361)], added: true });
    r = addRef(r.list, frame(361));
    expect(r.added).toBe(false);
    r = addRef(r.list, frame(420));
    expect(r.list).toEqual([kb, frame(420)]);
    r = addRef(r.list, frame(10, 'CNT-0009'));
    expect(r.list).toHaveLength(3);
    expect(refKey(frame(420))).toBe('frame:CNT-0008:420:src/scenes/Hook.tsx:42');
  });

  it('从 user 事件里还原；字段不全的丢掉；发消息时原样带上', () => {
    const raw = [{ type: 'frame', id: 'CNT-0008', frame: 361, label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42', composition: 'Main', path: 'data/media/CNT-0008/studio/stills/361.png' }, { type: 'frame', id: 'CNT-0008' }, { type: 'frame', frame: 3 }];
    const refs = normalizeRefs(raw);
    expect(refs).toEqual([raw[0]]);
    expect(sendBody({ text: '字大一点', attachments: [], refs }).refs).toEqual([raw[0]]);
  });

  it('没有工作台时点它：有截图看截图，没有看这条视频', () => {
    expect(refPanel({ ...frame(361), path: 'data/media/CNT-0008/studio/stills/361.png' } as Ref)).toEqual({ id: 'doc', path: 'data/media/CNT-0008/studio/stills/361.png' });
    expect(refPanel(frame(361))).toEqual({ id: 'video', cid: 'CNT-0008' });
  });

  it('refOf.frame 从 Studio 的选中构造，没有的字段不写', () => {
    expect(refOf.frame('CNT-0008', { frame: 12, label: '字幕', source: null, composition: null, image: null })).toEqual({ type: 'frame', id: 'CNT-0008', frame: 12, label: '字幕' });
  });
});

describe('改前／改后', () => {
  const events = build([
    { kind: 'user', text: '字大一点', mode: 'process', source: 'web', attachments: [], refs: [{ type: 'frame', id: 'CNT-0008', frame: 361, label: '字卡标题' }] },
    { kind: 'tool', toolUseId: 't1', name: 'Edit', summary: '修改 data/media/CNT-0008/studio/src/scenes/Hook.tsx' },
    { kind: 'tool_result', toolUseId: 't1', isError: false, summary: '已改' },
    { kind: 'assistant', text: '改好了。' },
    { kind: 'turn_end', ok: true, costUsd: 0.1, durationMs: 9000, lastAssistantSeq: 4, denials: [] },
    { kind: 'compare', content: 'CNT-0008', frame: 361, before: 'data/media/CNT-0008/studio/.compare/361-before.png', after: 'data/media/CNT-0008/studio/.compare/361-after.png' },
    { kind: 'compare', content: 'CNT-0008', frame: 12, before: '', after: 'x.png' },
  ]);

  it('快速模式也显示对比图；两张图不全的不显示', () => {
    const fast = deriveView(events, { mode: 'fast', running: false });
    expect(fast.map((i) => i.type)).toEqual(['user', 'assistant', 'compare']);
    const expert = deriveView(events, { mode: 'expert', running: false });
    expect(expert.map((i) => i.type)).toEqual(['user', 'ops', 'assistant', 'turn_end', 'compare']);
    const cmp = expert.at(-1)!;
    expect(cmp.type === 'compare' && cmp.event.frame).toBe(361);
  });
});
