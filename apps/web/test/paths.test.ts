import { describe, expect, it } from 'vitest';
import { renderMarkdown, splitPaths } from '../src/lib/markdown.ts';
import { fileUrl, findWorkspacePaths, linkLabel, mediaKind, normalizeWorkspacePath, pathTag, sessionName } from '../src/lib/paths.ts';

const paths = (text: string) => findWorkspacePaths(text).map((m) => m.path);

describe('路径识别', () => {
  it('认出三个目录下的路径', () => {
    expect(paths('成片在 data/media/CNT-0001/final/成片-v001.mp4 ，看看')).toEqual(['data/media/CNT-0001/final/成片-v001.mp4']);
    expect(paths('见 operations/contents/CNT-0001.md 和 reports/operations/index.html')).toEqual(['operations/contents/CNT-0001.md', 'reports/operations/index.html']);
  });

  it('句末标点、中文标点、括号不算进路径', () => {
    expect(paths('文件：data/media/a/b.mp4。')).toEqual(['data/media/a/b.mp4']);
    expect(paths('(data/media/a/b.jpg), 还有 data/media/a/c.png.')).toEqual(['data/media/a/b.jpg', 'data/media/a/c.png']);
    expect(paths('“data/media/a/b.mp4”')).toEqual(['data/media/a/b.mp4']);
  });

  it('文件名后直接跟中文时在扩展名处截断', () => {
    expect(paths('看data/media/CNT-0001/final/成片-v001.mp4里的开头')).toEqual(['data/media/CNT-0001/final/成片-v001.mp4']);
  });

  it('/workspace/ 和 ./ 前缀去掉；别的目录、半截词、.. 不算', () => {
    expect(paths('/workspace/data/media/x.mp4')).toEqual(['data/media/x.mp4']);
    expect(paths('./reports/a.html')).toEqual(['reports/a.html']);
    expect(paths('scripts/ops.py 和 mydata/media/x.mp4 和 /etc/operations/x')).toEqual([]);
    expect(paths('data/media/../secret.txt')).toEqual([]);
    expect(paths('只有 data/media/ 目录')).toEqual([]);
  });

  it('位置能还原原文', () => {
    const text = '在 /workspace/data/media/a.mp4 里';
    const [m] = findWorkspacePaths(text);
    expect(text.slice(m.start, m.end)).toBe('/workspace/data/media/a.mp4');
  });

  it('规整、链接、类型', () => {
    expect(normalizeWorkspacePath('data/media/%E6%88%90%E7%89%87.mp4')).toBe('data/media/成片.mp4');
    expect(normalizeWorkspacePath('https://example.com/data/media/a.mp4')).toBeNull();
    expect(fileUrl('data/media/CNT-0001/final/成片 v1.mp4')).toBe('/api/files/data/media/CNT-0001/final/%E6%88%90%E7%89%87%20v1.mp4');
    expect(mediaKind('a/B.MOV')).toBe('video');
    expect(mediaKind('a/b.webm')).toBe('video');
    expect(mediaKind('a/b.jpeg')).toBe('image');
    expect(mediaKind('a/b.md')).toBeNull();
    expect(linkLabel('data/media/a/成片.mp4')).toBe('成片.mp4');
    expect(linkLabel('data/media/CNT-0001/final/')).toBe('data/media/CNT-0001/final/');
  });

  it('纯文本拆成文字和路径片段', () => {
    expect(splitPaths('写入 operations/a.md 完成')).toEqual([{ text: '写入 ' }, { path: 'operations/a.md' }, { text: ' 完成' }]);
  });
});

function dom(html: string): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = html;
  return box;
}

describe('路径显示成引用标签', () => {
  it('成片、决策页、常见成果文件用中文名，其余去掉扩展名', () => {
    expect(pathTag('data/media/CNT-0001/final/成片-v1.mp4')).toEqual({ kind: '成片', name: 'v001' });
    expect(pathTag('operations/contents/CNT-0001/decisions/DEC-0003.md')).toEqual({ kind: '决策', name: '决策页' });
    expect(pathTag('operations/contents/CNT-0001/script.md')).toEqual({ kind: '文件', name: '口播稿' });
    expect(pathTag('operations/contents/CNT-0001/recording-guide.md')).toEqual({ kind: '文件', name: '录制指引' });
    expect(pathTag('data/media/_inbox/uploads/公司介绍.pdf')).toEqual({ kind: '文件', name: '公司介绍' });
    expect(pathTag('data/media/CNT-0001/raw/口播.mov')).toEqual({ kind: '视频', name: '口播' });
    expect(pathTag('data/media/CNT-0001/final/封面-v001.jpg')).toEqual({ kind: '图片', name: '封面-v001' });
    expect(pathTag('data/media/CNT-0001/')).toEqual({ kind: '文件夹', name: 'CNT-0001' });
  });
});

describe('对话在界面上的名字', () => {
  it('去掉标题里的路径和链接；什么都不剩或是缺省标题就叫新对话（旧标题在新规则之前起的）', () => {
    expect(sessionName('data/media/_inbox/uploads/对标视频.mp4 照这个做个模板')).toBe('照这个做个模板');
    expect(sessionName('https://v.douyin.com/abc/ 拆一下')).toBe('拆一下');
    expect(sessionName('data/media/_inbox/uploads/对标视频…')).toBe('新对话');
    expect(sessionName('新会话')).toBe('新对话');
    expect(sessionName(null)).toBe('新对话');
    expect(sessionName('抖音/小红书都发')).toBe('抖音/小红书都发');
  });
});

describe('Markdown 渲染', () => {
  it('渲染 Markdown，并清洗掉脚本和事件属性', () => {
    const box = dom(renderMarkdown('**粗体**\n\n<script>alert(1)</script><img src=x onerror="alert(2)"><a href="javascript:alert(3)">x</a>'));
    expect(box.querySelector('strong')?.textContent).toBe('粗体');
    expect(box.querySelector('script')).toBeNull();
    expect(box.innerHTML).not.toContain('onerror');
    expect(box.innerHTML).not.toContain('javascript:');
  });

  it('裸路径变引用标签（类别 + 名字，不露路径），视频在段落后内嵌播放器，同一文件只放一次', () => {
    const box = dom(renderMarkdown('成片：data/media/CNT-0001/final/成片-v001.mp4\n\n再说一次 data/media/CNT-0001/final/成片-v001.mp4'));
    const links = box.querySelectorAll('a.path');
    expect(links.length).toBe(2);
    expect(links[0].getAttribute('href')).toBe(fileUrl('data/media/CNT-0001/final/成片-v001.mp4'));
    expect(links[0].querySelector('.kind')?.textContent).toBe('成片');
    expect(links[0].querySelector('.name')?.textContent).toBe('v001');
    expect(links[0].getAttribute('title')).toBe('data/media/CNT-0001/final/成片-v001.mp4');
    expect(links[0].getAttribute('data-path')).toBe('data/media/CNT-0001/final/成片-v001.mp4');
    // 工作区文件在右侧面板开（Markdown 组件接管点击），不开新标签页
    expect(links[0].hasAttribute('target')).toBe(false);
    const videos = box.querySelectorAll('video');
    expect(videos.length).toBe(1);
    expect(videos[0].getAttribute('src')).toBe(fileUrl('data/media/CNT-0001/final/成片-v001.mp4'));
    expect(videos[0].hasAttribute('controls')).toBe(true);
    // 播放器紧跟在第一段后面
    expect(box.children[0].tagName).toBe('P');
    expect(box.children[1].tagName).toBe('FIGURE');
  });

  it('图片路径内嵌显示，其他文件只给链接', () => {
    const box = dom(renderMarkdown('封面：data/media/CNT-0001/final/封面-v001.jpg\n\n稿子：operations/contents/CNT-0001/口播稿.md'));
    expect(box.querySelectorAll('figure.media-image img').length).toBe(1);
    expect(box.querySelectorAll('figure').length).toBe(1);
    expect(box.querySelectorAll('a.path').length).toBe(2); // 只有正文里的两个；图片外层链接和下载链接不算
  });

  it('行内代码里的路径、Markdown 链接和图片都改到 /api/files/；外面的网页才开新标签页', () => {
    const md = '文件 `data/media/a/成片.mov`\n\n[录制指引](data/media/CNT-0001/录制指引.md)\n\n![封面](data/media/a/cover.png)\n\n[官网](https://example.com)';
    const box = dom(renderMarkdown(md));
    expect(box.querySelector('code')).toBeNull();
    const codeLink = box.querySelector('a.path-tag');
    expect(codeLink?.querySelector('.kind')?.textContent).toBe('视频');
    expect(codeLink?.querySelector('.name')?.textContent).toBe('成片');
    expect(box.querySelector('video')?.getAttribute('src')).toBe(fileUrl('data/media/a/成片.mov'));
    const guide = [...box.querySelectorAll('a')].find((a) => a.textContent === '录制指引');
    expect(guide?.getAttribute('href')).toBe(fileUrl('data/media/CNT-0001/录制指引.md'));
    expect(guide?.hasAttribute('target')).toBe(false);
    expect(guide?.getAttribute('data-path')).toBe('data/media/CNT-0001/录制指引.md');
    const site = [...box.querySelectorAll('a')].find((a) => a.textContent === '官网');
    expect(site?.getAttribute('target')).toBe('_blank');
    const img = box.querySelector('img');
    expect(img?.getAttribute('src')).toBe(fileUrl('data/media/a/cover.png'));
    expect(box.querySelectorAll('figure').length).toBe(1); // 只有视频；图片已经显示了，不再重复
  });

  it('代码块里的路径不动', () => {
    const box = dom(renderMarkdown('```\nffmpeg -i data/media/a.mp4\n```'));
    expect(box.querySelector('a')).toBeNull();
    expect(box.querySelector('video')).toBeNull();
  });

  it('agent 自己写的 video、iframe 标签被拿掉', () => {
    const box = dom(renderMarkdown('<video src="https://evil.example/x.mp4" autoplay></video><iframe src="https://evil.example"></iframe>'));
    expect(box.querySelector('video')).toBeNull();
    expect(box.querySelector('iframe')).toBeNull();
  });
});
