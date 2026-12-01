#!/usr/bin/env python3
"""口播字数、时长估算与一致性检查（只用标准库）。

用法：
  python3 voiceover.py count "口播文本" ["更多文本" ...]
      统计中文、字母、数字字符数，按每秒 4.5 和 5 字估算朗读秒数。
  python3 voiceover.py count --file 文件
      统计文件里所有“口播：”行（分镜）或整份文本。
  python3 voiceover.py compare 脚本.md 分镜.md
      检查分镜中每条“- 口播：”行是否逐句出现在脚本里（忽略空白、加粗和引号）。
      方括号占位、“按分支”指引行会跳过或按原样比较。不一致时退出码为 1。
"""
import re
import sys
from pathlib import Path

CHAR = re.compile(r'[一-鿿A-Za-z0-9]')
LINE = re.compile(r'^\s*-\s*口播(?:（[^）]*）)?：(.+)$', re.M)


def chars(text):
    text = re.sub(r'\[[^\]]*\]', '', text)  # 占位不计
    return len(CHAR.findall(text))


def norm(text):
    return re.sub(r'[\s*“”"「」]', '', text)


def count(args):
    if args[:1] == ['--file']:
        text = Path(args[1]).read_text(encoding='utf-8')
        lines = LINE.findall(text)
        texts = lines or [text]
    else:
        texts = args
    total = sum(chars(t) for t in texts)
    print(f'{total} 字（不含方括号占位），约 {total/5:.1f}–{total/4.5:.1f} 秒')
    return 0


def compare(script_path, board_path):
    script = norm(Path(script_path).read_text(encoding='utf-8'))
    board = Path(board_path).read_text(encoding='utf-8')
    bad = 0
    for line in LINE.findall(board):
        line = line.strip()
        if line.startswith('[按分支') or '按分支' in line[:8]:
            continue
        first = re.split(r'（有介入时|（或：|（如有', line)[0]
        for piece in re.split(r'(?<=[。？！])', first):
            piece = re.sub(r'——\[按分支[^\]]*\]', '——', piece)
            if piece.strip() and norm(piece) not in script:
                bad += 1
                print(f'不一致：{piece.strip()}')
    print('口播一致' if not bad else f'{bad} 处与脚本不一致')
    return 1 if bad else 0


def main(argv):
    if not argv or argv[0] not in ('count', 'compare'):
        print(__doc__)
        return 2
    if argv[0] == 'count':
        return count(argv[1:])
    return compare(argv[1], argv[2])


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
