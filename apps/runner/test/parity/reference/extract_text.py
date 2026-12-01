#!/usr/bin/env python3
"""把客户上传的 Word（.docx）、PPT（.pptx）里的文字抽出来，找主题时读。只用标准库。

  python3 .agents/skills/video-topic/scripts/extract_text.py 文件.docx|文件.pptx [...] [--out 文字.md]

docx 按段落输出；pptx 按页输出（“## 第 N 页”），页里的演讲者备注另起一行“备注：”。表格里的字照段落顺序出。
PDF 和图片直接用读文件的工具看；旧格式 .doc、.ppt 读不了，请客户另存为 docx、pptx 或 PDF。
只抽文字：图片、图表里的字抽不到，要看就让客户截图或转 PDF。
"""
import argparse
import html
import re
import sys
import zipfile
from pathlib import Path

PARAGRAPH = {'docx': ('w:p', 'w:t'), 'pptx': ('a:p', 'a:t')}


def paragraphs(xml, para, text):
    out = []
    for block in re.findall(rf'<{para}[ >].*?</{para}>|<{para}/>', xml, re.S):
        line = ''.join(html.unescape(t) for t in re.findall(rf'<{text}(?: [^>]*)?>(.*?)</{text}>', block, re.S))
        if line.strip():
            out.append(line.strip())
    return out


def docx_text(z):
    return '\n'.join(paragraphs(z.read('word/document.xml').decode('utf-8'), *PARAGRAPH['docx']))


def pptx_text(z):
    def number(name):
        return int(re.search(r'(\d+)\.xml$', name).group(1))
    slides = sorted((n for n in z.namelist() if re.fullmatch(r'ppt/slides/slide\d+\.xml', n)), key=number)
    parts = []
    for name in slides:
        n = number(name)
        parts.append(f'## 第 {n} 页')
        parts += paragraphs(z.read(name).decode('utf-8'), *PARAGRAPH['pptx'])
        notes = f'ppt/notesSlides/notesSlide{n}.xml'
        if notes in z.namelist():
            # 备注页里也有幻灯片编号这类占位文字，只取正文里的
            body = [p for p in paragraphs(z.read(notes).decode('utf-8'), *PARAGRAPH['pptx']) if not p.isdigit()]
            if body:
                parts.append('备注：' + ' '.join(body))
        parts.append('')
    return '\n'.join(parts).strip()


def extract(path):
    path = Path(path)
    kind = path.suffix.lower().lstrip('.')
    if kind not in PARAGRAPH:
        sys.exit(f'{path.name}：只认 .docx 和 .pptx；PDF、图片直接读，.doc、.ppt 请客户另存为新格式')
    try:
        with zipfile.ZipFile(path) as z:
            return docx_text(z) if kind == 'docx' else pptx_text(z)
    except (zipfile.BadZipFile, KeyError) as exc:
        sys.exit(f'{path.name} 打不开（{exc}）；可能是旧格式改了扩展名，请客户另存为 docx、pptx 或 PDF')


def main(argv=None):
    ap = argparse.ArgumentParser(description='抽出 docx、pptx 里的文字')
    ap.add_argument('files', nargs='+')
    ap.add_argument('--out', help='写到文件（默认打印）')
    a = ap.parse_args(argv)
    text = '\n\n'.join(f'# {Path(f).name}\n\n{extract(f)}' for f in a.files) + '\n'
    if a.out:
        Path(a.out).write_text(text, encoding='utf-8')
        print(f'{a.out}：{len(text)} 字')
    else:
        print(text, end='')


if __name__ == '__main__':
    main()
