#!/usr/bin/env python3
"""开发用：给 vc voiceover、vc extract-text 生成对比测试的金标准（只在改了 Python 版或用例时重跑，结果提交进仓库）。

按路径导入 Python 原版（reference/ 下的 voiceover.py、extract_text.py，原来在工作区模板里），跑模板测试里的用例、手写的边角用例和固定种子的随机用例，
把每个用例的参数、输入文件（base64）、stdout、退出码、sys.exit 的报错和 --out 写出的文件记进 golden/*.json。
Node 测试（test/tools-parity.test.ts）照同样的输入跑 vc 子命令，要求结果一样（Node 版 stdout 末尾多一行 JSON）。

  python3 apps/runner/test/parity/gen_golden_small.py
"""
import base64
import importlib.util
import io
import json
import os
import random
import sys
import tempfile
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
REFERENCE = HERE / 'reference'
SEED = 20261103


def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, REFERENCE / rel)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


voiceover = load('voiceover', 'voiceover.py')
extract_text = load('extract_text', 'extract_text.py')


def run_case(name, fn, argv, files, outputs=()):
    """在临时目录里跑 fn(argv)，记 stdout、退出码、sys.exit 的报错（error）或异常类型（exception）。"""
    with tempfile.TemporaryDirectory() as tmp:
        for rel, data in files.items():
            (Path(tmp) / rel).write_bytes(data)
        old = os.getcwd()
        os.chdir(tmp)
        out, err = io.StringIO(), io.StringIO()
        case = {'name': name, 'argv': argv, 'files': {k: base64.b64encode(v).decode() for k, v in files.items()}}
        try:
            with redirect_stdout(out), redirect_stderr(err):
                try:
                    code = fn(argv)
                    code = 0 if code is None else code
                except SystemExit as exc:
                    if isinstance(exc.code, str):
                        case['error'] = exc.code
                        code = 1
                    else:
                        code = exc.code or 0
                except Exception as exc:  # noqa: BLE001  原版没接住的异常（Python 会打 traceback、退出码 1）
                    case['exception'] = type(exc).__name__
                    code = 1
            case['outputs'] = {rel: (Path(tmp) / rel).read_text(encoding='utf-8') for rel in outputs if (Path(tmp) / rel).is_file()}
        finally:
            os.chdir(old)
        case['stdout'] = out.getvalue()
        case['code'] = code
        return case


# ---------- voiceover ----------

PIECES = ['门店', '装修', '避坑', '预算', '工期', 'AI', 'agent', '豆包', '3', '2026', '10万', '[停顿]', '[按分支：A]', '[画面：门头]',
          '，', '。', '？', '！', '、', ' ', '\u3000', '\t', '\u00a0', '\x1c', '\x85', '\ufeff', '**', '*', '“', '”', '"', '「', '」',
          '——', '按分支', '[', ']', 'x', 'Ü', '😀', 'é', '鿿', '一', '〇', '０', 'Ａ']


def rand_text(rng, n):
    return ''.join(rng.choice(PIECES) for _ in range(n))


SENTENCES = ['今天说三件事。', '第一，别乱买设备！', '你知道为什么吗？', '装修预算要留两成。', '工期一般四十五天。', 'AI 能帮你写方案。',
             '先看合同再付钱。', '这一步最容易被坑！', '记住这三个数字。', '下期讲选址。']


def perturb(rng, s):
    """加空白、加粗、引号（norm 会去掉）或改一个字（会不一致）。"""
    k = rng.random()
    if k < 0.25:
        i = rng.randrange(len(s) + 1)
        return s[:i] + rng.choice([' ', '**', '“', '”', '「', '」', '\u3000', '"']) + s[i:]
    if k < 0.4:
        i = rng.randrange(len(s))
        return s[:i] + '错' + s[i + 1:]
    if k < 0.5:
        return s + rng.choice(['（有介入时：多说一句。）', '（或：换个说法。）', '（如有需要）'])
    if k < 0.6:
        return s.replace('。', '——[按分支：A]', 1) if '。' in s else s
    return s


def board_line(rng, body):
    head = rng.choice(['- 口播：', '- 口播：', '  - 口播（开场）：', '-口播：', '- 口播（A 分支）：', '\t- 口播：', '\u3000- 口播：', '* 口播：', '- 画面：'])
    return head + body


def voiceover_cases(rng):
    run = lambda name, argv, files=None: run_case(name, voiceover.main, argv, files or {})  # noqa: E731
    cases = [
        run('count 多段', ['count', '门店装修[停顿]避坑', 'AI agent 2026']),
        run('count 空', ['count']),
        run('count 只有占位', ['count', '[停顿][画面：门头]']),
        run('count 没收尾的方括号', ['count', '门店[没收尾 装修']),
        run('count --file 有口播行', ['count', '--file', 'board.md'],
            {'board.md': '# 分镜\n- 画面：门头\n- 口播：今天说三件事。\n- 口播（开场）：**你好**“朋友”！\n'.encode()}),
        run('count --file 整份文本', ['count', '--file', 'script.md'], {'script.md': '今天说三件事。\n第一，别乱买！\n'.encode()}),
        run('count --file CRLF 和 BOM', ['count', '--file', 'b.md'], {'b.md': '\ufeff- 口播：一二三\r\n- 口播：四五\r\n'.encode()}),
        run('count --file 不存在', ['count', '--file', 'nope.md']),
        run('count --file= 当正文', ['count', '--file=board.md']),
        run('compare 一致', ['compare', 's.md', 'b.md'],
            {'s.md': '今天说三件事。第一，别乱买！\n'.encode(), 'b.md': '- 口播：今天说三件事。\n- 口播：**第一**，“别乱买”！\n'.encode()}),
        run('compare 不一致', ['compare', 's.md', 'b.md'],
            {'s.md': '今天说三件事。\n'.encode(), 'b.md': '- 口播：今天说四件事。第二句。\n- 口播：[按分支 A] 跳过\n- 口播：先按分支说\n'.encode()}),
        run('compare 分支和替代说法', ['compare', 's.md', 'b.md'],
            {'s.md': '结果是——很快。\n'.encode(), 'b.md': '- 口播：结果是——[按分支：快]很快。（有介入时：慢）\n- 口播：结果是——很快。（或：很慢）\n'.encode()}),
        run('compare 空行跨行匹配', ['compare', 's.md', 'b.md'], {'s.md': '甲。\n'.encode(), 'b.md': '标题\n\n   \n- 口播：甲。\n\n'.encode()}),
        run('compare 缺文件', ['compare', 's.md', 'b.md'], {'s.md': b'x'}),
        run('没有子命令', []),
        run('不认识的子命令', ['nope']),
    ]
    for i in range(40):
        cases.append(run(f'随机 count {i}', ['count', *[rand_text(rng, rng.randrange(0, 12)) for _ in range(rng.randrange(1, 4))]]))
    for i in range(30):
        lines = []
        for _ in range(rng.randrange(0, 8)):
            k = rng.random()
            if k < 0.6:
                lines.append(board_line(rng, rand_text(rng, rng.randrange(1, 10))))
            elif k < 0.8:
                lines.append(rand_text(rng, rng.randrange(0, 6)))
            else:
                lines.append('')
        sep = rng.choice(['\n', '\r\n', '\n\n'])
        text = sep.join(lines) + rng.choice(['', '\n'])
        cases.append(run(f'随机 count --file {i}', ['count', '--file', 'b.md'], {'b.md': text.encode()}))
    for i in range(40):
        picked = rng.sample(SENTENCES, rng.randrange(2, 6))
        script = ''.join(s + rng.choice(['', '\n', ' ', '**']) for s in picked)
        lines = []
        for _ in range(rng.randrange(1, 6)):
            k = rng.random()
            if k < 0.65:
                body = ''.join(perturb(rng, s) for s in rng.sample(picked, rng.randrange(1, min(3, len(picked)) + 1)))
            elif k < 0.75:
                body = rng.choice(['[按分支：A 成功]', '按分支 B 说', '先说：按分支来'])
            else:
                body = rand_text(rng, rng.randrange(1, 8))
            lines.append(board_line(rng, body))
        board = rng.choice(['\n', '\r\n']).join(lines) + '\n'
        cases.append(run(f'随机 compare {i}', ['compare', 's.md', 'b.md'], {'s.md': script.encode(), 'b.md': board.encode()}))
    return cases


# ---------- extract_text ----------

DOCX_TEST = ('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>门店</w:t></w:r><w:r><w:t xml:space="preserve">装修 </w:t></w:r>'
             '<w:r><w:t>避坑</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>预算 &lt;10 万 &amp; 工期</w:t></w:r></w:p>'
             '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格里的字</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')


def slide(*lines):
    return '<p:sld xmlns:a="a" xmlns:p="p">' + ''.join(f'<a:p><a:r><a:t>{t}</a:t></a:r></a:p>' for t in lines) + '</p:sld>'


def make_zip(files, compress=zipfile.ZIP_DEFLATED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=compress) as z:
        for inner, data in files:
            z.writestr(inner, data)
    return buf.getvalue()


ENTITIES = ['&lt;', '&gt;', '&amp;', '&quot;', '&apos;', '&#20013;', '&#x4E2D;', '&#X4e2d;', '&#65;', '&#0;', '&#13;', '&#128;',
            '&#150;', '&#1;', '&#11;', '&#127;', '&#xD800;', '&#1114112;', '&#xFFFE;', '&#x1F600;', '&#64976;', '&amp;lt;', '&#9;',
            '&#10;', '&#32;', '&#12288;', '&#160;', '&#x10FFFF;', '&#0000065;']
TEXTS = ['门店', '装修', ' ', '\u3000', '\u00a0', '\t', '\n', 'AI', 'agent', '①', '²', '3', '😀', '预算', '，', '。', 'x y', '']


def rand_run_text(rng):
    return ''.join(rng.choice(ENTITIES) if rng.random() < 0.25 else rng.choice(TEXTS) for _ in range(rng.randrange(0, 6)))


def rand_docx_paragraph(rng, ns='w'):
    k = rng.random()
    if k < 0.08:
        return f'<{ns}:p/>'
    parts = []
    if rng.random() < 0.3:
        parts.append(f'<{ns}:pPr><{ns}:jc {ns}:val="center"/></{ns}:pPr>')
    for _ in range(rng.randrange(0, 4)):
        t = rand_run_text(rng)
        tag = rng.choice([f'<{ns}:t>', f'<{ns}:t xml:space="preserve">', f'<{ns}:t>'])
        extra = rng.choice(['', f'<{ns}:tab/>', f'<{ns}:br/>', f'<{ns}:rPr><{ns}:b/></{ns}:rPr>'])
        parts.append(f'<{ns}:r>{extra}{tag}{t}</{ns}:t></{ns}:r>')
    attrs = rng.choice(['', ' w14:paraId="1A2B"'])
    return f'<{ns}:p{attrs}>' + ''.join(parts) + f'</{ns}:p>'


def rand_docx(rng):
    body = []
    for _ in range(rng.randrange(0, 8)):
        k = rng.random()
        if k < 0.75:
            body.append(rand_docx_paragraph(rng))
        elif k < 0.9:
            body.append('<w:tbl><w:tr>' + ''.join(f'<w:tc>{rand_docx_paragraph(rng)}</w:tc>' for _ in range(rng.randrange(1, 3))) + '</w:tr></w:tbl>')
        else:
            # 文本框里套段落：正则会在里面那个 </w:p> 处截断，原样保留这个行为
            body.append(f'<w:p><w:r><w:pict><w:txbxContent>{rand_docx_paragraph(rng)}</w:txbxContent></w:pict></w:r>'
                        f'<w:r><w:t>框后</w:t></w:r></w:p>')
    xml = ('\ufeff' if rng.random() < 0.1 else '') + '<?xml version="1.0"?><w:document xmlns:w="w"><w:body>' + ''.join(body) + '</w:body></w:document>'
    files = [('[Content_Types].xml', '<Types/>'), ('word/document.xml', xml), ('word/styles.xml', '<w:styles/>')]
    rng.shuffle(files)
    return make_zip(files, rng.choice([zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED]))


def rand_slide(rng):
    paras = []
    for _ in range(rng.randrange(0, 5)):
        k = rng.random()
        if k < 0.1:
            paras.append('<a:p/>')
        else:
            runs = ''.join(f'<a:r><a:rPr lang="zh-CN"/><a:t>{rand_run_text(rng)}</a:t></a:r>' for _ in range(rng.randrange(0, 3)))
            paras.append(f'<a:p>{runs}</a:p>')
    return '<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree>' + ''.join(paras) + '</p:spTree></p:cSld></p:sld>'


def rand_pptx(rng):
    numbers = rng.sample(range(1, 25), rng.randrange(0, 6))
    files = [('[Content_Types].xml', '<Types/>'), ('ppt/presentation.xml', '<p:presentation/>'),
             ('ppt/slideLayouts/slideLayout1.xml', slide('版式里的字'))]
    for n in numbers:
        name = f'ppt/slides/slide{n:02d}.xml' if rng.random() < 0.15 else f'ppt/slides/slide{n}.xml'
        files.append((name, rand_slide(rng)))
        files.append((f'ppt/slides/_rels/slide{n}.xml.rels', '<Relationships/>'))
        if rng.random() < 0.5:
            notes = [str(n)] if rng.random() < 0.7 else []
            notes += [rng.choice(['讲的时候强调工期', '①', '²', '12', '备注 3', rand_run_text(rng)]) for _ in range(rng.randrange(0, 3))]
            rng.shuffle(notes)
            files.append((f'ppt/notesSlides/notesSlide{n}.xml', slide(*notes)))
    rng.shuffle(files)
    return make_zip(files, rng.choice([zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED]))


def bad_crc(data):
    """存储的成员改一个字节，CRC 对不上。"""
    i = data.index(b'BODY')
    return data[:i] + b'X' + data[i + 1:]


def extract_cases(rng):
    run = lambda name, argv, files=None, outputs=(): run_case(name, extract_text.main, argv, files or {}, outputs)  # noqa: E731
    test_pptx = make_zip([('ppt/slides/slide10.xml', slide('第十页')), ('ppt/slides/slide2.xml', slide('第二页标题', '要点')),
                          ('ppt/notesSlides/notesSlide2.xml', slide('讲的时候强调工期', '2'))])
    docx = make_zip([('word/document.xml', DOCX_TEST)])
    cases = [
        run('docx 段落和转义（模板测试）', ['方案.docx'], {'方案.docx': docx}),
        run('pptx 按页号排序带备注（模板测试）', ['介绍.pptx'], {'介绍.pptx': test_pptx}),
        run('旧格式 .doc（模板测试）', ['旧.doc'], {'旧.doc': b'x'}),
        run('不是 zip（模板测试）', ['坏.docx'], {'坏.docx': b'not a zip'}),
        run('--out 写文件（模板测试）', ['方案.docx', '--out', '文字.md'], {'方案.docx': docx}, outputs=['文字.md']),
        run('多个文件', ['方案.docx', '介绍.pptx'], {'方案.docx': docx, '介绍.pptx': test_pptx}),
        run('扩展名大写', ['方案.DOCX'], {'方案.DOCX': docx}),
        run('docx 缺 document.xml', ['空.docx'], {'空.docx': make_zip([('word/styles.xml', '<x/>')])}),
        run('pptx 没有页', ['空.pptx'], {'空.pptx': make_zip([('ppt/presentation.xml', '<x/>')])}),
        run('空文件', ['零.docx'], {'零.docx': b''}),
        run('截断的 zip', ['半.docx'], {'半.docx': docx[: len(docx) // 2]}),
        run('CRC 不对', ['坏crc.docx'], {'坏crc.docx': bad_crc(make_zip([('word/document.xml', '<w:p><w:t>BODY</w:t></w:p>')], zipfile.ZIP_STORED))}),
        run('文件不存在', ['没有.docx']),
        run('txt 不认', ['a.txt'], {'a.txt': b'x'}),
        run('没有扩展名', ['docx'], {'docx': docx}),
        run('只有点开头的名字', ['.docx'], {'.docx': docx}),
        run('不是 UTF-8', ['gbk.docx'], {'gbk.docx': make_zip([('word/document.xml', '<w:p><w:t>中文</w:t></w:p>'.encode('gbk'))])}),
        run('零填充页号和同号', ['同号.pptx'], {'同号.pptx': make_zip([('ppt/slides/slide02.xml', slide('零二')), ('ppt/slides/slide2.xml', slide('二')),
                                                                       ('ppt/slides/slide1.xml', slide('一')), ('ppt/notesSlides/notesSlide2.xml', slide('备注二', '2'))])}),
    ]
    # 带注释的 zip：EOCD 不在最后 22 字节
    with_comment = io.BytesIO()
    with zipfile.ZipFile(with_comment, 'w') as z:
        z.writestr('word/document.xml', '<w:p><w:r><w:t>带注释</w:t></w:r></w:p>')
        z.comment = '这是注释'.encode()
    cases.append(run('zip 有注释', ['注释.docx'], {'注释.docx': with_comment.getvalue()}))
    for i in range(40):
        cases.append(run(f'随机 docx {i}', [f'r{i}.docx'], {f'r{i}.docx': rand_docx(rng)}))
    for i in range(30):
        cases.append(run(f'随机 pptx {i}', [f'r{i}.pptx'], {f'r{i}.pptx': rand_pptx(rng)}))
    return cases


def write(name, cases):
    data = {'generator': 'apps/runner/test/parity/gen_golden_small.py', 'python': sys.version.split()[0], 'seed': SEED, 'cases': cases}
    path = HERE / 'golden' / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'{path.relative_to(ROOT)}：{len(cases)} 个用例')


def main():
    rng = random.Random(SEED)
    write('voiceover.json', voiceover_cases(rng))
    write('extract_text.json', extract_cases(rng))


if __name__ == '__main__':
    main()
