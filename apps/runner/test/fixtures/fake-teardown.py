#!/usr/bin/env python3
"""测试用的假 teardown.py：记下参数、环境变量和工作目录，按参数写出真 teardown.py 的产物文件名。

控制变量用 VC_FAKE_TEARDOWN_*（runner 给工具的环境变量按白名单拼，VC_* 才带得进来）；直接调用时也认不带 VC_ 的旧名字。
"""
import json
import os
import sys
import time
from pathlib import Path


def env(name, default=None):
    return os.environ.get('VC_' + name, os.environ.get(name, default))


args = sys.argv[1:]
out = Path(args[args.index('--out') + 1])
log = Path(env('FAKE_TEARDOWN_LOG'))
start = time.time()
time.sleep(float(env('FAKE_TEARDOWN_SLEEP', '0.15')))
record = {'argv': args, 'cwd': os.getcwd(), 'model': os.environ.get('TEARDOWN_WHISPER_MODEL'), 'start': start}

if '--transcribe-only' in args and env('FAKE_TEARDOWN_SKIP') == '1':
    record['end'] = time.time()
    with log.open('a') as f:
        f.write(json.dumps(record) + '\n')
    print('未找到 whisper-cli，跳过转写', file=sys.stderr)
    sys.exit(3)

out.mkdir(parents=True, exist_ok=True)
if '--no-transcribe' not in args:
    (out / 'words.json').write_text('[]')
    (out / 'transcript.srt').write_text('1\n00:00:00,000 --> 00:00:01,000\n你好\n')
if '--transcribe-only' not in args:
    (out / 'evidence.md').write_text('# 证据\n')
    note = '无声' if '--no-transcribe' in args else ''
    (out / 'evidence.json').write_text(json.dumps({'transcript_note': note}))
    (out / 'sheets').mkdir(exist_ok=True)
    (out / 'sheets' / 'sheet-01.jpg').write_bytes(b'\xff\xd8\xff')
    (out / 'frames').mkdir(exist_ok=True)
    (out / 'frames' / '0000_0000.00s_cut.jpg').write_bytes(b'\xff\xd8\xff')
record['end'] = time.time()
with log.open('a') as f:
    f.write(json.dumps(record) + '\n')
