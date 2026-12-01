import { describe, expect, it } from 'vitest';
import { normalizeContentDetail } from '../src/api/normalize.ts';
import type { ContentDetail, ContentItem, DecisionRecord, IpRecord, StyleRecord } from '../src/api/types.ts';
import { defaultFor, homeBlocks, kanban, resolveStyle, sortDecisions, stageSteps, tabBody, tabForStage, videoTabs } from '../src/lib/stages.ts';

const item = (id: string, stage: string, status: string, updatedAt = '2026-10-29T08:00:00Z', extra: Partial<ContentItem> = {}): ContentItem => ({ id, title: id, stage, status, next: null, updatedAt, ...extra });
const dec = (id: string, status: string, createdAt: string, extra: Partial<DecisionRecord> = {}): DecisionRecord => ({ id, kind: '脚本', title: id, status, content: null, createdAt, decidedAt: null, page: null, ...extra });

describe('阶段进度', () => {
  it('当前阶段之前完成，待确认是 wait，暂停是 stopped', () => {
    expect(stageSteps({ stage: '脚本', status: '待确认' }).map((s) => s.state)).toEqual(['done', 'wait', 'todo', 'todo', 'todo', 'todo']);
    expect(stageSteps({ stage: '剪辑', status: '进行中' }).map((s) => s.state)).toEqual(['done', 'done', 'done', 'now', 'todo', 'todo']);
    expect(stageSteps({ stage: '录制', status: '暂停' })[2].state).toBe('stopped');
    expect(stageSteps({ stage: '已交付', status: '已确认' }).every((s) => s.state === 'done')).toBe(true);
    expect(stageSteps({ stage: '老阶段', status: '进行中' }).every((s) => s.state === 'todo')).toBe(true);
  });

  it('阶段对应的分页', () => {
    expect(tabForStage('已交付')).toBe('成片');
    expect(tabForStage('录制')).toBe('录制');
    expect(tabForStage(null)).toBe('选题');
  });
});

const detail = (over: Partial<ContentDetail> = {}): ContentDetail => ({
  ...item('CNT-0001', '脚本', '待确认'),
  styleInfo: null,
  files: [
    { name: 'script.md', path: 'operations/contents/CNT-0001/script.md', kind: 'script', updatedAt: null },
    { name: 'brief.md', path: 'operations/contents/CNT-0001/brief.md', kind: 'brief', updatedAt: null },
    { name: 'topics.md', path: 'operations/contents/CNT-0001/topics.md', kind: 'topics', updatedAt: null },
    { name: 'notes/草稿.md', path: 'operations/contents/CNT-0001/notes/草稿.md', kind: 'other', updatedAt: null },
  ],
  uploads: [],
  roughCut: null,
  finals: [],
  decisions: [dec('DEC-0001', '已决定', '2026-10-28T00:00:00Z'), dec('DEC-0002', '待决定', '2026-10-29T00:00:00Z')],
  sessions: [],
  ...over,
});

describe('视频详情的分页', () => {
  it('各页显示对应的成果，没有的显示“还没到这一步”', () => {
    const d = detail();
    expect(tabBody(d, '选题').files.map((f) => f.kind)).toEqual(['topics', 'brief']);
    expect(tabBody(d, '脚本').files.map((f) => f.name)).toEqual(['script.md']);
    expect(tabBody(d, '录制').empty).toBe(true);
    expect(tabBody(d, '剪辑').empty).toBe(true);
    expect(tabBody(d, '成片').empty).toBe(true);
    expect(tabBody(d, '决策').decisions.map((x) => x.id)).toEqual(['DEC-0002', 'DEC-0001']);
    expect(tabBody(d, '文件').files).toHaveLength(4);
  });

  it('剪辑页：到了剪辑阶段没粗剪片也不算空（显示风格）；有粗剪片就显示', () => {
    expect(tabBody(detail({ stage: '剪辑', status: '进行中' }), '剪辑').empty).toBe(false);
    const d = detail({ roughCut: 'data/media/CNT-0001/edit/cut/a-roll.mp4' });
    expect(tabBody(d, '剪辑')).toMatchObject({ empty: false, roughCut: 'data/media/CNT-0001/edit/cut/a-roll.mp4' });
  });

  it('录制页带已上传素材，成片页带各版本', () => {
    const m = { id: 'm1', name: 'a.mp4', scope: 'CNT-0001', kind: 'video', path: 'p', size: 1, status: 'done', steps: [] };
    expect(tabBody(detail({ uploads: [m] }), '录制')).toMatchObject({ empty: false, uploads: [m] });
    const finals = [{ version: '2', video: 'v2.mp4', cover: 'c2.jpg' }];
    expect(tabBody(detail({ finals }), '成片')).toMatchObject({ empty: false, finals });
  });

  it('分页列表：快速模式没有“文件”，专家模式有；标出当前阶段、未到的阶段、待决定数', () => {
    const fast = videoTabs(detail(), 'fast');
    expect(fast.map((t) => t.id)).toEqual(['选题', '脚本', '录制', '剪辑', '成片', '决策']);
    expect(fast.find((t) => t.current)?.id).toBe('脚本');
    expect(fast.filter((t) => !t.reached).map((t) => t.id)).toEqual(['录制', '剪辑', '成片']);
    expect(fast.find((t) => t.id === '决策')?.count).toBe(1);
    expect(videoTabs(detail(), 'expert').map((t) => t.id)).toContain('文件');
  });
});

describe('看板和工作台', () => {
  const list = [
    item('CNT-0001', '成片', '待确认', '2026-10-29T09:00:00Z'),
    item('CNT-0002', '已交付', '已确认', '2026-10-25T09:00:00Z'),
    item('CNT-0003', '脚本', '待确认', '2026-10-28T09:00:00Z'),
    item('CNT-0004', '脚本', '进行中', '2026-10-29T10:00:00Z'),
    item('CNT-0005', '剪辑', '取消', '2026-10-20T09:00:00Z'),
    item('CNT-0006', '奇怪', '进行中', '2026-10-20T09:00:00Z'),
  ];

  it('看板按阶段分列、新的在前；快速模式不显示已取消，认不出的阶段放进选题', () => {
    const fast = kanban(list, 'fast');
    expect(fast.map((c) => c.stage)).toEqual(['选题', '脚本', '录制', '剪辑', '成片', '已交付']);
    expect(fast[1].items.map((c) => c.id)).toEqual(['CNT-0004', 'CNT-0003']);
    expect(fast[3].items).toEqual([]);
    expect(fast[0].items.map((c) => c.id)).toEqual(['CNT-0006']);
    expect(kanban(list, 'expert')[3].items.map((c) => c.id)).toEqual(['CNT-0005']);
  });

  it('工作台：待拍板按时间、进行中不含已交付和取消、最近成片只取成片和已交付', () => {
    const decs = [dec('DEC-1', '待决定', '2026-10-27T00:00:00Z'), dec('DEC-2', '已决定', '2026-10-29T00:00:00Z'), dec('DEC-3', '待决定', '2026-10-29T00:00:00Z')];
    const b = homeBlocks(list, decs);
    expect(b.pending.map((d) => d.id)).toEqual(['DEC-3', 'DEC-1']);
    expect(b.active.map((c) => c.id)).toEqual(['CNT-0004', 'CNT-0001', 'CNT-0003', 'CNT-0006']);
    expect(b.finished.map((c) => c.id)).toEqual(['CNT-0001', 'CNT-0002']);
  });

  it('决策记录：待决定在前，其余新的在前', () => {
    const decs = [dec('A', '已决定', '2026-10-01T00:00:00Z', { decidedAt: '2026-10-28T00:00:00Z' }), dec('B', '作废', '2026-10-27T00:00:00Z'), dec('C', '待决定', '2026-10-02T00:00:00Z')];
    expect(sortDecisions(decs).map((d) => d.id)).toEqual(['C', 'A', 'B']);
  });
});

describe('风格', () => {
  const ips: IpRecord[] = [
    { id: 'IP-0001', name: '李总', style: 'knowledge' },
    { id: 'IP-0002', name: '王律师', style: null },
  ];
  const styles: StyleRecord[] = [
    { id: 'clean', name: '简洁口播', kind: 'builtin' },
    { id: 'knowledge', name: '知识卡片', kind: 'builtin' },
    { id: 'STY-0001', name: '老板讲故事', kind: 'custom', base: 'business' },
  ];

  it('本条指定 → IP 默认 → 缺省 clean；详情接口给了就用它的', () => {
    expect(resolveStyle({ style: 'STY-0001', ip: 'IP-0001' }, ips, styles)).toEqual({ id: 'STY-0001', name: '老板讲故事', from: 'content' });
    expect(resolveStyle({ style: null, ip: 'IP-0001' }, ips, styles)).toEqual({ id: 'knowledge', name: '知识卡片', from: 'ip' });
    expect(resolveStyle({ style: null, ip: 'IP-0002' }, ips, styles)).toEqual({ id: 'clean', name: '简洁口播', from: 'default' });
    expect(resolveStyle({ style: null, ip: null, styleInfo: { id: 'variety', name: '综艺花字', from: 'content' } }, ips, styles).from).toBe('content');
  });

  it('哪些 IP 把它设为默认', () => {
    expect(defaultFor(styles[1], ips).map((i) => i.name)).toEqual(['李总']);
    expect(defaultFor(styles[0], ips)).toEqual([]);
  });

  it('详情接口的 style 对象拆成 styleInfo；本条指定时 style 记编号', () => {
    const raw = { id: 'CNT-0005', title: 't', stage: '剪辑', status: '进行中', ip: 'IP-0001', style: { id: 'variety', name: '综艺花字', from: 'content' }, files: [{ name: 'script.md', path: 'p/script.md', kind: 'script', updatedAt: 'x' }], finals: [{ version: 2, video: 'v2.mp4' }, { version: 1, cover: 'c1.png' }], decisions: [], sessions: [{ id: 's1', title: '', source: 'web', createdAt: '', updatedAt: '', running: false, content: 'CNT-0005' }] };
    const d = normalizeContentDetail(raw)!;
    expect(d.styleInfo).toEqual({ id: 'variety', name: '综艺花字', from: 'content' });
    expect(d.style).toBe('variety');
    expect(d.finals).toEqual([{ version: '2', video: 'v2.mp4', cover: null }, { version: '1', video: null, cover: 'c1.png' }]);
    expect(d.sessions[0].id).toBe('s1');
    expect(normalizeContentDetail({ ...raw, style: { id: 'knowledge', name: '知识卡片', from: 'ip' } })!.style).toBeNull();
  });
});

