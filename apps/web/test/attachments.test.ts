import { describe, expect, it } from 'vitest';
import type { Material } from '../src/api/types.ts';
import { attachmentInfo } from '../src/lib/attachments.ts';

const mats = new Map<string, Material>([
  ['m1', { id: 'm1', name: '口播.mp4', scope: '_inbox', kind: 'video', path: 'data/media/_inbox/uploads/1-口播.mp4', size: 1, status: 'done', steps: [] }],
]);

describe('用户消息的附件', () => {
  it('runner 给的 {id, name, path}：直接用名字', () => {
    expect(attachmentInfo({ id: 'm9', name: '封面.jpg', path: 'data/media/a/封面.jpg' }, mats)).toEqual({ key: 'm9', name: '封面.jpg', path: 'data/media/a/封面.jpg' });
  });
  it('飞书还原的附件 id 为 null：用路径做 key，没名字时取文件名', () => {
    expect(attachmentInfo({ id: null, name: '', path: 'data/media/_inbox/uploads/2-录音.m4a' }, mats)).toEqual({ key: 'data/media/_inbox/uploads/2-录音.m4a', name: '2-录音.m4a', path: 'data/media/_inbox/uploads/2-录音.m4a' });
  });
  it('只有素材 id 或路径的旧数据：查素材列表，查不到就原样显示', () => {
    expect(attachmentInfo('m1', mats).name).toBe('口播.mp4');
    expect(attachmentInfo('data/media/x/y.mp4', mats).name).toBe('y.mp4');
    expect(attachmentInfo('m404', mats).name).toBe('m404');
  });
});
