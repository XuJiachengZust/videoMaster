import { describe, expect, it } from 'vitest';
import { normalizeAccount, normalizeContent, normalizeDecision, normalizeIp, platformName } from '../src/api/normalize.ts';
import { renderMarkdown, splitFrontMatter } from '../src/lib/markdown.ts';
import { dirname, fileUrl, resolveRelative } from '../src/lib/paths.ts';

describe('档案接口规整', () => {
  it('决策：按文档的字段名，也收几种别名', () => {
    const page = 'operations/contents/CNT-0001/decisions/DEC-0002.md';
    expect(normalizeDecision({ id: 'DEC-0002', kind: '脚本', title: '确认口播稿', status: '待决定', content: 'CNT-0001', createdAt: 't1', page })).toEqual({
      id: 'DEC-0002',
      kind: '脚本',
      title: '确认口播稿',
      status: '待决定',
      content: 'CNT-0001',
      createdAt: 't1',
      decidedAt: null,
      page,
    });
    const alt = normalizeDecision({ decision_id: 'DEC-0003', type: '成片', title: 'x', status: '已决定', contentId: 'CNT-0002', openedAt: 't0', closedAt: 't2', pagePath: 'p.md' });
    expect(alt).toMatchObject({ id: 'DEC-0003', kind: '成片', content: 'CNT-0002', createdAt: 't0', decidedAt: 't2', page: 'p.md' });
    expect(normalizeDecision({ id: 'DEC-0004', content: { id: 'CNT-0009', title: '...' } })).toMatchObject({ content: 'CNT-0009', kind: '其他' });
    expect(normalizeDecision({ title: '没编号' })).toBeNull();
  });

  it('内容：所属 IP 和账号可能是编号，也可能是对象', () => {
    expect(normalizeContent({ id: 'CNT-0001', title: 't', stage: '脚本', status: '待确认', next: '确认', ip: 'IP-0001', account: 'ACC-0001' })).toMatchObject({ ip: 'IP-0001', account: 'ACC-0001', ipName: null });
    expect(normalizeContent({ id: 'CNT-0002', ip: { id: 'IP-0001', name: '李总' }, account: { id: 'ACC-0002', handle: '李总聊售后' } })).toMatchObject({
      ip: 'IP-0001',
      ipName: '李总',
      account: 'ACC-0002',
      accountName: '李总聊售后',
    });
    // 旧的 runner：ip 是 {dir, name}，没有编号
    expect(normalizeContent({ id: 'CNT-0003', planned_title: '旧', stage_status: '进行中', next_action: '写稿', ip: { dir: 'ip-1', name: '李总' } })).toMatchObject({
      title: '旧',
      status: '进行中',
      next: '写稿',
      ip: null,
      ipName: '李总',
    });
  });

  it('IP 和账号', () => {
    expect(normalizeIp({ id: 'IP-0001', name: '李总', doc: 'operations/ips/IP-0001.md', style: 'knowledge' })).toEqual({ id: 'IP-0001', name: '李总', doc: 'operations/ips/IP-0001.md', style: 'knowledge' });
    expect(normalizeAccount({ id: 'ACC-0001', ipId: 'IP-0001', platform: 'douyin', handle: '李总聊售后' })).toEqual({ id: 'ACC-0001', ip: 'IP-0001', platform: 'douyin', handle: '李总聊售后', url: null });
    expect(platformName('xiaohongshu')).toBe('小红书');
    expect(platformName('bilibili')).toBe('bilibili');
  });
});

describe('决策页', () => {
  const page = 'operations/contents/CNT-0001/decisions/DEC-0003.md';

  it('相对链接按决策页所在目录解析', () => {
    expect(dirname(page)).toBe('operations/contents/CNT-0001/decisions');
    expect(resolveRelative(dirname(page), '../口播稿.md')).toBe('operations/contents/CNT-0001/口播稿.md');
    expect(resolveRelative(dirname(page), './snap/封面.jpg')).toBe('operations/contents/CNT-0001/decisions/snap/封面.jpg');
    expect(resolveRelative('operations', '../../etc/passwd')).toBeNull();
    expect(resolveRelative('a', 'https://x.com/a.mp4')).toBeNull();
    expect(resolveRelative('a', '#top')).toBeNull();
  });

  it('front matter 拆成键值，正文照常渲染；快照里的成片照样内嵌', () => {
    const text = [
      '---',
      'id: DEC-0003',
      'kind: 成片',
      'content: CNT-0001',
      'status: 待决定',
      'empty:',
      '---',
      '',
      '# 确认成片',
      '',
      '### data/media/CNT-0001/final/成片-v001.mp4',
      '',
      '[脚本](../口播稿.md) ![封面](../../../../data/media/CNT-0001/final/封面-v001.jpg)',
    ].join('\n');
    const { meta, body } = splitFrontMatter(text);
    expect(meta).toEqual([
      ['id', 'DEC-0003'],
      ['kind', '成片'],
      ['content', 'CNT-0001'],
      ['status', '待决定'],
    ]);
    expect(body.startsWith('\n# 确认成片')).toBe(true);
    const box = document.createElement('div');
    box.innerHTML = renderMarkdown(body, { base: dirname(page) });
    expect(box.querySelector('video')?.getAttribute('src')).toBe(fileUrl('data/media/CNT-0001/final/成片-v001.mp4'));
    expect([...box.querySelectorAll('a')].find((a) => a.textContent === '脚本')?.getAttribute('href')).toBe(fileUrl('operations/contents/CNT-0001/口播稿.md'));
    expect(box.querySelector('img')?.getAttribute('src')).toBe(fileUrl('data/media/CNT-0001/final/封面-v001.jpg'));
  });

  it('没有 front matter 时原样返回', () => {
    expect(splitFrontMatter('# 标题\n\n---\n正文')).toEqual({ meta: [], body: '# 标题\n\n---\n正文' });
  });
});
