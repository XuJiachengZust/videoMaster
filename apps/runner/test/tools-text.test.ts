// vc voiceover、vc extract-text（改写自模板测试 test_extract_text.py）、zip 读写，以及 vc 对工具类子命令的分派。
// 和 Python 原版逐个对比的用例在 tools-parity.test.ts。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { htmlUnescape } from '../src/tools/extract-text.ts';
import { makeZip, ZipError, ZipMissing, ZipReader } from '../src/tools/zip.ts';
import { HELP, main, TOOLS } from '../src/vc/main.ts';

async function vc(args: string[], cwd: string) {
  let stdout = '';
  let stderr = '';
  const code = await main(args, { cwd, env: { ...process.env, VC_WORKSPACE: '' }, out: (t) => (stdout += t), err: (t) => (stderr += t) });
  const lines = stdout.trimEnd().split('\n');
  let json: any = null;
  try {
    json = JSON.parse(lines.at(-1) ?? '');
  } catch {
    json = null;
  }
  return { code, stdout, stderr, json, text: json === null ? stdout : lines.slice(0, -1).join('\n') + (lines.length > 1 ? '\n' : '') };
}

const DOCX =
  '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>门店</w:t></w:r><w:r><w:t xml:space="preserve">装修 </w:t></w:r>' +
  '<w:r><w:t>避坑</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>预算 &lt;10 万 &amp; 工期</w:t></w:r></w:p>' +
  '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格里的字</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';

const slide = (...lines: string[]) => '<p:sld xmlns:a="a" xmlns:p="p">' + lines.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('') + '</p:sld>';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vc-tools-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('vc extract-text', () => {
  test('docx：按段落，转义还原，表格里的字照段落顺序', async () => {
    writeFileSync(join(dir, '方案.docx'), makeZip([{ name: 'word/document.xml', data: DOCX }]));
    const r = await vc(['extract-text', '方案.docx'], dir);
    assert.equal(r.code, 0);
    assert.equal(r.text, '# 方案.docx\n\n门店装修 避坑\n预算 <10 万 & 工期\n表格里的字\n');
    assert.deepEqual(r.json, { files: ['方案.docx'], chars: 39, out: null });
  });

  test('pptx：按页号排序（不是按名字），带备注，备注里的页码占位不要', async () => {
    writeFileSync(
      join(dir, '介绍.pptx'),
      makeZip([
        { name: 'ppt/slides/slide10.xml', data: slide('第十页') },
        { name: 'ppt/slides/slide2.xml', data: slide('第二页标题', '要点'), method: 0 },
        { name: 'ppt/notesSlides/notesSlide2.xml', data: slide('讲的时候强调工期', '2') },
      ]),
    );
    const r = await vc(['extract-text', '介绍.pptx'], dir);
    assert.equal(r.text, '# 介绍.pptx\n\n## 第 2 页\n第二页标题\n要点\n备注：讲的时候强调工期\n\n## 第 10 页\n第十页\n');
  });

  test('旧格式、坏文件：退出码 1，说清楚让客户另存', async () => {
    writeFileSync(join(dir, '旧.doc'), 'x');
    writeFileSync(join(dir, '坏.docx'), 'not a zip');
    let r = await vc(['extract-text', '旧.doc'], dir);
    assert.deepEqual([r.code, r.stdout, r.stderr], [1, '', '旧.doc：只认 .docx 和 .pptx；PDF、图片直接读，.doc、.ppt 请客户另存为新格式\n']);
    r = await vc(['extract-text', '坏.docx'], dir);
    assert.deepEqual([r.code, r.stdout, r.stderr], [1, '', '坏.docx 打不开（File is not a zip file）；可能是旧格式改了扩展名，请客户另存为 docx、pptx 或 PDF\n']);
    r = await vc(['extract-text', '没有.docx'], dir);
    assert.deepEqual([r.code, r.stderr], [1, '找不到文件：没有.docx\n']);
    r = await vc(['extract-text'], dir);
    assert.equal(r.code, 2);
  });

  test('--out 写文件，stdout 只报字数', async () => {
    writeFileSync(join(dir, '方案.docx'), makeZip([{ name: 'word/document.xml', data: DOCX }]));
    const r = await vc(['extract-text', '方案.docx', '--out', '文字.md'], dir);
    assert.equal(r.code, 0);
    assert.equal(r.text, '文字.md：39 字\n');
    assert.ok(readFileSync(join(dir, '文字.md'), 'utf8').startsWith('# 方案.docx\n\n门店装修 避坑'));
    assert.deepEqual(r.json, { files: ['方案.docx'], chars: 39, out: '文字.md' });
  });

  test('html.unescape 的数字引用规则：0、\\r、0x80-0x9F、代理区、非字符', () => {
    assert.equal(htmlUnescape('&#0;&#13;&#128;&#x9F;&#xD800;&#1114112;&#1;&#xFFFE;&#x4E2D;&#65&lt&amp;lt;&ampx;'), '\ufffd\r€Ÿ\ufffd\ufffd中A<&lt;&x;');
    assert.equal(htmlUnescape('& 工期 &工期;'), '& 工期 &工期;');
  });
});

describe('zip', () => {
  test('makeZip 写、ZipReader 读：存储和 deflate、中文名、同名取最后一个、注释', () => {
    const z = new ZipReader(
      makeZip(
        [
          { name: 'a.txt', data: 'A', method: 0 },
          { name: '目录/中文.txt', data: '中文'.repeat(100) },
          { name: 'a.txt', data: 'B' },
        ],
        { comment: '注释' },
      ),
    );
    assert.deepEqual(z.names(), ['a.txt', '目录/中文.txt', 'a.txt']);
    assert.equal(z.read('a.txt').toString(), 'B');
    assert.equal(z.read('目录/中文.txt').toString(), '中文'.repeat(100));
    assert.throws(() => z.read('nope'), (e: Error) => e instanceof ZipMissing && e.message === "There is no item named 'nope' in the archive");
  });

  test('坏包：不是 zip、CRC 不对、本地头不对', () => {
    assert.throws(() => new ZipReader(Buffer.from('short')), ZipError);
    const good = makeZip([{ name: 'x', data: 'BODY', method: 0 }]);
    const crc = Buffer.from(good);
    crc[crc.indexOf('BODY')] = 0x58;
    assert.throws(() => new ZipReader(crc).read('x'), (e: Error) => e instanceof ZipError && e.message === "Bad CRC-32 for file 'x'");
    const header = Buffer.from(good);
    header[0] = 0;
    assert.throws(() => new ZipReader(header).read('x'), /Bad magic number for file header/);
  });
});

describe('vc voiceover', () => {
  test('count：文本、--file 的口播行；compare：一致 0、不一致 1', async () => {
    let r = await vc(['voiceover', 'count', '门店装修[停顿]避坑', 'AI agent 2026'], dir);
    assert.equal(r.text, '17 字（不含方括号占位），约 3.4–3.8 秒\n');
    assert.deepEqual(r.json, { chars: 17, secondsMin: 3.4, secondsMax: 3.8 });
    writeFileSync(join(dir, 'b.md'), '# 分镜\n- 画面：门头\n- 口播：今天说三件事。第一，别乱买！\n  - 口播（开场）：**你好**“朋友”！\n');
    writeFileSync(join(dir, 's.md'), '今天说三件事。\n第一，别乱买！你好朋友！\n');
    r = await vc(['voiceover', 'count', '--file', 'b.md'], dir);
    assert.equal(r.text, '15 字（不含方括号占位），约 3.0–3.3 秒\n', '只数口播行，不数标题和画面');
    r = await vc(['voiceover', 'compare', 's.md', 'b.md'], dir);
    assert.deepEqual([r.code, r.text, r.json], [0, '口播一致\n', { ok: true, mismatches: [] }]);
    writeFileSync(join(dir, 's.md'), '今天说三件事。\n');
    r = await vc(['voiceover', 'compare', 's.md', 'b.md'], dir);
    assert.equal(r.code, 1);
    assert.equal(r.text, '不一致：第一，别乱买！\n不一致：**你好**“朋友”！\n2 处与脚本不一致\n');
    assert.deepEqual(r.json.mismatches, ['第一，别乱买！', '**你好**“朋友”！']);
  });

  test('用法错误退出码 2，缺文件退出码 1', async () => {
    assert.equal((await vc(['voiceover'], dir)).code, 2);
    assert.equal((await vc(['voiceover', 'compare', 's.md'], dir)).code, 2);
    const r = await vc(['voiceover', 'compare', 's.md', 'b.md'], dir);
    assert.deepEqual([r.code, r.stdout, r.stderr], [1, '', '找不到文件：s.md\n']);
  });
});

describe('vc 分派工具类子命令', () => {
  test('HELP 列出全部工具；不需要已有工作区；模块不在时说清楚、退出码 1', async () => {
    for (const cmd of ['workspace init', 'workspace upgrade', 'doctor', 'teardown', 'cut plan|render|captions', 'voiceover count', 'voiceover compare', 'extract-text']) {
      assert.ok(HELP.includes(`vc ${cmd}`), cmd);
    }
    for (const [cmd, rel] of Object.entries(TOOLS)) {
      const file = fileURLToPath(new URL(rel, new URL('../src/vc/main.ts', import.meta.url)));
      if (existsSync(file)) continue;
      const r = await vc([cmd, 'x'], dir);
      assert.deepEqual([r.code, r.stdout, r.stderr], [1, '', `vc ${cmd} 还没装好：缺 ${file}\n`]);
    }
    // 在不是工作区的目录里也能跑（不先找工作区）
    const r = await vc(['voiceover', 'count', '一二三'], dir);
    assert.equal(r.code, 0);
    // 原型上的名字不当命令
    assert.equal((await vc(['constructor'], dir)).code, 2);
    assert.equal((await vc(['toString'], dir)).code, 2);
  });
});
