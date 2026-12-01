#!/usr/bin/env python3
"""生成 vc cut 的对比基准（golden）：用 Python 原版 talking_cut.py（apps/runner/test/parity/reference/，原来在工作区模板里）跑一遍，把输入和 Python 的结果写进
apps/runner/test/parity/golden/cut-*.json，Node 的测试（test/tools-cut-golden.test.ts）读它逐字比对，不需要 Python。

只在开发时跑，改了 talking_cut.py 或想加用例时重跑：

  cd apps/runner && python3 test/parity/cut/gen_golden.py

要用 Python 3.9–3.11（容器里是 3.11）：3.12 起 sum() 改成补偿求和、json 和 argparse 的报错也改了，
跑出来的基准就不是线上那份 Python 的行为了。随机用例的种子固定，重跑结果不变。

内容：
- cut-plan.json：plan()（含 plan_cut、transcript_of）——test_talking_cut.py 里的用例、约 300 个随机用例、
  一批出错的用例；比对打印的文字、退出原因和任务目录里的每个文件。
- cut-captions.json：captions()，随机的 edit-list／transcript，含成峰剪辑项目那种整数时间、乱序片段。
- cut-render.json：render()／verify()，subprocess 换成假的：记下 ffmpeg、ffprobe 的命令行（逐字比对），
  按预设返回 ffprobe 的输出。
- cut-args.json：命令行解析（帮助、缺参数、缩写、--x=值、负数……），程序名换成 vc cut。
- cut-py.json：数字格式（repr、:.2f、round）、sum、json.loads 的报错、UTF-8 解码报错、repr(str)、float(str)。
"""
import argparse
import base64
import contextlib
import importlib.util
import io
import json
import math
import os
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import unicodedata
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
SCRIPT = HERE.parent / 'reference/talking_cut.py'
OUT = HERE.parent / 'golden'

if sys.version_info >= (3, 12) and '--any-python' not in sys.argv:
    sys.exit(f'请用 Python 3.9–3.11 跑（现在是 {sys.version.split()[0]}）；确实要用就加 --any-python')

spec = importlib.util.spec_from_file_location('talking_cut', SCRIPT)
tc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tc)

NOW = datetime(2026, 11, 3, 12, 5, 6, tzinfo=tc.TZ)


class FixedDateTime(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW


tc.datetime = FixedDateTime


def outcome(fn):
    """跑 fn，返回 {kind: ok|exit|crash, message}。"""
    try:
        return {'kind': 'ok', 'message': fn()}
    except SystemExit as e:
        return {'kind': 'exit', 'message': str(e.code)}
    except Exception as e:  # noqa: BLE001  原版没接住的异常
        name = type(e).__name__
        if isinstance(e, json.JSONDecodeError):
            name = 'json.decoder.JSONDecodeError'
        return {'kind': 'crash', 'message': f'{name}: {e}' if str(e) else name, 'type': name}


def dump(path, data, ascii_only=False):
    path.write_text(json.dumps(data, ensure_ascii=ascii_only, indent=1) + '\n', encoding='utf-8')
    print(f'{path.relative_to(ROOT)}：{len(data["cases"])} 个用例，{path.stat().st_size // 1024} KB')


def read_tree(root):
    """目录里所有文件（相对路径 → 文本）。"""
    files = {}
    for p in sorted(Path(root).rglob('*')):
        if p.is_file():
            files[p.relative_to(root).as_posix()] = p.read_bytes().decode('utf-8', 'replace')
    return files


# ---------------------------------------------------------------- plan

def word(wid, text, start, end, **extra):
    return {'id': wid, 'text': text, 'start': start, 'end': end, 'isGap': False, **extra}


def gap(gid, start, end):
    return {'id': gid, 'text': '', 'start': start, 'end': end, 'isGap': True}


# 同 test_talking_cut.py
WORDS = [
    gap('g-000001', 0.0, 0.6),
    word('w-000002', '我们', 0.6, 0.9), word('w-000003', '今天', 0.9, 1.2),
    gap('g-000004', 1.2, 2.0),
    word('w-000005', '我们', 2.0, 2.3), word('w-000006', '今天', 2.3, 2.6), word('w-000007', '聊', 2.6, 2.9),
    gap('g-000008', 2.9, 3.9), gap('g-000009', 3.9, 4.5),
    word('w-000010', '简机', 4.5, 4.9, punctuation='，'),
    word('w-000011', '我', 4.9, 5.1), word('w-000012', '我', 5.1, 5.3),
    word('w-000013', '觉得', 5.3, 5.6),
    word('w-000014', '很', 5.9, 6.1),
    gap('g-000015', 6.1, 6.3),
    word('w-000016', '重要', 6.3, 6.7, punctuation='。'),
    gap('g-000017', 6.7, 7.7),
    gap('g-000018', 8.1, 9.1), gap('g-000019', 9.1, 10.0),
]
CUTS = {
    'cutWordIds': ['w-000011'],
    'cutSpans': [{'from': 'w-000002', 'to': 'w-000003', 'kind': 'repeat', 'note': '第一遍录废'}],
    'reasons': [{'wordIds': ['w-000011'], 'kind': 'stutter', 'risk': 'low'}],
    'corrections': [{'wordId': 'w-000010', 'text': '剪辑'}],
    'maxPauseMs': 300,
    'edgePadMs': 120,
}


def named_plan_cases():
    cases = [
        ('test_retake_pause_stutter_and_edges', WORDS, CUTS, 10.0),
        ('test_span_and_ids_are_the_same_cut', WORDS, dict(CUTS, cutWordIds=['w-000002', 'w-000003', 'w-000011'], cutSpans=[]), 10.0),
        ('test_defaults_when_only_ids_given', WORDS, {'cutWordIds': []}, 10.0),
        ('test_short_overshoot_is_not_cut/0.35', [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.65), word('w-3', '乙', 0.65, 1.0)], {'cutWordIds': []}, 1.0),
        ('test_short_overshoot_is_not_cut/0.4', [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.7), word('w-3', '乙', 0.7, 1.0)], {'cutWordIds': []}, 1.0),
        ('test_unlabeled_sound_next_to_a_cut_goes_with_it',
         [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.5), word('w-3', '错', 0.8, 1.0), word('w-4', '乙', 1.0, 1.3)],
         {'cutWordIds': ['w-3'], 'edgePadMs': 100}, 1.3),
        ('test_explicit_gap_cut', [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 0.5), word('w-3', '乙', 0.5, 0.8)], {'cutWordIds': ['g-2']}, 0.8),
        ('test_zero_params', [word('w-1', '甲', 0.0, 0.3), gap('g-2', 0.3, 1.5), word('w-3', '乙', 1.5, 1.8)], {'cutWordIds': [], 'maxPauseMs': 0}, 1.8),
        ('test_no_tighten_keeps_everything_but_explicit_cuts', WORDS, {'cutWordIds': ['w-000011'], 'tighten': False}, 10.0),
        ('test_rerun_maxPause_1000', WORDS, dict(CUTS, maxPauseMs=1000), 10.0),
    ]
    bad = [
        ({'cutWordIds': ['w-999']}, 'w-999'),
        ({'cutWordIds': [], 'cutSpans': [{'from': 'w-000005', 'to': 'w-000002'}]}, '后面'),
        ({'cutSpans': [{'from': 'g-000001', 'to': 'g-000019'}]}, '一个词都不剩'),
        ({'cutWordIds': [], 'maxPauseMs': -1}, 'maxPauseMs'),
        ({'cutWordIds': [], 'edgePadMs': '120'}, 'edgePadMs'),
        ({'cutWordIds': [], 'tighten': 'no'}, 'tighten'),
        ({'cutWordIds': [], 'corrections': [{'wordId': 'g-000001', 'text': '字'}]}, '停顿项'),
        ({'cutWordIds': [], 'corrections': [{'wordId': 'w-000005'}]}, 'text'),
        # 补充的出错情况
        ({'cutWordIds': 'w-000011'}, 'cutWordIds 写成字符串'),
        ({'cutWordIds': [], 'cutSpans': [{'from': 'w-000002'}]}, 'cutSpans 缺 to'),
        ({'cutWordIds': [], 'maxPauseMs': True}, 'maxPauseMs 是 bool'),
        ({'cutWordIds': [], 'maxPauseMs': None, 'edgePadMs': None}, '参数写 null'),
        ({'cutWordIds': [], 'tighten': None}, 'tighten 写 null'),
        ({'cutWordIds': [], 'corrections': [{'text': 'x'}]}, 'corrections 缺 wordId'),
        ({'cutWordIds': [], 'corrections': [{'wordId': 12, 'text': 'x'}]}, 'corrections 编号是数字'),
        ({'cutWordIds': [['w-000011']]}, '编号是列表（unhashable）'),
        ({'cutWordIds': [], 'corrections': ['w-000005']}, 'corrections 项不是对象'),
        ({'cutWordIds': 5}, 'cutWordIds 是数字'),
        ({'cutWordIds': ['w-1', 'w-2', None, 3, 1.5, True, 'x' * 3] + [f'z-{i}' for i in range(25)]}, '超过 20 个不认识的编号'),
        ({'cutWordIds': [], 'maxPauseMs': 450.5, 'edgePadMs': 80.25}, '小数毫秒'),
        ({'cutWordIds': [], 'maxPauseMs': 250.5, 'edgePadMs': 0.5}, '五入'),
        ({'cutWordIds': [], 'maxPauseMs': 12345678901234567890123}, '超大整数'),
    ]
    for cuts, hint in bad:
        cases.append((f'test_bad_input_is_rejected/{hint}', WORDS, cuts, 10.0))
    return cases


ZH = list('我们今天聊剪辑觉得很重要这个那个其实就是说一下然后所以因为如果但是') + ['Claude', 'AI', 'agent', '3', '100%', '']
PUNCT = ['，', '。', '？', '！', '?', '!', '；', ';', '…', '、', '。”', '：', '', '，。']


def t3(rng, x):
    """时间的写法：多数取到毫秒（teardown 的样子），偶尔原样小数或整数。"""
    r = rng.random()
    if r < 0.8:
        v = round(x, 3)
    elif r < 0.9:
        v = round(x, rng.choice([1, 2, 4, 6]))
    else:
        v = x
    if float(v).is_integer() and rng.random() < 0.5:
        return int(v)
    return v


def rand_words(rng):
    n = rng.randint(3, 36)
    t = rng.choice([0.0, 0.0, round(rng.uniform(0, 0.8), 3)])
    items = []
    for i in range(1, n + 1):
        is_gap = rng.random() < 0.3
        if rng.random() < 0.12:  # 没转出字的声音（words.json 没覆盖）
            t += rng.choice([0.01, 0.019, 0.02, 0.021, 0.05, 0.3, rng.uniform(0, 0.8)])
        if rng.random() < 0.06:  # 和前一项重叠
            t -= rng.uniform(0, 0.15)
        d = rng.choice([0.05, 0.1, 0.2, 0.3, 0.35, 0.37, 0.375, 0.4, 0.6, 0.8, 1.0, rng.uniform(0.0, 1.0)]) if is_gap else rng.uniform(0.04, 0.6)
        if rng.random() < 0.03:
            d = rng.choice([0.0, 0.0004, -0.1])  # 零长、负长
        s, e = t3(rng, t), t3(rng, t + d)
        prefix = 'g' if is_gap else 'w'
        entry = {'id': f'{prefix}-{i:06d}', 'text': '' if is_gap else rng.choice(ZH), 'start': s, 'end': e}
        if is_gap:
            entry['isGap'] = rng.choice([True, True, True, 1])
        elif rng.random() < 0.3:
            entry['isGap'] = rng.choice([False, 0, None])
        if not is_gap and rng.random() < 0.35:
            entry['punctuation'] = rng.choice(PUNCT)
        if is_gap and rng.random() < 0.05:
            entry['punctuation'] = '。'
        if rng.random() < 0.2:  # teardown 带的其它字段
            entry.update({'startMs': round(t * 1000), 'endMs': round((t + d) * 1000), 'confidence': rng.choice([None, round(rng.random(), 3)])})
        items.append(entry)
        t = t + d
    # 少见的写法：重复编号、没编号、编号是数字、不是对象
    if rng.random() < 0.05 and len(items) > 3:
        items[rng.randrange(len(items))]['id'] = items[0]['id']
    if rng.random() < 0.05:
        items.insert(rng.randrange(len(items) + 1), {'text': '无编号', 'start': 1.0, 'end': 1.2})
    if rng.random() < 0.04:
        items.insert(rng.randrange(len(items) + 1), {'id': '', 'text': '空编号', 'start': 1.0, 'end': 1.2})
    if rng.random() < 0.03:
        items.insert(rng.randrange(len(items) + 1), rng.choice(['字符串', 5, None, [1, 2]]))
    if rng.random() < 0.03:
        items.append({'id': 777, 'text': '数字编号', 'start': t + 0.1, 'end': t + 0.3})
    if rng.random() < 0.15:
        rng.shuffle(items)
    return items, t


def sorted_ids(items):
    good = [w for w in items if isinstance(w, dict) and w.get('id')]
    return [w['id'] for w in sorted(good, key=lambda w: (float(w['start']), float(w['end'])))]


def rand_cuts(rng, items):
    ids = sorted_ids(items)
    cuts = {}
    if rng.random() < 0.9:
        k = rng.choice([0, 0, 1, 2, 3, len(ids) // 4])
        cuts['cutWordIds'] = rng.sample(ids, min(k, len(ids)))
    elif rng.random() < 0.5:
        cuts['cutWordIds'] = None
    if rng.random() < 0.45 and ids:
        spans = []
        for _ in range(rng.randint(1, 3)):
            i = rng.randrange(len(ids))
            j = min(len(ids) - 1, i + rng.randint(0, 6))
            span = {'from': ids[i], 'to': ids[j]}
            if rng.random() < 0.8:
                span['kind'] = rng.choice(['repeat', 'offscript', 'stutter', 'retake'])
            if rng.random() < 0.5:
                span['note'] = rng.choice(['前两遍', '第 1 段录了三遍', 'note "引号"', '多余\n换行'])
            if rng.random() < 0.1:
                span['at'] = rng.choice([1.0, 2, 0.5, 1e-07, 12345678901234567890])
            spans.append(span)
        cuts['cutSpans'] = spans
    if rng.random() < 0.4:
        cuts['reasons'] = [{'wordIds': rng.sample(ids, min(2, len(ids))), 'kind': rng.choice(['stutter', 'repeat']),
                            'risk': rng.choice(['low', 'high']), 'score': rng.choice([0.5, 1.0, 1, 3e-05, None, True])}
                           for _ in range(rng.randint(0, 2))]
    if rng.random() < 0.35:
        words = [w for w in items if isinstance(w, dict) and w.get('id') and not w.get('isGap')]
        fixes = []
        for w in rng.sample(words, min(len(words), rng.randint(1, 3))):
            fix = {'wordId': w['id'], 'text': rng.choice(['剪辑', 'Claude', '', 'AI 员工'])}
            if rng.random() < 0.3:
                fix['punctuation'] = rng.choice(['。', '，', '', '？'])
            fixes.append(fix)
        cuts['corrections'] = fixes
    for key, choices in (('maxPauseMs', [300, 0, 100, 400, 450.5, 1000, 250.0, None, 500]),
                         ('edgePadMs', [120, 0, 50, 200, 80.5, None, 1, 150.0])):
        if rng.random() < 0.6:
            cuts[key] = rng.choice(choices)
    if rng.random() < 0.3:
        cuts['tighten'] = rng.choice([True, False, False])
    return cuts


def rand_bad(rng, items, cuts):
    """把随机用例改坏一处。"""
    ids = sorted_ids(items)
    r = rng.randrange(10)
    if r == 0:
        cuts['cutWordIds'] = (cuts.get('cutWordIds') or []) + ['w-999999']
    elif r == 1 and len(ids) > 2:
        cuts['cutSpans'] = [{'from': ids[-1], 'to': ids[0]}]
    elif r == 2:
        cuts['cutWordIds'] = list(ids)
    elif r == 3:
        cuts[rng.choice(['maxPauseMs', 'edgePadMs'])] = rng.choice([-1, '300', [300], -0.5])
    elif r == 4:
        cuts['tighten'] = rng.choice(['false', 0, 1, None])
    elif r == 5:
        gaps = [w['id'] for w in items if isinstance(w, dict) and w.get('id') and w.get('isGap')]
        if gaps:
            cuts['corrections'] = [{'wordId': rng.choice(gaps), 'text': '字'}]
    elif r == 6:
        good = [w for w in items if isinstance(w, dict) and w.get('id')]
        if good:
            rng.choice(good).pop('start', None)  # KeyError
    elif r == 7:
        good = [w for w in items if isinstance(w, dict) and w.get('id')]
        if good:
            rng.choice(good)['start'] = rng.choice(['1.5', ' 2 ', 'abc', '1_0', None])
    elif r == 8:
        good = [w for w in items if isinstance(w, dict) and w.get('id') and not w.get('isGap')]
        if good:
            rng.choice(good)['text'] = rng.choice([5, None, ['列表']])
    else:
        good = [w for w in items if isinstance(w, dict) and w.get('id')]
        if good:
            rng.choice(good)['punctuation'] = rng.choice([5, ['。'], {'。': 1}, '', 0])


def corrupt(rng, text):
    """JSON 文本改坏一处：删字、加字、截断。"""
    r = rng.randrange(3)
    i = rng.randrange(len(text) + 1)
    if r == 0 and text:
        return text[:max(0, i - 1)] + text[i:]
    if r == 1:
        return text[:i] + rng.choice([',', '}', ']', '"', ':', 'x', '\\', '\n', '\t', '\x01', '1']) + text[i:]
    return text[:i]


def run_plan(case):
    """在临时目录里照 case 布置文件，调 talking_cut.plan，收集结果。"""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        cwd = os.getcwd()
        os.chdir(root)
        try:
            (root / 'uploads').mkdir()
            (root / 'uploads/20261027-口播.mp4').write_bytes(b'not really a video')
            (root / 'words.json').write_text(case['wordsText'], encoding='utf-8')
            cuts_arg = case['cutsArg']
            (root / 'edit/cut').mkdir(parents=True)
            target = root / (cuts_arg or 'edit/cut/cuts.json')
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(case['cutsText'], encoding='utf-8')
            for name, text in (case.get('existing') or {}).items():
                (root / 'edit/cut' / name).write_text(text, encoding='utf-8')
            res = outcome(lambda: tc.plan('edit/cut', 'uploads/20261027-口播.mp4', 'words.json', cuts_arg, duration=case['duration']))
            res['files'] = read_tree(root / 'edit/cut')
        finally:
            os.chdir(cwd)
    return res


def plan_cases():
    rng = random.Random(20261103)
    cases = []
    for name, words, cuts, duration in named_plan_cases():
        cases.append({'name': name, 'wordsText': json.dumps(words, ensure_ascii=False), 'cutsText': json.dumps(cuts, ensure_ascii=False),
                      'cutsArg': 'cuts.json', 'duration': duration})
    # 布置上的变化：cuts.json 就在任务目录里、已有 project.json（保留 createdAt）、上一次的 a-roll.mp4／captions.json
    base = {'wordsText': json.dumps(WORDS, ensure_ascii=False), 'cutsText': json.dumps(CUTS, ensure_ascii=False), 'duration': 10.0}
    cases.append(dict(base, name='cuts.json 在任务目录里', cutsArg=None))
    cases.append(dict(base, name='已有 project.json 和过期产物', cutsArg='cuts.json',
                      existing={'project.json': json.dumps({'createdAt': '2026-01-02T03:04:05+08:00', 'x': 1}),
                                'a-roll.mp4': 'old', 'captions.json': '[]'}))
    cases.append(dict(base, name='已有 project.json 没有 createdAt', cutsArg='cuts.json', existing={'project.json': '{"createdAt": ""}'}))
    cases.append(dict(base, name='已有 project.json 读不了', cutsArg='cuts.json', existing={'project.json': '{"createdAt": '}))
    cases.append(dict(base, name='duration 是整数', cutsArg='cuts.json', duration=10))
    cases.append(dict(base, name='原片比逐词稿短', cutsArg='cuts.json', duration=6.5))
    cases.append(dict(base, name='words.json 不是列表', cutsArg='cuts.json', wordsText='{"a": 1}'))
    cases.append(dict(base, name='cuts.json 不是对象', cutsArg='cuts.json', cutsText='[]'))
    cases.append(dict(base, name='cuts.json 有 BOM', cutsArg='cuts.json', cutsText='﻿' + json.dumps(CUTS)))
    cases.append(dict(base, name='words.json 空文件', cutsArg='cuts.json', wordsText=''))
    cases.append(dict(base, name='cuts.json 用 CRLF 且写错', cutsArg='cuts.json', cutsText='{\r\n "cutWordIds": [\r\n  "w-000011",\r\n ]\r\n}'))
    cases.append(dict(base, name='NaN 和 Infinity', cutsArg='cuts.json', cutsText='{"cutWordIds": [], "reasons": [NaN, Infinity, -Infinity, 1e400, -0.0, -0]}'))
    for i in range(300):
        items, end = rand_words(rng)
        cuts = rand_cuts(rng, items)
        if rng.random() < 0.1:
            rand_bad(rng, items, cuts)
        duration = rng.choice([round(end + rng.uniform(0, 2), 3), round(end, 3), round(max(0.5, end - rng.uniform(0, 1)), 3), end + rng.random()])
        if rng.random() < 0.05:
            duration = int(duration) + 1
        words_text = json.dumps(items, ensure_ascii=False, indent=rng.choice([None, 1]))
        cuts_text = json.dumps(cuts, ensure_ascii=False)
        if rng.random() < 0.04:
            words_text = corrupt(rng, words_text)
        if rng.random() < 0.04:
            cuts_text = corrupt(rng, cuts_text)
        case = {'name': f'random-{i:03d}', 'wordsText': words_text, 'cutsText': cuts_text, 'cutsArg': 'cuts.json', 'duration': duration}
        if rng.random() < 0.1:
            case['cutsArg'] = None
        cases.append(case)
    for case in cases:
        case['expect'] = run_plan(case)
    return cases


# ---------------------------------------------------------------- 假的 subprocess

class FakeRun:
    """替换 talking_cut.subprocess.run：按顺序返回预设结果，记下命令行。"""

    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
        self.used = []

    def __call__(self, cmd, capture_output=True, text=True):
        self.calls.append(list(cmd))
        resp = self.responses.pop(0)
        self.used.append(resp)
        if resp.get('touch'):
            Path(resp['touch']).parent.mkdir(parents=True, exist_ok=True)
            Path(resp['touch']).write_bytes(b'fake mp4')
        return subprocess.CompletedProcess(cmd, resp['code'], resp['stdout'], resp['stderr'])


@contextlib.contextmanager
def fake_tools(responses, have=('ffmpeg', 'ffprobe')):
    run = FakeRun(responses)
    old_run, old_which = tc.subprocess.run, tc.shutil.which
    tc.subprocess.run = run
    tc.shutil.which = lambda name: f'/usr/local/bin/{name}' if name in have else None
    try:
        yield run
    finally:
        tc.subprocess.run, tc.shutil.which = old_run, old_which


def resp(stdout='', stderr='', code=0, touch=None):
    r = {'code': code, 'stdout': stdout, 'stderr': stderr}
    if touch:
        r['touch'] = touch
    return r


def probe_json(streams=None, fmt=None):
    data = {'programs': [], 'streams': streams if streams is not None else []}
    if fmt is not None:
        data['format'] = fmt
    return json.dumps(data, indent=4)


def plan_probe_cases():
    """plan 不给 duration：用 ffprobe 读原片时长（media_duration）。"""
    v = {'codec_type': 'video', 'duration': '10.000000'}
    a = {'codec_type': 'audio', 'duration': '9.984000'}
    variants = [
        ('画面声音都有，取短的', [resp(probe_json([v, a], {'duration': '10.010000'}))], ('ffmpeg', 'ffprobe')),
        ('只有画面', [resp(probe_json([v], {'duration': '10.0'}))], ('ffmpeg', 'ffprobe')),
        ('只有声音', [resp(probe_json([a], {'duration': '10.0'}))], ('ffmpeg', 'ffprobe')),
        ('流没写时长，用 format 的', [resp(probe_json([{'codec_type': 'video'}, {'codec_type': 'audio', 'duration': 'N/A'}], {'duration': '8.5'}))], ('ffprobe',)),
        ('流时长是 0', [resp(probe_json([{'codec_type': 'video', 'duration': '0'}, {'codec_type': 'audio', 'duration': '0.000'}], {'duration': '7.25'}))], ('ffprobe',)),
        ('ffprobe 失败', [resp('', 'x' * 300 + '\n口播.mp4: Invalid data found when processing input 😀\n', 1)], ('ffprobe',)),
        ('没有 ffprobe', [], ('ffmpeg',)),
        ('ffprobe 输出不是 JSON', [resp('not json')], ('ffprobe',)),
        ('ffprobe 输出空', [resp('')], ('ffprobe',)),
        ('多个画面流', [resp(probe_json([v, dict(v, duration='9.5'), a, {'codec_type': 'data', 'duration': '1.0'}]))], ('ffprobe',)),
    ]
    cases = []
    for name, responses, have in variants:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cwd = os.getcwd()
            os.chdir(root)
            try:
                (root / 'v.mp4').write_bytes(b'x')
                (root / 'words.json').write_text(json.dumps(WORDS, ensure_ascii=False), encoding='utf-8')
                (root / 'cuts.json').write_text(json.dumps(CUTS, ensure_ascii=False), encoding='utf-8')
                with fake_tools(responses, have) as run:
                    res = outcome(lambda: tc.plan('job', 'v.mp4', 'words.json', 'cuts.json'))
                res['files'] = read_tree(root / 'job') if (root / 'job').is_dir() else {}
                res['calls'] = run.calls
            finally:
                os.chdir(cwd)
        cases.append({'name': name, 'have': list(have), 'responses': responses, 'expect': res})
    return cases


# ---------------------------------------------------------------- captions

def rand_edit(rng, ints=False):
    segs, src, timeline = [], rng.choice([0.0, 0.5, 0]), 0.0
    for i in range(rng.randint(1, 6)):
        src += rng.choice([0, 0.3, 1, rng.uniform(0, 2)])
        length = rng.choice([1, 2, 0.5, rng.uniform(0.1, 3)])
        s, e = src, src + length
        if ints or rng.random() < 0.1:
            s, e = int(round(s)), int(round(e))
            if e <= s:
                e = s + 1
        else:
            s, e = round(s, 3), round(e, 3)
        seg = {'id': f'a-roll-{i + 1:04d}', 'source': 'input/source.mp4', 'sourceStart': s, 'sourceEnd': e,
               'timelineStart': round(timeline, 3) if not ints else int(round(timeline)), 'trackId': 'a-roll'}
        r = rng.random()
        if r < 0.6:
            seg['playbackRate'] = 1
        elif r < 0.7:
            seg['playbackRate'] = 1.0
        elif r < 0.75:
            seg['playbackRate'] = None
        segs.append(seg)
        timeline += e - s
        src = e
    if rng.random() < 0.3:
        rng.shuffle(segs)
    return {'duration': round(timeline, 3) if rng.random() < 0.8 else int(timeline), 'segments': segs}, src


def rand_transcript(rng, end):
    cues, cut, n = [], [], 0
    for c in range(rng.randint(1, 5)):
        words = []
        for _ in range(rng.randint(1, 8)):
            n += 1
            s = rng.uniform(-0.2, end + 0.5)
            e = s + rng.uniform(0.05, 0.8)
            is_gap = rng.random() < 0.2
            w = {'id': f'{"g" if is_gap else "w"}-{n:06d}', 'text': '' if is_gap else rng.choice(ZH + [' ', '　', '\x1c']),
                 'start': t3(rng, s), 'end': t3(rng, e), 'isGap': is_gap}
            if not is_gap and rng.random() < 0.3:
                w['punctuation'] = rng.choice(PUNCT)
            if rng.random() < 0.15:
                cut.append(w['id'])
            words.append(w)
        cues.append({'id': f'cue-{c + 1:04d}', 'words': words})
    return {'schemaVersion': 1, 'cues': cues}, cut


def run_captions(case):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        cwd = os.getcwd()
        os.chdir(root)
        try:
            job = root / 'job'
            job.mkdir()
            for name in ('edit-list.json', 'cut-selection.json', 'transcript.json'):
                if case.get(name) is not None:
                    (job / name).write_text(case[name], encoding='utf-8')
            if case.get('outArg'):
                (root / 'sub').mkdir()
            res = outcome(lambda: tc.captions(Path(case.get('jobArg', 'job')), case.get('outArg')))
            res['files'] = read_tree(root)
        finally:
            os.chdir(cwd)
    return res


def captions_cases():
    rng = random.Random(1103)
    cases = []
    # 同 test_talking_cut.py 的 CaptionsTest
    def seg(i, start, end, timeline, rate=1):
        return {'id': f'a-roll-{i:04d}', 'source': 'input/source.mp4', 'sourceStart': start, 'sourceEnd': end,
                'timelineStart': timeline, 'trackId': 'a-roll', 'playbackRate': rate}
    named = {
        'edit-list.json': json.dumps({'duration': 5.0, 'segments': [seg(3, 6.0, 7.0, 4.0), seg(1, 0.0, 2.0, 0.0), seg(2, 3.0, 5.0, 2.0)]}),
        'cut-selection.json': json.dumps({'cutWordIds': ['g-1', 'w-3']}),
        'transcript.json': json.dumps({'schemaVersion': 1, 'cues': [
            {'id': 'cue-0001', 'words': [
                {'id': 'g-1', 'text': '', 'start': 0.0, 'end': 0.2, 'isGap': True},
                word('w-1', '你', 0.2, 0.5), word('w-2', '好', 0.5, 0.8, punctuation='，'), word('w-3', '删', 1.0, 1.3),
                word('w-4', '跨', 1.8, 3.4), word('w-5', '无', 2.2, 2.8),
                {'id': 'g-6', 'text': '', 'start': 5.0, 'end': 6.0, 'isGap': True}, word('w-blank', ' ', 5.2, 5.3)]},
            {'id': 'cue-0002', 'words': [word('w-7', '世', 6.5, 6.9, punctuation='。')]},
            {'id': 'cue-0003', 'words': [word('w-8', '界', 4.0, 4.2)]}]}, ensure_ascii=False),
    }
    cases.append(dict(named, name='CaptionsTest'))
    cases.append(dict(named, name='CaptionsTest/explicit_out', outArg='sub/caps.json'))
    cases.append(dict(named, name='ErrorsTest/empty_segments', **{'edit-list.json': json.dumps({'segments': []})}))
    cases.append(dict(named, name='ErrorsTest/speed_change', **{'edit-list.json': json.dumps({'segments': [seg(1, 0.0, 1.0, 0.0), seg(2, 2.0, 3.0, 1.0, rate=2)]})}))
    cases.append(dict(named, name='ErrorsTest/speed_change_str', **{'edit-list.json': json.dumps({'segments': [seg(1, 0.0, 1.0, 0.0, rate='1.0'), seg(2, 2.0, 3.0, 1.0, rate='0.5')]})}))
    cases.append(dict(named, name='ErrorsTest/missing_edit_list', **{'edit-list.json': None}))
    cases.append(dict(named, name='没有 cut-selection', **{'cut-selection.json': None}))
    cases.append(dict(named, name='edit-list 写坏', **{'edit-list.json': '{"segments": [1, 2,]}'}))
    cases.append(dict(named, name='timelineStart 混了字符串', **{'edit-list.json': json.dumps({'segments': [seg(1, 0.0, 1.0, '0'), seg(2, 2.0, 3.0, 1.0)]})}))
    cases.append(dict(named, name='job 写成 ./job/', jobArg='./job/'))
    cases.append(dict(named, name='没有 duration', **{'edit-list.json': json.dumps({'segments': [seg(1, 0.0, 9.0, 0.0)]})}))
    for i in range(120):
        ints = rng.random() < 0.25
        edit, end = rand_edit(rng, ints)
        transcript, cut = rand_transcript(rng, end)
        case = {'name': f'random-{i:03d}', 'edit-list.json': json.dumps(edit), 'cut-selection.json': json.dumps({'cutWordIds': cut}),
                'transcript.json': json.dumps(transcript, ensure_ascii=False)}
        if rng.random() < 0.1:
            case['outArg'] = 'sub/caps.json'
        cases.append(case)
    for case in cases:
        case['expect'] = run_captions(case)
    return cases


# ---------------------------------------------------------------- render（假的 ffmpeg）

def render_cases():
    rng = random.Random(311)
    cases = []

    def stream_json(video, audio, rate='30/1'):
        streams = []
        if video is not None:
            streams.append({'codec_type': 'video', 'avg_frame_rate': rate, 'duration': video})
        if audio is not None:
            streams.append({'codec_type': 'audio', 'avg_frame_rate': '0/0', 'duration': audio})
        return probe_json(streams)

    def add_case(name, edit, fps_arg, rate, how='good', project=None, have=('ffmpeg', 'ffprobe'), out='out/粗剪.mp4'):
        segs = edit['segments']
        total = sum(s['sourceEnd'] - s['sourceStart'] for s in segs)
        num, _, den = rate.partition('/')
        fps = fps_arg or (float(num) / float(den or 1) if float(den or 1) else 30.0)
        frames = round(total * fps)
        vdur, adur, nframes = f'{total:.6f}', f'{total + 0.01:.6f}', str(frames)
        if how == 'short-video':
            vdur, nframes = f'{total - 0.5:.6f}', str(frames - 15)
        elif how == 'short-audio':
            adur = f'{total - 0.2:.6f}'
        elif how == 'one-frame-off':
            nframes = str(frames + 1)
        elif how == 'no-audio':
            adur = None
        responses = []
        if not fps_arg:
            responses.append(resp(stream_json('6.000000', '6.000000', rate)))
        if how == 'ffmpeg-fails':
            responses.append(resp('', 'Error opening input file 口播.mp4.\n' + 'y' * 500 + '\n', 1))
        elif how == 'ffmpeg-no-file':
            responses.append(resp('', ''))
        else:
            responses.append(resp('', '', 0, touch=out))
            responses.append(resp(nframes + '\n'))
            responses.append(resp(stream_json(vdur, adur)))
        cases.append({'name': name, 'project.json': json.dumps(project if project is not None else {'inputVideo': 'input/source.mp4'}, ensure_ascii=False),
                      'edit-list.json': json.dumps(edit), 'fps': fps_arg, 'out': out, 'have': list(have), 'responses': responses})

    def edit_of(spans, ints=False):
        segs, timeline = [], 0.0
        for i, (a, b) in enumerate(spans, 1):
            segs.append({'id': f'a-roll-{i:04d}', 'source': 'input/source.mp4', 'sourceStart': a, 'sourceEnd': b,
                         'timelineStart': int(timeline) if ints else round(timeline, 6), 'trackId': 'a-roll', 'playbackRate': 1})
            timeline += b - a
        return {'duration': timeline, 'segments': segs}

    base = edit_of([(0.5, 1.3), (2.0, 2.4), (4.1, 5.9)])
    add_case('RenderTest', base, None, '30/1')
    add_case('plan 出的三段', edit_of([(1.88, 3.05), (4.35, 4.9), (5.1, 6.82)]), None, '30/1')
    add_case('--fps 25', base, 25.0, '30/1')
    add_case('--fps 0 跟原片', base, 0.0, '25/1')
    add_case('29.97', base, None, '30000/1001')
    add_case('23.976', base, None, '24000/1001')
    add_case('帧率读不到', base, None, '0/0')
    add_case('帧率没有分母', base, None, '50')
    add_case('整数时间（成峰剪辑）', edit_of([(0, 1), (2, 4)], ints=True), None, '30/1')
    add_case('画面短', base, None, '30/1', 'short-video')
    add_case('声音短', base, None, '30/1', 'short-audio')
    add_case('差一帧不算', base, None, '30/1', 'one-frame-off')
    add_case('没声音', base, None, '30/1', 'no-audio')
    add_case('ffmpeg 失败', base, None, '30/1', 'ffmpeg-fails')
    add_case('ffmpeg 没出文件', base, None, '30/1', 'ffmpeg-no-file')
    add_case('缺 ffmpeg', base, None, '30/1', have=('ffprobe',))
    add_case('缺 ffprobe', base, None, '30/1', have=('ffmpeg',))
    add_case('inputVideo 绝对路径', base, None, '30/1', project={'inputVideo': '/abs/口播.mp4'})
    add_case('没写 inputVideo', base, None, '30/1', project={})
    add_case('输出在当前目录', base, None, '30/1', out='a-roll.mp4')
    add_case('片段乱序', {'duration': 2.0, 'segments': list(reversed(base['segments']))}, None, '30/1')
    add_case('有变速', {'segments': [dict(base['segments'][0], playbackRate=1.5)]}, None, '30/1')
    for i in range(60):
        spans, t = [], rng.uniform(0, 2)
        for _ in range(rng.randint(1, 12)):
            a = round(t + rng.uniform(0, 1.5), 3)
            b = round(a + rng.choice([0.04, 0.1, 0.3, rng.uniform(0.05, 3)]), 3)
            spans.append((a, b))
            t = b
        fps_arg = rng.choice([None, None, None, 25.0, 30.0, 59.94, 24.0])
        rate = rng.choice(['30/1', '25/1', '30000/1001', '60/1', '2997/100', '0/0'])
        add_case(f'random-{i:03d}', edit_of(spans), fps_arg, rate, rng.choice(['good'] * 6 + ['short-video', 'short-audio', 'one-frame-off']))
    for case in cases:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cwd = os.getcwd()
            os.chdir(root)
            try:
                (root / 'job').mkdir()
                (root / 'job/project.json').write_text(case['project.json'], encoding='utf-8')
                (root / 'job/edit-list.json').write_text(case['edit-list.json'], encoding='utf-8')
                with fake_tools(case['responses'], case['have']) as run:
                    res = outcome(lambda: tc.render(Path('job'), case['out'], case['fps']))
                res['calls'] = run.calls
                case['responses'] = run.used  # 只留用到的
            finally:
                os.chdir(cwd)
        case['expect'] = res
    return cases


# ---------------------------------------------------------------- 命令行

def args_cases():
    argvs = [
        [], ['-h'], ['--help'], ['bogus'], ['plan'], ['plan', '-h'], ['render', '--help'], ['captions', '-h'],
        ['plan', 'job', '--video', 'v.mp4', '--words', 'w.json'],
        ['plan', 'job', '--video', 'v.mp4', '--words', 'w.json', '--cuts', 'c.json'],
        ['plan', '--video=v.mp4', '--words=w.json', 'job'],
        ['plan', '--vid', 'v.mp4', '--w', 'w.json', '--c', 'c.json', 'job'],
        ['plan', 'job', '--video', 'v.mp4'],
        ['plan', 'job', '--video'],
        ['plan', 'job', '--video', '--words', 'w.json'],
        ['plan', 'job', 'extra', '--video', 'v', '--words', 'w'],
        ['plan', 'job', '--video', 'v', '--words', 'w', '--bogus'],
        ['plan', 'job', '--video', 'v', '--words', 'w', '--bogus', 'x'],
        ['plan', '--', '--job', '--video', 'v', '--words', 'w'],
        ['plan', '--video', 'v', '--words', 'w', '--', 'job'],
        ['plan', '--video', 'v', '--words', 'w', '--', 'job', 'more'],
        ['plan', '--video', '-5', '--words', 'w', 'job'],
        ['plan', '--video', '-x', '--words', 'w', 'job'],
        ['plan', '--video', 'a b', '--words', '-a b', 'job'],
        ['plan', '-x', 'job', '--video', 'v', '--words', 'w'],
        ['plan', '-hfoo'], ['plan', '--help=1'], ['plan', '-hh', 'job'],
        ['plan', 'job', '--video', 'v', '--video', 'v2', '--words', 'w'],
        ['plan', '', '--video', '', '--words', ''],
        ['render', 'job', '--out', 'o.mp4'],
        ['render', 'job', '--out', 'o.mp4', '--fps', '25'],
        ['render', 'job', '--out', 'o.mp4', '--fps', '29.97'],
        ['render', 'job', '--out', 'o.mp4', '--fps', 'abc'],
        ['render', 'job', '--out', 'o.mp4', '--fps', '1_000'],
        ['render', 'job', '--out', 'o.mp4', '--fps', ' 30 '],
        ['render', 'job', '--out', 'o.mp4', '--fps', '-5'],
        ['render', 'job', '--out', 'o.mp4', '--fps', 'inf'],
        ['render', 'job', '--out', 'o.mp4', '--fps', 'nan'],
        ['render', 'job', '--out', 'o.mp4', '--fps=0'],
        ['render', 'job', '--fps', '30'],
        ['render', 'job', '--o', 'o.mp4', '--f', '24'],
        ['render', '--out', 'o.mp4'],
        ['captions', 'job'], ['captions', 'job', '--out', 'c.json'], ['captions', 'job', '--out'],
        ['captions', 'job', 'job2'], ['captions'], ['captions', '--out', 'x', '--', '-job'],
        ['--bogus', 'plan'], ['--', 'plan'], ['-x'], ['plan', 'job', '--video', 'v', '--words', 'w', '-'],
        ['captions', 'job', '--out', '--', 'x'],
    ]
    cases = []
    real_parse = argparse.ArgumentParser.parse_args

    class Parsed(Exception):
        pass

    def capture(self, args=None, namespace=None):
        ns = real_parse(self, args, namespace)
        raise Parsed(vars(ns))

    for argv in argvs:
        out, err = io.StringIO(), io.StringIO()
        old_argv0 = sys.argv[0]
        sys.argv[0] = 'vc cut'
        argparse.ArgumentParser.parse_args = capture
        parsed, code = None, 0
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                tc.main(argv)
        except Parsed as p:
            parsed = p.args[0]
        except SystemExit as e:
            code = e.code
        finally:
            argparse.ArgumentParser.parse_args = real_parse
            sys.argv[0] = old_argv0
        # 3.9 的帮助写“optional arguments:”，3.10 起是“options:”（容器 3.11）
        fix = lambda s: s.replace('optional arguments:', 'options:')
        cases.append({'argv': argv, 'code': code, 'out': fix(out.getvalue()), 'err': fix(err.getvalue()), 'parsed': parsed})
    return cases


# ---------------------------------------------------------------- Python 的数字、JSON、字符串

def py_cases():
    rng = random.Random(42)
    floats = [0.0, -0.0, 1.0, -1.0, 0.1, 0.125, 0.375, 2.5, 3.5, 1e16, 1e15, 9999999999999998.0, 1e-4, 1e-5, 1.5e-5, 123456.789,
              0.0005, 0.0015, 1.0005, 2.675, 1.125, 3.125, 0.0625, 0.1875, 1e300, 5e-324, float(2 ** 53), 2 ** 53 + 2.0, 1 / 3, 2 / 3,
              0.30000000000000004, 3.44, 6.82, 10.0, 4.46, 1.3, 0.8, 0.3, 6.56, 1.17, 1.72, 0.15, 299.99999999999994]
    for _ in range(600):
        r = rng.random()
        if r < 0.3:
            floats.append(round(rng.uniform(0, 100), 3))
        elif r < 0.5:
            floats.append(rng.randint(0, 100000) / 8 / rng.choice([1, 10, 100, 1000]))
        elif r < 0.6:
            floats.append(rng.randint(0, 2 ** 20) / 2 ** rng.randint(0, 20))
        elif r < 0.7:
            floats.append(struct.unpack('<d', struct.pack('<Q', rng.getrandbits(64)))[0])
        elif r < 0.8:
            floats.append(rng.uniform(-10, 10) * 10 ** rng.randint(-8, 20))
        else:
            floats.append(round(rng.uniform(0, 30), 3) - round(rng.uniform(0, 30), 3))
    nums = []
    for x in floats:
        if not math.isfinite(x):
            continue
        nums.append({'bits': struct.pack('<d', x).hex(), 'repr': repr(x), 'f2': f'{x:.2f}', 'f3': f'{x:.3f}', 'f6': f'{x:.6f}',
                     'r3': repr(round(x, 3)), 'r0': str(round(x)), 'r3p': repr(round(float(x) + 0.0, 3))})

    sums = []
    for _ in range(200):
        n = rng.randint(0, 12)
        items = [rng.choice([round(rng.uniform(0, 5), 3), rng.randint(0, 5), rng.uniform(-1, 1), 0.1, True]) for _ in range(n)]
        sums.append({'items': [{'int': str(int(v))} if isinstance(v, (int, bool)) and not isinstance(v, float) else {'bits': struct.pack('<d', v).hex()} for v in items],
                     'sum': repr(sum(items))})

    docs = ['null', 'true', 'false', '1', '-0', '-0.0', '1.0', '1e400', '-1e400', '1E5', '1e-400', '12345678901234567890123',
            'NaN', 'Infinity', '-Infinity', '"a\\u00e9\\ud83d\\ude00\\ud800x"', '"\\ud83d"', '"\\udc00\\ud83d"', '{"a": 1, "a": 2, "b": [1, 2.5]}',
            '{"2": 1, "1": 2, "__proto__": 3}', '[1, [2, [3, {}]], []]', ' \n\t[1]\r\n', '"\\/\\b\\f\\n\\r\\t\\"\\\\"', '0.1e1', '1.5E+2',
            '{"k": "值", "数": 3}']
    base = json.dumps({'cutWordIds': ['w-1', 'g-2'], 'maxPauseMs': 300, 'x': [1.5, None, True, {'n': '中文'}], 'e': '\\u00e9'}, ensure_ascii=False)
    for _ in range(400):
        docs.append(corrupt(rng, base if rng.random() < 0.7 else rng.choice(docs[:26])))
    for _ in range(60):
        docs.append(''.join(rng.choice(['[', ']', '{', '}', '"', ':', ',', '1', '-', '.', 'e', 'n', 'u', 'l', ' ', '\\', 'u', '0', 'a', 'N', 'I', '😀', '\n'])
                            for _ in range(rng.randint(0, 12))))
    jsons = []
    for doc in docs:
        try:
            jsons.append({'doc': doc, 'ok': json.dumps(json.loads(doc), ensure_ascii=True)})
        except ValueError as e:
            jsons.append({'doc': doc, 'error': str(e)})
        except RecursionError:
            pass

    blobs = [b'', b'abc', b'\xff', b'ab\xe4\xb8', b'ab\xe4\xb8x', b'\xc0\x80', b'\xe0\x80\x80', b'\xed\xa0\x80', b'\xf0\x90\x80',
             b'\xf4\x90\x80\x80', b'\xf8', b'\xe4\xb8\xad\xe6\x96\x87', b'\x80', b'a\xf0\x9f\x98', b'a\xf0\x9f\x98\x80b', b'\xf0\x80']
    for _ in range(300):
        valid = '中文 ok😀é'.encode('utf-8')
        b = bytearray(valid[:rng.randint(0, len(valid))])
        for _ in range(rng.randint(0, 2)):
            b.insert(rng.randint(0, len(b)), rng.randint(0x80, 0xff))
        blobs.append(bytes(b))
    utf8 = []
    for b in blobs:
        try:
            utf8.append({'hex': b.hex(), 'ok': b.decode('utf-8')})
        except UnicodeDecodeError as e:
            utf8.append({'hex': b.hex(), 'error': str(e)})

    strings = ["a'b", 'a"b', 'a\'"b', '\\', '\n\t\r\x00\x7f', '中文', '\x85\xa0 ​﻿', 'w-000001', '', ' ', '😀', '',
               '͸', 'é', '\x1f', '　x']
    for _ in range(100):
        # 不要这份 Python 还没收录的字符（Cn）：哪些字可打印跟着 Unicode 版本走，Node 的版本更新
        chars = [chr(rng.choice([rng.randint(0, 0x7f), rng.randint(0x80, 0x3000), rng.randint(0xe000, 0x10ffff)])) for _ in range(rng.randint(0, 6))]
        strings.append(''.join(c for c in chars if unicodedata.category(c) != 'Cn'))
    reprs = [{'s': s, 'repr': repr(s), 'strip': s.strip(), 'splitlines': s.splitlines()} for s in strings
             if not any(0xd800 <= ord(c) <= 0xdfff for c in s)]

    # 只有空白的串（'  '）3.9 报 ''、3.11 报原样，这里不收
    float_strs = ['1', ' 1.5 ', '1_000', '1__0', '_1', '1_', '.5', '5.', '.', 'inf', '-Infinity', '+nan', 'NaN', 'infinit', '1e5', '1e', 'e5',
                  '0x10', '', ' x ', '1.5e+3', '-0', '+.5', '1.2.3', '　1　', '1e-400', '9' * 400, '30000', '1001']
    floats_parsed = []
    for s in float_strs:
        try:
            floats_parsed.append({'s': s, 'ok': repr(float(s))})
        except ValueError as e:
            floats_parsed.append({'s': s, 'error': str(e)})
    return {'nums': nums, 'sums': sums, 'json': jsons, 'utf8': utf8, 'reprs': reprs, 'floats': floats_parsed}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    meta = {'python': sys.version.split()[0], 'script': 'apps/runner/test/parity/reference/talking_cut.py',
            'now': NOW.isoformat()}
    dump(OUT / 'cut-plan.json', dict(meta, cases=plan_cases(), probeCases=plan_probe_cases()))
    dump(OUT / 'cut-captions.json', dict(meta, cases=captions_cases()))
    dump(OUT / 'cut-render.json', dict(meta, cases=render_cases()))
    dump(OUT / 'cut-args.json', dict(meta, cases=args_cases()))
    py = py_cases()
    dump(OUT / 'cut-py.json', dict(meta, cases=py), ascii_only=True)


if __name__ == '__main__':
    main()
