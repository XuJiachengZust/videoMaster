#!/usr/bin/env python3
"""口播粗剪：按删词决定建粗剪任务、出粗剪片、出对齐粗剪片的字幕。只用标准库和 ffmpeg/ffprobe。

  python3 .agents/skills/video-edit/scripts/talking_cut.py plan     <任务目录> --video 原片 --words words.json [--cuts cuts.json]
  python3 .agents/skills/video-edit/scripts/talking_cut.py render   <任务目录> --out 粗剪.mp4
  python3 .agents/skills/video-edit/scripts/talking_cut.py captions <任务目录> [--out captions.json]

任务目录有两种来源：成峰剪辑的项目目录（流程模式，用户在口播 Studio 里复核过账本），或 plan 生成的目录
（boss 模式，agent 自己定删词，不经人工复核）。两种目录格式相同：project.json（inputVideo 指向原片）、
transcript.json（cues → words）、cut-selection.json（cutWordIds）、edit-list.json（保留片段）。

render 和 captions 都读 edit-list.json：保留的片段，每段有原片起止（sourceStart/sourceEnd）和在粗剪片里的起点
（timelineStart）。改过账本后 edit-list 会跟着变，两步都要重跑。

plan 读 teardown.py 的 words.json（逐词和 isGap 停顿项，时间是原片秒数）和 agent 写的 cuts.json：

  {
    "cutWordIds": ["w-000012", "w-000013"],                 要删的词（停顿项也可以）
    "cutSpans": [{"from": "w-000001", "to": "w-000085", "kind": "repeat", "note": "前两遍"}],
                                                           整段删：按 words.json 的时间顺序，首尾都含
    "reasons": [{"wordIds": ["w-000012"], "kind": "repeat", "risk": "low", "note": "…"}],  只记录，不影响结果
    "corrections": [{"wordId": "w-000040", "text": "Claude"}],   只改字（可带 punctuation），不改时间；
                                                           text 写空串表示这个词并进前一个词，字幕里不出
    "maxPauseMs": 300,                                     句中停顿最长保留多少，超出的从中间剪掉
    "edgePadMs": 120,                                      剪切点两侧、整片首尾，最多留多少静音
    "tighten": true                                        false 时只删指定的，停顿和片头片尾都不动（剪好的片子）
  }

除 cutWordIds 外都可省；两个毫秒参数缺省 300 和 120。规则（tighten 为 false 时只有第一条和最后两条）：
- 删的词整段去掉；没删的词整段保留。
- 两个保留的词之间只有停顿：停顿不超过 maxPauseMs（再宽限 MIN_CUT 秒）就原样留着，超出的从中间剪掉，前后各留一半。
- 两个保留的词之间有删掉的东西：前一个词后面、后一个词前面的静音各最多留 edgePadMs，其余连同删掉的词一起去掉。
  录了几遍只留最后一遍、句中口误重说，都是这种情况。
- 片头第一个保留的词之前、片尾最后一个之后，只留 edgePadMs 静音。
- words.json 里既不是词也不是停顿的时间（没转出字的声音：呼吸、咳嗽、漏转的字）：前后挨着的都是保留的词时保留，
  宁可多留不误删；挨着删掉的内容或在片头片尾时一起去掉。
- 相邻的保留区间连起来就合成一段。
plan 打印删后全文（剪切点标 ‖），按播放顺序读一遍，读不通就改 cuts.json 重跑。

render 不用成峰剪辑的 export：v0.4.11 的 export 用 concat 分离器按片段取画面，在 FFmpeg 9 上大部分帧被丢掉，
画面比声音短（实测 50 秒的粗剪少 5 秒画面，它自己的回读检查报 readback_mismatch）。这里一次解码原片：画面按
所在片段把时间戳平移到粗剪时间线上，再按固定帧率输出，片段多也不会累积错位；声音逐段裁切后拼接，精确到采样。
出片后核对画面、声音时长和帧数，对不上就报错。

captions 把没删、不是停顿的词（transcript.json 里修过字的）换算到粗剪片时间线，输出 Remotion 的 Caption[]：
{text, startMs, endMs, timestampMs, confidence}，text 带上词后的标点，confidence 为 null。默认写到
<任务目录>/captions.json。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

MAX_PAUSE_MS = 300  # 句中停顿最长保留多少毫秒
EDGE_PAD_MS = 120  # 剪切点两侧、整片首尾最多留多少毫秒静音
MIN_CUT = 0.07  # 压停顿时省不到约两帧就不剪：省不了时间，却多一个跳切
EPS = 0.0005  # 时间比较的容差（秒）；输出时间都取到毫秒
SENTENCE_END = set('。？！?!；;…')
TZ = timezone(timedelta(hours=8))


def load(path):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        sys.exit(f'读不了 {path}：{exc}')


def segments_of(job):
    edit = load(job / 'edit-list.json')
    segs = sorted(edit.get('segments', []), key=lambda s: s['timelineStart'])
    if not segs:
        sys.exit('edit-list.json 里没有保留片段')
    if any(float(s.get('playbackRate') or 1) != 1 for s in segs):
        sys.exit('有变速片段，本脚本只处理原速粗剪')
    return edit, segs


def probe(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,avg_frame_rate,duration',
                          '-of', 'json', str(path)], capture_output=True, text=True)
    return json.loads(out.stdout or '{}').get('streams', [])


def fps_of(streams):
    video = next((s for s in streams if s.get('codec_type') == 'video'), {})
    num, _, den = str(video.get('avg_frame_rate') or '30/1').partition('/')
    fps = float(num) / float(den or 1) if float(den or 1) else 30.0
    return round(fps) if abs(fps - round(fps)) < 0.05 else round(fps, 3)


def render(job, out, fps=None, crf=18):
    for tool in ('ffmpeg', 'ffprobe'):
        if not shutil.which(tool):
            sys.exit(f'缺少 {tool}（brew install ffmpeg）')
    project = load(job / 'project.json')
    source = job / (project.get('inputVideo') or 'input/source.mp4')
    edit, segs = segments_of(job)
    fps = fps or fps_of(probe(source))
    duration = sum(s['sourceEnd'] - s['sourceStart'] for s in segs)
    frames = round(duration * fps)
    # 画面：保留窗口内的帧，时间戳加上本段的平移量（粗剪起点 − 原片起点），窗口外的丢掉
    keep = '+'.join(f"gte(t,{s['sourceStart']:.6f})*lt(t,{s['sourceEnd']:.6f})" for s in segs)
    shift = '+'.join(f"gte(T,{s['sourceStart']:.6f})*lt(T,{s['sourceEnd']:.6f})*({s['timelineStart'] - s['sourceStart']:.6f})"
                     for s in segs)
    graph = [f"[0:v:0]select='{keep}',setpts='(T+{shift})/TB'[v]"]
    # 声音：逐段裁切再拼接
    graph.append(f"[0:a:0]asplit={len(segs)}" + ''.join(f'[s{i}]' for i in range(len(segs))))
    for i, s in enumerate(segs):
        graph.append(f"[s{i}]atrim=start={s['sourceStart']:.6f}:end={s['sourceEnd']:.6f},asetpts=PTS-STARTPTS[a{i}]")
    graph.append(''.join(f'[a{i}]' for i in range(len(segs))) + f'concat=n={len(segs)}:v=0:a=1[a]')
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    # 滤镜图直接作参数（几百段也只有几十 KB）；-filter_complex_script 在 FFmpeg 8 起没有了
    cmd = ['ffmpeg', '-y', '-v', 'error', '-i', str(source), '-filter_complex', ';'.join(graph),
           '-map', '[v]', '-map', '[a]', '-fps_mode', 'cfr', '-r', str(fps), '-frames:v', str(frames),
           '-c:v', 'libx264', '-preset', 'medium', '-crf', str(crf), '-pix_fmt', 'yuv420p',
           '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', f'{duration:.6f}', str(out)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode or not out.is_file():
        sys.exit(f'ffmpeg 失败：{r.stderr.strip()[-400:]}')
    return verify(out, duration, fps, frames, len(segs))


def verify(out, duration, fps, frames, count):
    got = subprocess.run(['ffprobe', '-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries',
                          'stream=nb_read_packets', '-of', 'csv=p=0', str(out)], capture_output=True, text=True)
    nframes = int((got.stdout.strip().splitlines() or ['0'])[0] or 0)
    streams = probe(out)
    dur = {s['codec_type']: float(s.get('duration') or 0) for s in streams}
    tolerance = 1.5 / fps
    problems = []
    if abs(nframes - frames) > 1:
        problems.append(f'画面 {nframes} 帧，计划 {frames} 帧')
    if abs(dur.get('video', 0) - duration) > tolerance:
        problems.append(f'画面 {dur.get("video", 0):.3f} 秒，计划 {duration:.3f} 秒')
    if abs(dur.get('audio', 0) - duration) > 0.05:
        problems.append(f'声音 {dur.get("audio", 0):.3f} 秒，计划 {duration:.3f} 秒')
    if problems:
        sys.exit(f'{out} 和计划对不上（文件留着当证据）：' + '；'.join(problems))
    return f'{out}：{count} 段，{duration:.2f} 秒，{nframes} 帧 @ {fps} fps，画面声音时长一致'


def captions(job, out=None):
    edit, segs = segments_of(job)
    cut_ids = set(load(job / 'cut-selection.json').get('cutWordIds', []))
    result = []
    for cue in load(job / 'transcript.json').get('cues', []):
        for word in cue.get('words', []):
            if word.get('isGap') or word['id'] in cut_ids or not str(word.get('text', '')).strip():
                continue
            start, end = float(word['start']), float(word['end'])
            best, overlap = None, 0.0
            for seg in segs:
                o = min(end, seg['sourceEnd']) - max(start, seg['sourceStart'])
                if o > overlap:
                    best, overlap = seg, o
            if best is None:  # 词整个落在剪掉的范围里，不出字幕
                continue
            to_cut = lambda t: best['timelineStart'] + min(max(t, best['sourceStart']), best['sourceEnd']) - best['sourceStart']
            s, e = to_cut(start), to_cut(end)
            result.append({'text': word['text'] + word.get('punctuation', ''), 'startMs': round(s * 1000),
                           'endMs': round(e * 1000), 'timestampMs': round((s + e) / 2 * 1000), 'confidence': None})
    result.sort(key=lambda c: c['startMs'])
    out = Path(out) if out else job / 'captions.json'
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    return f'{out}：{len(result)} 个词，粗剪片 {edit.get("duration", 0):.2f} 秒'


# ---------- plan：按 cuts.json 自动建粗剪任务（boss 模式，不经人工复核） ----------

HOLE_MIN = 0.02  # words.json 没覆盖、又短于这个的缝隙算进前一项，不单独当“没转出字的声音”


def r3(t):
    return round(float(t) + 0.0, 3)


def param_ms(cuts, key, default):
    value = cuts.get(key, default)
    if value is None:
        return default / 1000
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        sys.exit(f'cuts.json 的 {key} 要写非负的毫秒数，现在是 {value!r}')
    return value / 1000


def cut_set(items, by_id, cuts):
    """cutWordIds 和 cutSpans 合成要删的编号集合；编号不认识、区间写反都直接报错，免得删错了还以为删对了。"""
    out, unknown = set(), []
    for wid in cuts.get('cutWordIds') or []:
        (out.add if wid in by_id else unknown.append)(wid)
    for span in cuts.get('cutSpans') or []:
        a, b = span.get('from'), span.get('to')
        missing = [x for x in (a, b) if x not in by_id]
        if missing:
            unknown += missing
            continue
        i, j = by_id[a], by_id[b]
        if i > j:
            sys.exit(f'cuts.json 的 cutSpans：{a} 在 {b} 后面，from 要写靠前的那个')
        out.update(items[k]['id'] for k in range(i, j + 1))
    if unknown:
        sys.exit('cuts.json 里这些编号 words.json 里没有：' + '、'.join(map(str, unknown[:20])))
    return out


def corrections_of(by_id, items, cuts):
    fixes = {}
    for fix in cuts.get('corrections') or []:
        wid = fix.get('wordId')
        if wid not in by_id:
            sys.exit(f'cuts.json 的 corrections：{wid!r} 不在 words.json 里')
        if items[by_id[wid]].get('isGap'):
            sys.exit(f'cuts.json 的 corrections：{wid} 是停顿项，不能改字')
        if not isinstance(fix.get('text'), str):
            sys.exit(f'cuts.json 的 corrections：{wid} 要给 text（字符串，可以是空串）')
        fixes[wid] = fix
    return fixes


def plan_cut(words, cuts, duration):
    """纯计算，不读写文件。返回保留区间、删掉的区间、删词编号、统计和删后全文。规则见文件头。"""
    if not isinstance(words, list):
        sys.exit('words.json 要是逐词列表（teardown.py 的产物）')
    if not isinstance(cuts, dict):
        sys.exit('cuts.json 要是一个 JSON 对象')
    max_pause = param_ms(cuts, 'maxPauseMs', MAX_PAUSE_MS)
    edge = param_ms(cuts, 'edgePadMs', EDGE_PAD_MS)
    tighten = cuts.get('tighten', True)
    if not isinstance(tighten, bool):
        sys.exit(f'cuts.json 的 tighten 只能写 true 或 false，现在是 {tighten!r}')
    if not tighten:  # 剪好的片子：停顿、片头片尾一律不动
        max_pause = edge = float('inf')
    items = sorted((w for w in words if isinstance(w, dict) and w.get('id')),
                   key=lambda w: (float(w['start']), float(w['end'])))
    by_id = {w['id']: i for i, w in enumerate(items)}
    cut = cut_set(items, by_id, cuts)
    fixes = corrections_of(by_id, items, cuts)

    # 时间轴切成连续的块：K 保留的词、C 删掉的项、G 停顿、H 没转出字的声音
    pieces, cursor = [], 0.0
    for w in items:
        s, e = max(0.0, float(w['start'])), min(duration, float(w['end']))
        s = max(s, cursor)  # 和前一项重叠时以前一项为准
        if e - s <= EPS:
            continue
        if s - cursor > HOLE_MIN:
            pieces.append({'kind': 'H', 'start': cursor, 'end': s})
        elif pieces:
            pieces[-1]['end'] = s
        else:
            s = 0.0
        kind = 'C' if w['id'] in cut else 'G' if w.get('isGap') else 'K'
        pieces.append({'kind': kind, 'start': s, 'end': e, 'id': w['id']})
        cursor = e
    if duration - cursor > HOLE_MIN:
        pieces.append({'kind': 'H', 'start': cursor, 'end': duration})
    elif pieces:
        pieces[-1]['end'] = duration
    if not any(p['kind'] == 'K' for p in pieces):
        sys.exit('按 cuts.json 删完一个词都不剩了，检查 cutWordIds 和 cutSpans')

    # 没转出字的声音：往前往后跳过停顿和这类声音，碰到的都是保留的词才留（不收紧时片头片尾的也留）
    seen, left = None, []
    for p in pieces:
        left.append(seen)
        if p['kind'] in 'KC':
            seen = p['kind']
    seen, right = None, [None] * len(pieces)
    for i in range(len(pieces) - 1, -1, -1):
        right[i] = seen
        if pieces[i]['kind'] in 'KC':
            seen = pieces[i]['kind']
    def kept_side(side):
        return side == 'K' or (side is None and not tighten)
    for i, p in enumerate(pieces):
        p['keep'] = p['kind'] == 'K' or (p['kind'] == 'H' and kept_side(left[i]) and kept_side(right[i]))

    kept_at = [i for i, p in enumerate(pieces) if p['kind'] == 'K']
    first, last = kept_at[0], kept_at[-1]
    keeps, pauses = [], 0
    i = 0
    while i < len(pieces):
        p = pieces[i]
        if p['kind'] != 'G':
            if p['keep']:
                keeps.append((p['start'], p['end']))
            p['role'] = 'cut' if p['kind'] == 'C' else 'edge' if i < first or i > last else 'cut'
            i += 1
            continue
        j = i
        while j + 1 < len(pieces) and pieces[j + 1]['kind'] == 'G':
            j += 1
        a, b = pieces[i]['start'], pieces[j]['end']
        before = i > 0 and pieces[i - 1]['keep']
        after = j + 1 < len(pieces) and pieces[j + 1]['keep']
        role = 'edge' if i < first or j > last else 'pause' if before and after else 'cut'
        if before and after:
            if b - a > max_pause + MIN_CUT:  # 句中长停顿：从中间剪，前后各留一半
                keeps += [(a, a + max_pause / 2), (b - max_pause / 2, b)]
                pauses += 1
            else:
                keeps.append((a, b))
        elif before:  # 后面是删掉的内容或片尾
            keeps.append((a, a + min(edge, b - a)))
        elif after:  # 前面是删掉的内容或片头
            keeps.append((b - min(edge, b - a), b))
        for k in range(i, j + 1):
            pieces[k]['role'] = role
        i = j + 1

    merged = []
    for a, b in sorted((r3(a), r3(b)) for a, b in keeps):
        if b - a <= EPS:
            continue
        if merged and a <= merged[-1][1] + EPS:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    removed, cursor = [], 0.0
    for a, b in merged:
        if a - cursor > EPS:
            removed.append((r3(cursor), a))
        cursor = b
    if r3(duration) - cursor > EPS:
        removed.append((cursor, r3(duration)))

    def overlap(a, b, spans):
        return sum(max(0.0, min(b, y) - max(a, x)) for x, y in spans)
    overlaps = lambda w: overlap(float(w['start']), float(w['end']), removed) > EPS
    ids = [w['id'] for w in items if w['id'] in cut or (w.get('isGap') and overlaps(w))]
    kept_total = sum(b - a for a, b in merged)
    gone = {'cut': 0.0, 'pause': 0.0, 'edge': 0.0}
    for p in pieces:
        gone[p['role']] += overlap(p['start'], p['end'], removed)
    holes = [p for p in pieces if p['kind'] == 'H' and p['keep']]
    stats = {
        'sourceDuration': r3(duration), 'duration': r3(kept_total), 'segments': len(merged),
        'cutWords': sum(1 for w in items if w['id'] in cut and not w.get('isGap')),
        'cutSeconds': r3(gone['cut']), 'pauses': pauses, 'pauseSeconds': r3(gone['pause']),
        'edgeSeconds': r3(gone['edge']), 'removedSeconds': r3(duration - kept_total),
        'keptSounds': len(holes), 'keptSoundSeconds': r3(sum(p['end'] - p['start'] for p in holes)),
    }

    # 删后全文：两个保留的词之间有删掉的东西就标 ‖，方便按播放顺序读一遍
    parts, cut_between, started = [], False, False
    for p in pieces:
        if p['kind'] == 'C':
            cut_between = True
        elif p['kind'] == 'K':
            w = items[by_id[p['id']]]
            fix = fixes.get(p['id'], {})
            text = fix.get('text', w.get('text', '')) + fix.get('punctuation', w.get('punctuation', ''))
            if started and cut_between:
                parts.append(' ‖ ')
            parts.append(text)
            started, cut_between = True, False
    return {'items': items, 'fixes': fixes, 'keeps': [tuple(k) for k in merged], 'removed': removed,
            'cutWordIds': ids, 'stats': stats, 'text': ''.join(parts)}


def transcript_of(items, fixes):
    """transcript.json：cues → words，格式同成峰剪辑；句末标点后、停顿后的词另起一条 cue。改字只改 text 和标点。"""
    cues, current = [], []

    def flush():
        if current:
            cues.append({'id': f'cue-{len(cues) + 1:04d}', 'start': current[0]['start'], 'end': current[-1]['end'],
                         'words': list(current)})
            current.clear()
    for w in items:
        entry = {'id': w['id'], 'text': w.get('text', ''), 'start': float(w['start']), 'end': float(w['end']),
                 'isGap': bool(w.get('isGap'))}
        punct = w.get('punctuation')
        fix = fixes.get(w['id'])
        if fix:
            entry['text'] = fix['text']
            punct = fix.get('punctuation', punct)
        if punct:
            entry['punctuation'] = punct
        if not entry['isGap'] and current and current[-1]['isGap']:
            flush()
        current.append(entry)
        if not entry['isGap'] and set(punct or '') & SENTENCE_END:
            flush()
    flush()
    return {'schemaVersion': 1, 'cues': cues}


def media_duration(path):
    """原片可剪的长度：画面和声音都有时取短的那条，免得最后一段画面或声音不够长。"""
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration',
                          '-of', 'json', str(path)], capture_output=True, text=True)
    if out.returncode:
        sys.exit(f'ffprobe 读不了 {path}：{out.stderr.strip()[-200:]}')
    data = json.loads(out.stdout or '{}')
    streams = data.get('streams', [])
    if not any(s.get('codec_type') == 'video' for s in streams):
        sys.exit(f'{path} 里没有画面；粗剪要视频原片')
    if not any(s.get('codec_type') == 'audio' for s in streams):
        sys.exit(f'{path} 里没有声音；口播粗剪要带声音的原片')
    fmt = float(data.get('format', {}).get('duration') or 0)
    lengths = [float(s['duration']) for s in streams
               if s.get('codec_type') in ('video', 'audio') and float(s.get('duration') or 0) > 0]
    return min(lengths) if lengths else fmt


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


def posix_rel(target, base):
    return Path(os.path.relpath(Path(target).resolve(), Path(base).resolve())).as_posix()


def plan(job, video, words_path, cuts_path=None, duration=None):
    """写 project.json、transcript.json、cut-selection.json、edit-list.json；duration 给了就不用 ffprobe（测试用）。"""
    job, video = Path(job), Path(video)
    cuts_path = Path(cuts_path) if cuts_path else job / 'cuts.json'
    if not video.is_file():
        sys.exit(f'找不到原片 {video}')
    if not cuts_path.is_file():
        sys.exit(f'找不到删词决定 {cuts_path}；没有要删的也写一个 {{"cutWordIds": []}}')
    if duration is None:
        if not shutil.which('ffprobe'):
            sys.exit('缺少 ffprobe（brew install ffmpeg）')
        duration = media_duration(video)
    cuts = load(cuts_path)
    result = plan_cut(load(words_path), cuts, float(duration))
    job.mkdir(parents=True, exist_ok=True)
    if cuts_path.resolve() != (job / 'cuts.json').resolve():
        shutil.copyfile(cuts_path, job / 'cuts.json')  # 删词决定和任务放在一起，日后能查为什么这么剪
    stamp = datetime.now(TZ).isoformat(timespec='seconds')
    source = posix_rel(video, job)
    old = job / 'project.json'
    created = (load(old).get('createdAt') if old.is_file() else None) or stamp
    write_json(job / 'project.json', {
        'schemaVersion': 1, 'jobId': job.resolve().name, 'title': job.resolve().name, 'status': 'auto_cut',
        'inputVideo': source, 'source': {'path': source, 'duration': r3(duration)},
        'generator': 'talking_cut.py plan', 'createdAt': created, 'updatedAt': stamp,
        'artifacts': {'words': posix_rel(words_path, job), 'cuts': 'cuts.json', 'transcript': 'transcript.json',
                      'cutSelection': 'cut-selection.json', 'editList': 'edit-list.json'}})
    write_json(job / 'transcript.json', transcript_of(result['items'], result['fixes']))
    write_json(job / 'cut-selection.json', {
        'schemaVersion': 3, 'cutWordIds': result['cutWordIds'],
        'cutRanges': [{'start': a, 'end': b} for a, b in result['removed']],
        'reasons': cuts.get('reasons') or [], 'cutSpans': cuts.get('cutSpans') or [],
        'params': {'maxPauseMs': round(param_ms(cuts, 'maxPauseMs', MAX_PAUSE_MS) * 1000),
                   'edgePadMs': round(param_ms(cuts, 'edgePadMs', EDGE_PAD_MS) * 1000),
                   'tighten': cuts.get('tighten', True)},
        'generator': 'talking_cut.py plan', 'updatedAt': stamp})
    segments, timeline = [], 0.0
    for n, (a, b) in enumerate(result['keeps'], 1):
        segments.append({'id': f'a-roll-{n:04d}', 'source': source, 'sourceStart': a, 'sourceEnd': b,
                         'timelineStart': r3(timeline), 'trackId': 'a-roll', 'playbackRate': 1})
        timeline += b - a
    st = result['stats']
    write_json(job / 'edit-list.json', {'schemaVersion': 1, 'projectId': job.resolve().name,
                                        'sourceDuration': st['sourceDuration'], 'mode': 'auto-cut',
                                        'duration': st['duration'], 'segments': segments})
    stale = [p.name for p in (job / 'a-roll.mp4', job / 'captions.json') if p.is_file()]
    lines = [f'{job}：原片 {st["sourceDuration"]:.2f} 秒 → 粗剪 {st["duration"]:.2f} 秒，{st["segments"]} 段',
             f'删词 {st["cutWords"]} 个，连同前后多余的静音去掉 {st["cutSeconds"]:.2f} 秒；'
             f'压停顿 {st["pauses"]} 处，去掉 {st["pauseSeconds"]:.2f} 秒；片头片尾去掉 {st["edgeSeconds"]:.2f} 秒',
             f'句中没转出字的声音（呼吸、咳嗽或漏转的字）保留 {st["keptSounds"]} 处，共 {st["keptSoundSeconds"]:.2f} 秒',
             '删后全文（‖ 是剪掉内容的地方，按播放顺序读一遍，读不通就改 cuts.json 重跑）：', result['text']]
    if stale:
        lines.append(f'{"、".join(stale)} 是上一次的，已过期：接着重跑 render 和 captions')
    return '\n'.join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description='口播粗剪：建粗剪任务、出粗剪片和字幕')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('plan', help='按 words.json 和 cuts.json 建粗剪任务（不经人工复核）')
    p.add_argument('job', help='任务目录，快速模式用 data/media/CNT-XXXX/edit/cut')
    p.add_argument('--video', required=True, help='原片')
    p.add_argument('--words', required=True, help='teardown.py 出的 words.json')
    p.add_argument('--cuts', help='删词决定，默认 <任务目录>/cuts.json')
    p = sub.add_parser('render', help='出粗剪片（不带字幕和画面层）')
    p.add_argument('job', help='任务目录（plan 建的）')
    p.add_argument('--out', required=True, help='输出 mp4')
    p.add_argument('--fps', type=float, help='输出帧率，默认跟原片')
    p = sub.add_parser('captions', help='出对齐粗剪片的 Caption[]')
    p.add_argument('job', help='任务目录（plan 建的）')
    p.add_argument('--out', help='默认 <任务目录>/captions.json')
    a = ap.parse_args(argv)
    job = Path(a.job)
    if a.cmd == 'plan':
        print(plan(job, a.video, a.words, a.cuts))
    elif a.cmd == 'render':
        print(render(job, a.out, a.fps))
    else:
        print(captions(job, a.out))


if __name__ == '__main__':
    main()
