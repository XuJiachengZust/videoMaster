#!/usr/bin/env python3
"""生成 vc teardown（apps/runner/src/tools/teardown/）对比测试用的 golden。

拿 Python 原版 teardown.py（apps/runner/test/parity/reference/，原来在工作区模板里）跑纯函数：words、clauses、stats、sample_times、dtw_preset、fmt、text_at、
切镜和静音输出解析（detect_changes、detect_silence、probe 用假的 run）、外部命令的参数（grab、make_sheet、
detect_changes、detect_silence 记下传给 run 的命令）、write_markdown 和 evidence.json 的写法；外加这些函数依赖的
Python 语义：round、float 的 repr 和格式化、str.isspace、splitlines、utf-8 的 strict／replace／surrogateescape 解码、
float()／int() 解析、pathlib 的路径规范化。输入用固定种子随机生成，结果写进
apps/runner/test/parity/golden/teardown-*.json；Node 测试（test/tools-teardown-golden.test.ts）只读 golden，不需要 Python。

只在开发时跑（系统 python3 即可，现在的 golden 用 Python 3.9 生成）：
  python3 apps/runner/test/parity/teardown/gen_golden.py
改了 teardown.py 或本脚本后重跑，再跑 cd apps/runner && node --test test/tools-teardown-golden.test.ts。
"""
import hashlib
import importlib.util
import json
import math
import os
import random
import re
import struct
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath

SCRIPT = Path(__file__).resolve().parents[1] / 'reference/teardown.py'
OUT = Path(__file__).resolve().parents[1] / 'golden'
SEED = 20261103

spec = importlib.util.spec_from_file_location('teardown', SCRIPT)
td = importlib.util.module_from_spec(spec)
spec.loader.exec_module(td)


def dumps(v, indent):
    return json.dumps(v, ensure_ascii=False, indent=indent)


def packed(v, indent, full=True):
    """按 indent 写成文件时那串字节的 sha256；full 时另带紧凑 JSON（Python 默认分隔符），对不上时好看差异。"""
    out = {'sha256': hashlib.sha256(dumps(v, indent).encode('utf-8')).hexdigest()}
    if full:
        out['json'] = dumps(v, None)
    return out


def attempt(fn):
    """调用 fn，返回 (结果, None) 或 (None, 异常类名)。"""
    try:
        return fn(), None
    except Exception as e:  # noqa: BLE001 对比的就是会抛什么
        return None, type(e).__name__


def capture(fn, result=(0, '', '')):
    """把 teardown.run 换成假的：记下命令，返回给定的 (returncode, stdout, stderr)。"""
    calls = []

    def fake(cmd):
        calls.append([str(c) for c in cmd])
        return subprocess.CompletedProcess(cmd, result[0], result[1], result[2])

    old = td.run
    td.run = fake
    try:
        value, error = attempt(fn)
    finally:
        td.run = old
    return calls, value, error


def write(name, data):
    OUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n'
    # 孤立代理项（surrogateescape 解出来的半个字）写成 \\udcxx 转义，文件本身是合法 UTF-8
    text = re.sub('[\ud800-\udfff]', lambda m: '\\u%04x' % ord(m.group()), text)
    (OUT / name).write_text(text, encoding='utf-8')
    print(f'{name}: {len(text.encode()) // 1024} KB')


# ---------------------------------------------------------------- whisper 输出

def raw(b):
    return b.decode('utf-8', 'surrogateescape')


def tok(text, start, end, p=0.9, dtw=-1):
    return {'text': text, 'offsets': {'from': start, 'to': end}, 'p': p, 't_dtw': dtw}


# test_teardown.py 里的几组
WHISPER = {'transcription': [
    {'tokens': [tok('[_BEG_]', 0, 0), tok('有', 0, 200), tok('技', 200, 400, dtw=30),
                tok(raw('术'.encode()[:2]), 400, 500, p=0.5), tok(raw('术'.encode()[2:]), 500, 600, p=0.8),
                tok(',', 600, 900), tok(' Chat', 900, 1000), tok('GPT', 1000, 1200), tok('3', 1200, 1300),
                tok('.', 1300, 1350), tok('5', 1350, 1500), tok('[_TT_75]', 1500, 1500)]},
    {'tokens': [tok('[_BEG_]', 1500, 1500), tok('你是', 1500, 1800), tok('吗?', 1800, 2000), tok('。', 2000, 2100),
                tok(' ', 2100, 2100), tok('AI', 2100, 2300), tok('.', 2300, 2400)]},
]}
DTW_DATA = {'transcription': [{'tokens': [
    tok('[_BEG_]', 0, 0), tok('AI', 120, 300, dtw=72), tok('时', 450, 450, dtw=96), tok('代', 510, 600, dtw=110),
    tok(',', 600, 800, dtw=130), tok('最', 900, 1050, dtw=164), tok('该', 1050, 1150, dtw=184),
    tok('。', 1150, 1300, dtw=200), tok('好', 2600, 2800, dtw=300)]}]}
DTW_SILENCE = [(0.0, 0.5), (1.32, 1.487), (2.0, 2.6), (4.0, 6.5)]
NAMED = [
    ('test:merge', WHISPER, 10.0, None, None),
    ('test:dtw', DTW_DATA, 0.0, 6.5, DTW_SILENCE),
    ('test:anchor-in-silence', {'transcription': [{'tokens': [tok('甲', 0, 100, dtw=20), tok('乙', 100, 200, dtw=150),
                                                              tok('丙', 200, 300, dtw=140)]}]}, 0.0, 3.0, [(1.0, 2.0)]),
    ('test:uncovered', {'transcription': [{'tokens': [tok('甲', 0, 0, dtw=120), tok('乙', 0, 0, dtw=150)]}]},
     0.0, 3.0, [(0.5, 1.0), (2.0, 2.5)]),
    ('test:short-region', {'transcription': [{'tokens': [tok(c, 0, 0, dtw=100) for c in '一二三四五']}]},
     0.0, 3.0, [(0.0, 1.0), (1.1, 3.0)]),
    ('test:all-silence', {'transcription': [{'tokens': [tok('好', 2500, 2700), tok('的', 2700, 2800)]}]}, 0.0, 4.0, [(0.0, 4.0)]),
    ('test:no-dtw', {'transcription': [{'tokens': [tok('好', 2500, 2700), tok('的', 2700, 2800)]}]}, 0.0, 4.0, [(0.0, 2.4)]),
    ('test:empty', {'transcription': []}, 0.0, 5.0, [(0.0, 5.0)]),
    ('test:unfinished', {'transcription': [{'tokens': [tok('好', 0, 100), tok(raw('术'.encode()[:2]), 100, 200)]}]}, 0.0, None, None),
    ('test:clauses', WHISPER, 0.0, None, None),
]

CJK = '我们今天来聊一下人工智能技术的发展你是吗好的时代最该说话视频剪辑抖音账号老板个人品牌流量变现这个就是一二三四五'
RARE = ['𠀀', '😀', '👍🏻', 'é', 'ñ', 'ß', '€', '𝟘']
LATIN = ['Chat', 'GPT', 'AI', 'iPhone', 'OK', 'C++', 'C#', 'node.js', 'v2', 'x_y', 'a-b', 'iOS', 'Agent']
DIGITS = ['3', '.', '5', '2024', '1', '0', '%', '10', '.5', '-']
PUNCT = list('，,。？?！!；;：:…、."\'“”‘’《》「」『』（）()—') + ['——', '...', '?!', '。。', '-', '*', '[', ']']
SPACES = [' ', '　', '\xa0', '\t', '\u0085', '\x1c', '﻿', '​', '\n']
SPECIAL = ['[_BEG_]', '[_TT_75]', '[_TT_1500]', '[_SOT_]', '[_EOT_]']
BAD = [b'\x80', b'\xff', b'\xe6\x9c', b'\xed\xa0\x80', b'\xc0\xaf', b'\xf4\x90\x80\x80']


def units(rng):
    """一段“话”切成的单位：每项是 bytes（一个 token 的原始字节）或 ('special', 文本)。"""
    out = []
    for _ in range(rng.randint(0, 28)):
        r = rng.random()
        if r < 0.40:
            unit = ''.join(rng.choice(CJK) for _ in range(rng.choice([1, 1, 1, 2, 3])))
        elif r < 0.50:
            unit = rng.choice(['', '', ' ']) + rng.choice(LATIN)
        elif r < 0.58:
            unit = rng.choice(['', '', ' ']) + rng.choice(DIGITS)
        elif r < 0.72:
            unit = rng.choice(PUNCT)
            if rng.random() < 0.2:
                unit = rng.choice(CJK) + unit
        elif r < 0.78:
            unit = rng.choice(SPACES)
            if rng.random() < 0.5:
                unit += rng.choice(CJK + 'AB')
        elif r < 0.84:
            unit = rng.choice(RARE)
        elif r < 0.90:
            out.append(('special', rng.choice(SPECIAL)))
            continue
        else:
            unit = rng.choice(['[x]', '[', '_', ' [_', '#1', '+', '.NET', '5G', '4.0'])
        b = unit.encode('utf-8')
        if len(b) > 1 and rng.random() < 0.35:
            # whisper 按字节切 token：一个字可能落在两三个 token 里，中间偶尔夹一个特殊 token
            cuts = sorted(rng.sample(range(1, len(b)), rng.randint(1, min(3, len(b) - 1))))
            parts = [b[i:j] for i, j in zip([0] + cuts, cuts + [len(b)])]
            for k, part in enumerate(parts):
                out.append(part)
                if k < len(parts) - 1 and rng.random() < 0.08:
                    out.append(('special', rng.choice(SPECIAL)))
        else:
            out.append(b)
    if out and rng.random() < 0.05:
        out.insert(rng.randrange(len(out) + 1), rng.choice(BAD))
    return out


def gen_whisper(rng):
    verbose = rng.random() < 0.1  # 少数几份带上真实输出里的 timestamps、id 等无关字段
    toks = []
    cursor = rng.choice([0, 0, rng.randint(0, 3000)])
    for u in units(rng):
        text = u[1] if isinstance(u, tuple) else raw(u)
        dur = rng.choice([0, rng.randint(20, 400), rng.randint(20, 400)])
        start = cursor
        if isinstance(u, tuple):
            dur = 0
        t = {'text': text, 'offsets': {'from': start, 'to': start + dur}}
        if verbose:
            t = {'text': text, 'timestamps': {'from': '00:00:00,000', 'to': '00:00:00,000'},
                 'offsets': {'from': start, 'to': start + dur}, 'id': rng.randint(0, 51000)}
        if rng.random() < 0.03:
            t['offsets'] = {'from': float(start), 'to': float(start + dur)}
        pk = rng.choices(['float', 'missing', 'int', 'null', 'str', 'bool', 'nan'], [80, 5, 5, 3, 3, 2, 2])[0]
        if pk == 'float':
            t['p'] = round(rng.random(), rng.choice([2, 5, 6]))
        elif pk == 'int':
            t['p'] = rng.choice([0, 1])
        elif pk == 'null':
            t['p'] = None
        elif pk == 'str':
            t['p'] = '0.5'
        elif pk == 'bool':
            t['p'] = rng.choice([True, False])
        elif pk == 'nan':
            t['p'] = float('nan')
        dk = rng.choices(['int', 'neg', 'missing', 'float', 'null', 'bool'], [75, 10, 5, 5, 3, 2])[0]
        if dk == 'int':
            t['t_dtw'] = start // 10 + rng.randint(0, 30)
        elif dk == 'neg':
            t['t_dtw'] = -1
        elif dk == 'float':
            t['t_dtw'] = start / 10 + rng.random() * 20
        elif dk == 'null':
            t['t_dtw'] = None
        elif dk == 'bool':
            t['t_dtw'] = rng.choice([True, False])
        toks.append(t)
        r = rng.random()
        cursor = start + dur + (rng.randint(601, 2500) if r < 0.12 else rng.randint(-300, -1) if r < 0.15 else rng.choice([0, 0, rng.randint(1, 300)]))
        cursor = max(cursor, 0)
    # 分到几段里（切点可能落在半个字中间）
    segs, rest = [], toks
    while rest:
        n = rng.randint(1, max(1, len(rest)))
        segs.append({'timestamps': {'from': '', 'to': ''}, 'offsets': {'from': 0, 'to': 0}, 'text': '', 'tokens': rest[:n]} if verbose
                    else {'tokens': rest[:n]})
        rest = rest[n:]
    if rng.random() < 0.05:
        segs.append({'text': 'no tokens'})
    data = {'systeminfo': 'x', 'model': {'type': 'large'}, 'params': {'language': 'zh'}, 'result': {'language': 'zh'},
            'transcription': segs} if verbose else {'transcription': segs}
    ascii_ = rng.random() < 0.05
    indent = None if rng.random() < 0.9 else rng.choice([1, '\t'])
    return json.dumps(data, ensure_ascii=ascii_, indent=indent).encode('utf-8', 'surrogateescape')


def gen_silences(rng, start, end):
    k = rng.choices(['none', 'empty', 'list'], [15, 5, 80])[0]
    if k == 'none':
        return None
    if k == 'empty':
        return []
    span = (end if end is not None else start + 10) - start
    out = []
    for _ in range(rng.randint(1, 6)):
        a = start + rng.random() * span * rng.choice([1.0, 1.1])
        b = a + rng.choice([rng.random() * 0.2, rng.random() * 1.5, rng.random() * 4])
        if rng.random() < 0.15:
            a = start + rng.random() * 0.06
        if rng.random() < 0.15:
            b = start + span - rng.random() * 0.06
        if rng.random() < 0.1:
            a, b = round(a, 2), round(a, 2) + 0.1
        out.append((float(a), float(b)))
    if rng.random() < 0.05:
        out.append((start, start + span))
    return out


def gen_words(rng):
    cases = []
    malformed = [
        ('bad:not-dict', b'[]'),
        ('bad:seg-not-dict', b'{"transcription": [[1]]}'),
        ('bad:text-null', b'{"transcription": [{"tokens": [{"text": null, "offsets": {"from": 0, "to": 1}}]}]}'),
        ('bad:no-offsets', '{"transcription": [{"tokens": [{"text": "好", "p": 0.5}]}]}'.encode()),
        ('bad:no-text', '{"transcription": [{"tokens": [{"offsets": {"from": 0, "to": 100}, "t_dtw": 5}, {"text": "好", "offsets": {"from": 100, "to": 200}}]}]}'.encode()),
        ('bad:offset-str', '{"transcription": [{"tokens": [{"text": "好", "offsets": {"from": "0", "to": 100}}, {"text": "的", "offsets": {"from": 100, "to": 200}}]}]}'.encode()),
        ('bad:control-char', '{"transcription": [{"tokens": [{"text": "好\n", "offsets": {"from": 0, "to": 100}}]}]}'.encode()),
        ('bad:extra-data', b'{"transcription": []} x'),
        ('bad:bom', b'\xef\xbb\xbf{"transcription": []}'),
        ('ok:escapes', b'{"transcription": [{"tokens": [{"text": "\\u6280\\udce6\\udc9c", "offsets": {"from": 0, "to": 100}}, {"text": "\\udcaf\\ud83d\\ude00\\/", "offsets": {"from": 100, "to": 300}, "t_dtw": 12, "p": 1e-3}]}]}'),
        ('ok:numbers', b'{"transcription": [{"tokens": [{"text": "a", "offsets": {"from": -0, "to": 1E2}, "t_dtw": 1.5e1, "p": 1}, {"text": "b", "offsets": {"from": 100, "to": 250}, "t_dtw": 30, "p": -0.0}]}]}'),
    ]
    for name, data, start, end, sil in NAMED:
        blob = json.dumps(data, ensure_ascii=False).encode('utf-8', 'surrogateescape')
        cases.append((name, blob, start, end, sil))
    for name, blob in malformed:
        cases.append((name, blob, 0.0, None if 'escapes' in name else 5.0, [(1.0, 1.5)]))
    for i in range(300):
        blob = gen_whisper(rng)
        start = float(rng.choice([0.0, round(rng.random() * 30, 3), rng.random() * 100]))
        end = None if rng.random() < 0.2 else float(start + rng.choice([rng.random() * 12, rng.random() * 3, 5.0]))
        cases.append((f'random-{i:03d}', blob, start, end, gen_silences(rng, start, end)))

    out = []
    for name, blob, start, end, sil in cases:
        data, load_err = attempt(lambda: json.loads(blob.decode('utf-8', 'surrogateescape')))
        # whisper 输出按 surrogateescape 存成字符串（半个字的字节是孤立代理项），Node 侧用 seEncode 还原成字节
        full = not name.startswith('random-') or int(name[7:]) < 40
        case = {'name': name, 'whisper': blob.decode('utf-8', 'surrogateescape'), 'start': start, 'end': end,
                'silences': None if sil is None else [list(s) for s in sil]}
        if load_err:
            case['load'] = load_err
        else:
            w, err = attempt(lambda: td.words(data, start, end, sil))
            case['words'] = {'error': err} if err else packed(w, 1, full)
            segs, err = attempt(lambda: td.clauses(data, start))
            case['clauses'] = {'error': err} if err else packed(segs, 2, full)
            if not err:
                cuts = sorted((round(start + rng.random() * 8, 3), round(rng.random(), 3)) for _ in range(rng.randint(0, 4)))
                stop = end if end is not None else start + 8.5
                case['stats'] = {'cuts': cuts, 'end': stop, 'result': packed(td.stats(start, stop, cuts, segs), 2, full)}
        out.append(case)
    return out


# ---------------------------------------------------------------- Python 语义

def gen_floats(rng):
    xs = [0.0, -0.0, 0.5, 1.5, 2.5, -2.5, 0.125, 0.375, 2.675, 1.005, 0.05, 0.15, 0.25, 0.35, 0.45, 59.95, 59.96, 59.94,
          119.95, 3599.95, 1e-5, 1e-4, 9.999e-5, 1e15, 1e16, 1.5e16, 123456789012345678.0, 5e-324, 1.7976931348623157e308,
          0.1 + 0.2, 1 / 3, 2 / 3, 0.0005, 0.0015, 0.0025, 1.0005, 2.0005, 0.4999999999999999, 4.35, 4.345, 1e22, 1e21,
          float('inf'), float('-inf'), float('nan')]
    for _ in range(400):
        xs.append(rng.random() * rng.choice([1, 10, 100, 1000, 7200]))
    for _ in range(300):
        # 落在 .5／.05／.005 附近（按十进制看是“正好一半”，二进制里多半不是）
        k = rng.randint(0, 100000)
        xs.append(k / rng.choice([2, 20, 200, 2000, 8, 16, 1024]) * rng.choice([1, -1]))
    for _ in range(200):
        xs.append(rng.randint(0, 200000) / 1000 + rng.choice([0.0005, -0.0005, 0.00049999, 0.0]))
    for _ in range(150):
        (v,) = struct.unpack('<d', struct.pack('<Q', rng.getrandbits(64)))
        if math.isfinite(v) and abs(v) < 1e40:
            xs.append(v)
    for _ in range(100):
        xs.append(-rng.random() * 100)

    def one(x):
        item = {'x': x, 'repr': repr(x)}
        for nd in (1, 2, 3):
            item[f'r{nd}'] = round(x, nd)
        r0, err = attempt(lambda: round(x))
        item['r0'] = {'error': err} if err else r0
        item['f1'] = f'{x:.1f}'
        item['f2'] = f'{x:.2f}'
        item['f3'] = f'{x:.3f}'
        item['f072'] = f'{x:07.2f}'
        item['f041'] = f'{x:04.1f}'
        if math.isfinite(x):
            item['fmt'] = td.fmt(x)
            item['divmod'] = list(divmod(x, 60))
        return item

    return [one(x) for x in xs]


def gen_bytes(rng):
    pool = [b'a', b'Z', b' ', b'\n', b'\x00', b'\x7f', b'\x80', b'\xbf', b'\xc0', b'\xc1', b'\xc2', b'\xdf', b'\xe0', b'\xe6',
            b'\xed', b'\xef', b'\xf0', b'\xf4', b'\xf5', b'\xff', b'\x9c', b'\xa0', b'\x8f', b'\x90',
            '术'.encode(), '😀'.encode(), 'é'.encode(), '﻿'.encode(), '퟿'.encode(), ''.encode()]
    out = []
    for i in range(400):
        b = b''.join(rng.choice(pool) for _ in range(rng.randint(0, 6)))
        if rng.random() < 0.3:
            b = b[:rng.randint(0, len(b))]
        if i < 60:
            b = bytes(rng.randint(0x80, 0xff) for _ in range(rng.randint(1, 5)))
        try:
            strict = b.decode('utf-8')
        except UnicodeDecodeError:
            strict = None
        out.append({'hex': b.hex(), 'strict': strict, 'replace': b.decode('utf-8', 'replace'),
                    'escape': b.decode('utf-8', 'surrogateescape')})
    return out


def gen_parse_strings():
    floats = ['1', '1.5', ' 2 ', '1_0', '1__0', '_1', '1_', '1_.5', '1._5', '1e_5', '.5', '5.', '+.5e-3', 'iNF', '-nan',
              'infinity', '-Infinity', '0x10', '', ' ', '1 2', '1e5_0', '١٢.5', '　1　', '\x0b1 ', '\x1c1', '1\x85',
              '\x7f1', '1e', '1e+', '-0', '-0.0', '00012', '1.2.3', '.', '-', '+', 'e5', '٣', '1e400', '-1e400',
              '4.9e-324', '2.5e-324', '0.1', '１２', 'nan(1)', 'inf ', ' -.5 ']
    ints = ['+5', '010', '0_0', '+_1', '1_0', ' -3 ', '٣٣', '1.5', '', '0x1', '12a', '-0', ' 7\t', '１２', '99999999999999999999']

    def f(s):
        v, err = attempt(lambda: float(s))
        return {'s': s, 'error': err} if err else {'s': s, 'repr': repr(v)}

    def i(s):
        v, err = attempt(lambda: int(s))
        return {'s': s, 'error': err} if err else {'s': s, 'value': str(v)}

    reprs = ['abc', "it's", 'a"b', 'a\'b"c', '\x01\t\n\r\\', '中文', '　x', '\x7f\x80', '😀']
    return {'float': [f(s) for s in floats], 'int': [i(s) for s in ints], 'repr': [{'s': s, 'repr': repr(s)} for s in reprs]}


def gen_strings(rng):
    pieces = ['a', ' ', '　', '\xa0', '\x1c', '\x85', '﻿', '​', '\t', '\n', '。', '，', '!', '"', '好', '—', '😀']
    out = []
    for _ in range(200):
        s = ''.join(rng.choice(pieces) for _ in range(rng.randint(0, 6)))
        out.append({'s': s, 'strip': s.strip(), 'rstrip_punct': s.rstrip(''.join(td.WORD_PUNCT)),
                    'strip_clause': s.strip(''.join(td.CLAUSE_PUNCT) + ' '), 'lines': (s + '\r\n x\r y').splitlines()})
    return out


def gen_paths():
    os.environ['HOME'] = '/home/u'
    ps = ['', '.', './', 'a', 'a/', 'a//b', './a/./b/', '../a', 'a/../b', '/', '//', '///', '//a', '///a/b', '/a/b/',
          '~', '~/', '~/a', '~//a/./b', 'a/~', '/~', '~/../x', 'x.bin', 'ggml-large-v3-turbo-q5_0.bin', '/m/GGML-Small.BIN']
    out = []
    for p in ps:
        path = PurePosixPath(p)
        out.append({'p': p, 'str': str(path), 'name': path.name, 'expanduser': str(Path(p).expanduser())})
    return out


# ---------------------------------------------------------------- 纯函数

def gen_sample_times(rng):
    out = []
    for _ in range(200):
        start = float(rng.choice([0.0, round(rng.random() * 20, 3)]))
        end = float(start + rng.choice([rng.random() * 10, rng.random() * 120, 0.03, 1.0]))
        interval = float(rng.choice([1.0, 2.0, 0.25, 0.5, round(rng.random() * 3 + 0.05, 2), 0.1]))
        cuts = sorted((round(start + rng.random() * (end - start + 0.2), 3), round(rng.random(), 3))
                      for _ in range(rng.randint(0, 6)))
        if rng.random() < 0.1 and cuts:
            cuts.append(cuts[-1])
        fps = rng.choice([None, 0.0, 25.0, 29.97, 30.0, 59.94, 24.0, 1.0, round(rng.random() * 60, 3)])
        out.append({'start': start, 'end': end, 'interval': interval, 'cuts': cuts, 'fps': fps,
                    'result': td.sample_times(start, end, interval, cuts, fps)})
    return out


def gen_stats(rng):
    out = []
    for _ in range(150):
        start = float(rng.choice([0.0, round(rng.random() * 10, 3)]))
        end = float(start + rng.choice([rng.random() * 60, 5.0, 0.5]))
        cuts = sorted((round(start + rng.random() * (end - start) * 1.1, 3), round(rng.random(), 3)) for _ in range(rng.randint(0, 8)))
        if rng.random() < 0.1:
            cuts.append((start, 0.5))
        segs = None
        if rng.random() < 0.7:
            segs = []
            t = start
            for _ in range(rng.randint(0, 6)):
                a = round(t + rng.random(), 2)
                b = round(a + rng.random() * 3, 2)
                segs.append({'from': a, 'to': b, 'text': ''.join(rng.choice(CJK + 'AB c1。，😀|') for _ in range(rng.randint(0, 12)))})
                t = b
        out.append({'start': start, 'end': end, 'cuts': cuts, 'segs': segs, 'result': dumps(td.stats(start, end, cuts, segs), 2),
                    'text_at': [[x, td.text_at(segs, x)] for x in (start, start + 1.0, start + 2.5, end)]})
    return out


def gen_scene(rng):
    out = []
    for n in range(120):
        lines = ['Input #0, mov,mp4,m4a,3gp,3g2,mj2, from \'x.mp4\':', '  Duration: 00:00:10.00, start: 0.000000']
        t = 0.0
        for _ in range(rng.randint(0, 30)):
            t += rng.random() * 2
            pts = repr(round(t, rng.choice([3, 6]))) if rng.random() < 0.9 else str(int(t))
            score = rng.choice([round(rng.random(), 6), round(rng.random() * 0.3, 6), 0.5, 0.123456, 0.08])
            if rng.random() < 0.05:
                lines.append(f'[Parsed_metadata_2 @ 0x6000] lavfi.scene_score={score}')  # 前面没有 pts_time
            lines.append(f'[Parsed_metadata_2 @ 0x6000] frame:{n}    pts:{int(t * 12800)}  pts_time:{pts}')
            if rng.random() < 0.95:
                lines.append(f'[Parsed_metadata_2 @ 0x6000] lavfi.scene_score={score}')
            if rng.random() < 0.1:
                lines.append('frame=  250 fps=0.0 q=-0.0 size=N/A time=00:00:10.00 bitrate=N/A speed= 300x')
        sep = rng.choice(['\n', '\r\n', '\r'])
        stderr = sep.join(lines) + sep
        threshold = rng.choice([0.3, 0.05, 0.08, 0.5, 0.1, round(rng.random(), 2)])
        start = rng.choice([0.0, round(rng.random() * 5, 3)])
        end = start + rng.choice([5.0, 30.0, rng.random() * 20])
        calls, value, err = capture(lambda: td.detect_changes('/v/视频.mp4', threshold, start, end), (0, '', stderr))
        out.append({'stderr': stderr, 'threshold': threshold, 'start': start, 'end': end, 'cmd': calls[0],
                    'cuts': value[0], 'weak': value[1]})
    return out


def gen_silence(rng):
    out = []
    for _ in range(120):
        lines = ['[silencedetect @ 0x6000] noise header']
        t = rng.choice([0.0, -0.00133])
        for _ in range(rng.randint(0, 8)):
            if rng.random() < 0.9:
                lines.append(f'[silencedetect @ 0x6000] silence_start: {round(t, rng.choice([5, 6])) if t else "-0.00133"}')
            t += rng.random() * 1.5
            if rng.random() < 0.85:
                lines.append(f'[silencedetect @ 0x6000] silence_end: {round(t, 6)} | silence_duration: 0.5')
            t += rng.random() * 2
        stderr = rng.choice(['\n', '\r\n']).join(lines)
        span = float(rng.choice([t * 0.8, t + 1, 3.0, 10.0]))
        db = rng.choice([-35, -30.0, -40.5])
        code = 0 if rng.random() < 0.95 else 1
        calls, value, err = capture(lambda: td.detect_silence('/w/audio-16k.wav', span, db, td.SILENCE_MIN), (code, '', stderr))
        out.append({'stderr': stderr, 'span': span, 'db': db, 'code': code, 'cmd': calls[0], 'result': value, 'error': err})
    return out


def gen_probe(rng):
    out = []
    rates = ['25/1', '30000/1001', '0/0', '24000/1001', '1/0', '', '30', '60/2', '0/1', '2997/100', 'abc/1']
    for _ in range(80):
        streams = []
        for _ in range(rng.randint(0, 3)):
            kind = rng.choice(['video', 'audio', 'audio', 'data', None])
            s = {}
            if kind:
                s['codec_type'] = kind
            if kind == 'video':
                if rng.random() < 0.9:
                    s['width'] = rng.choice([1080, 1920, 320, 0])
                    s['height'] = rng.choice([1920, 1080, 180, 0])
                if rng.random() < 0.9:
                    s['avg_frame_rate'] = rng.choice(rates)
            streams.append(s)
        fmt_ = {'duration': rng.choice(['12.345000', '6.000000', 'N/A', '0.040000', '1e2'])} if rng.random() < 0.95 else {}
        stdout = json.dumps({'programs': [], 'streams': streams, 'format': fmt_}, indent=4)
        calls, value, err = capture(lambda: td.probe('/v/a.mp4'), (0, stdout, ''))
        out.append({'stdout': stdout, 'cmd': calls[0], 'meta': None if err else dumps(value, 2), 'error': err})
    return out


def gen_commands(rng):
    grabs = []
    for _ in range(60):
        t = rng.choice([0.0, round(rng.random() * 100, 3), rng.random() * 50, 0.0005, 2.0005])
        width = rng.choice([270, 384, 160, 1])
        cut = rng.random() < 0.4
        calls, _, _ = capture(lambda: td.grab('/v/视频.mp4', t, Path('/o/frames/x.jpg'), width, cut))
        # main() 里内联的文件名格式，照抄
        i = rng.randint(1, 12000)
        name = f"{i:04d}_{t:07.2f}s{'_cut' if cut else ''}.jpg"
        grabs.append({'t': t, 'width': width, 'cut': cut, 'cmd': calls[0], 'i': i, 'name': name})
    sheets = []
    for _ in range(40):
        n = rng.randint(2, 13)
        cols = rng.choice([1, 2, 3, 4, 5, -2])
        cw, ch = rng.choice([270, 384, 160]), rng.choice([480, 216, 90])
        paths = [Path(f'/o/frames/{k:04d}.jpg') for k in range(n)]
        calls, _, _ = capture(lambda: td.make_sheet(paths, Path('/o/sheets/sheet-01.jpg'), cols, cw, ch))
        sheets.append({'n': n, 'cols': cols, 'cw': cw, 'ch': ch, 'cmd': calls[0]})
    spans = []
    for _ in range(80):
        span = rng.choice([90.0, 90.0000001, 300.0, 300.1, rng.random() * 2000, 151.0, 225.0, 375.0, 0.5])
        # main() 里内联的默认采样间隔，照抄
        interval = (1.0 if span <= 90 else 2.0 if span <= 300 else round(span / 150, 1))
        spans.append({'span': span, 'interval': interval})
    return {'grab': grabs, 'sheet': sheets, 'interval': spans}


def gen_markdown(rng):
    out = []
    for n in range(30):
        portrait = rng.random() < 0.6
        start = float(rng.choice([0.0, round(rng.random() * 10, 3)]))
        end = float(start + rng.choice([rng.random() * 60, 6.0, 95.5]))
        meta = {'duration': float(end + rng.choice([0.0, 3.333])), 'width': rng.choice([1080, 1920, None]),
                'height': rng.choice([1920, 1080, None]), 'fps': rng.choice([25.0, 29.97, None, 0.0]), 'has_video': True,
                'has_audio': rng.random() < 0.8}
        cols = rng.choice([4, 3, 2, 5]) if portrait else rng.choice([3, 4, 1])
        cuts = sorted((round(start + rng.random() * (end - start), 3), round(0.3 + rng.random() * 0.7, 3)) for _ in range(rng.randint(0, 5)))
        weak = sorted((round(start + rng.random() * (end - start), 3), round(0.08 + rng.random() * 0.2, 3)) for _ in range(rng.randint(0, 12)))[:10]
        times = td.sample_times(start, end, float(rng.choice([1.0, 2.0, 0.5])), cuts, meta['fps'])
        frames = [{'time': t, 'cut': c, 'file': f"frames/{i:04d}_{t:07.2f}s{'_cut' if c else ''}.jpg"} for i, (t, c) in enumerate(times, 1)]
        per = cols * rng.choice([3, 4, 2])
        sheets = [{'file': f'sheets/sheet-{k:02d}.jpg', 'frames': frames[i:i + per]} for k, i in enumerate(range(0, len(frames), per), 1)]
        segs = None
        if rng.random() < 0.75:
            segs, t = [], start
            for _ in range(rng.randint(0, 8)):
                a = round(t + rng.random() * 2, 2)
                b = round(a + rng.random() * 4, 2)
                segs.append({'from': a, 'to': b, 'text': ''.join(rng.choice(CJK + 'AB c1。，|') for _ in range(rng.randint(1, 16)))})
                t = b
        note = rng.choice(['按参数跳过', '无音轨', '未找到 whisper-cli，跳过转写', 'whisper-cli，模型 ggml-x.bin，语言 zh，按标点和停顿分句；未人工校对'])
        info = {
            'source': rng.choice(['/Users/王总/视频/对标 1.mp4', '/tmp/a|b.mov', '/v/x.mp4']), 'generated_at': '2026-11-03T10:00:00+08:00',
            'meta': meta, 'start': start, 'end': end, 'interval': 1.0, 'threshold': rng.choice([0.3, 0.05, 0.5]),
            'cols': cols, 'cuts': cuts, 'weak_changes': weak, 'frames': frames, 'sheets': sheets,
            'transcript': segs, 'transcript_note': note, 'stats': td.stats(start, end, cuts, segs),
        }
        with tempfile.TemporaryDirectory() as d:
            td.write_markdown(Path(d), info)
            md = (Path(d) / 'evidence.md').read_text(encoding='utf-8')
        out.append({'info': dumps(info, None), 'sha256': hashlib.sha256(dumps(info, 2).encode()).hexdigest(), 'md': md})
    return out


def main():
    rng = random.Random(SEED)
    write('teardown-words.json', {'seed': SEED, 'python': sys.version.split()[0], 'cases': gen_words(rng)})
    write('teardown-py.json', {
        'floats': gen_floats(rng),
        'isspace': [c for c in range(0x110000) if chr(c).isspace()],
        'linebreaks': [c for c in range(0x110000) if len(('a' + chr(c) + 'b').splitlines()) == 2],
        'bytes': gen_bytes(rng),
        'parse': gen_parse_strings(),
        'strings': gen_strings(rng),
        'paths': gen_paths(),
        'dtw': [{'model': m, 'preset': td.dtw_preset(m)} for m in [
            '/m/ggml-large-v3-turbo-q5_0.bin', 'ggml-large-v3.bin', 'ggml-medium.en-q8_0.bin', 'ggml-small.bin', 'ggml-fake.bin',
            'GGML-LARGE-V2.BIN', 'large-v1.bin', 'ggml-tiny.en.bin', 'ggml-tiny', 'models/ggml-base.en/x.bin', 'ggml-base-q5.bin',
            'ggml-medium', 'ggml-', '', '.', '/', 'ggml-ggml-small.bin', 'ggml-İlarge-v3.bin', 'ggml-sMall.bin', 'x/ggml-large-v3-turbo']],
    })
    write('teardown-funcs.json', {
        'sample_times': gen_sample_times(rng),
        'stats': gen_stats(rng),
        'scene': gen_scene(rng),
        'silence': gen_silence(rng),
        'probe': gen_probe(rng),
        'commands': gen_commands(rng),
        'markdown': gen_markdown(rng),
    })


if __name__ == '__main__':
    main()
