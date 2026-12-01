#!/usr/bin/env python3
"""对标视频拆解的证据准备：元数据、转写、切镜点、抽帧和联系表。项目里所有转写都走这里。

只依赖标准库、ffmpeg/ffprobe；转写用 whisper-cli（whisper.cpp），模型默认取
data/media/whisper-models/ 下的 ggml-*.bin。脚本只整理证据，不做判断；
转写未经人工校对，切镜点是画面差异检测结果，都要在拆解时复核。

转写产物：transcript.srt（whisper 分段）、transcript.json（whisper 原始输出，含 token 时间）、
words.json（逐词，时间是相对源文件开头的秒数）。words.json 每项
{id, text, start, end, punctuation?, startMs, endMs, timestampMs, confidence}；静音另记停顿项
{id, text: "", start, end, isGap: true, …}，每项不超过 1 秒（同成峰剪辑云端转写，它的停顿压缩只认这些项，
而且会把停顿项全部剪掉）。所以停顿只取音频静音检测（ffmpeg silencedetect），不取 whisper 的 token
偏移：偏移常把字算成零长度、把说话的地方算成停顿。词的时间用 whisper 的 DTW 时间戳（要关 flash attention），
只把词铺在说话的区段里。整份可直接给成峰剪辑 project create --transcript；给 @remotion/captions
当 Caption 用时先滤掉 isGap 项。

用法：
  python3 .agents/skills/video-teardown/scripts/teardown.py 视频.mp4 --out data/media/CNT-0001/teardown/ref-01
  python3 .agents/skills/video-teardown/scripts/teardown.py 视频.mp4 --out ... --start 3 --end 12 --interval 0.25
  python3 .agents/skills/video-teardown/scripts/teardown.py 口播.m4a --out ... --transcribe-only
"""

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
MODEL_DIR = ROOT / "data" / "media" / "whisper-models"
ZH_PROMPT = "以下是普通话的句子，使用简体中文。"
GAP = 6
WEAK_FLOOR = 0.08
CLAUSE_PUNCT = set("，,。？?！!；;：:…")
CLAUSE_GAP_MS = 600
WORD_PUNCT = CLAUSE_PUNCT | set("、.\"'“”‘’《》「」『』（）()—")
# 英文、数字被 whisper 切成几段（Chat、GPT；3、.、5）时拼回一个词；字符集同成峰剪辑的分词
ASCII_WORD = re.compile(r"[A-Za-z0-9+.#_-]")
GAP_MIN, GAP_CHUNK = 0.1, 1.0  # 停顿项：超过 0.1 秒才记，每项不超过 1 秒，同成峰剪辑云端转写
SILENCE_DB, SILENCE_MIN = -35, 0.12  # silencedetect 默认阈值和最短静音
SILENCE_PAD = 0.04  # 每段静音两侧各让给说话 0.04 秒，留住字尾和起音
EDGE_SNAP = 0.05  # 静音离片段头尾不到 0.05 秒就算到头尾
WORD_MIN = 0.04  # 每个词至少这么长
DTW_LAG = 0.12  # DTW 时间比实际起音晚约 0.15 秒，词与词的分界放在下一个词的 DTW 时间前 0.12 秒
# 模型文件名 → whisper-cli -dtw 预设；长的写在前面，先匹配 large-v3-turbo 再匹配 large-v3
DTW_PRESETS = (("large-v3-turbo", "large.v3.turbo"), ("large-v3", "large.v3"), ("large-v2", "large.v2"),
               ("large-v1", "large.v1"), ("medium.en", "medium.en"), ("medium", "medium"),
               ("small.en", "small.en"), ("small", "small"), ("base.en", "base.en"), ("base", "base"),
               ("tiny.en", "tiny.en"), ("tiny", "tiny"))
SKIPPED = 3  # --transcribe-only 因缺 whisper-cli 或模型没转写时的退出码


def run(cmd):
    return subprocess.run([str(c) for c in cmd], capture_output=True, text=True)


def need(tool):
    if not shutil.which(tool):
        sys.exit(f"缺少 {tool}。macOS 可用 brew install ffmpeg whisper-cpp 安装。")


def fmt(t):
    m, s = divmod(max(t, 0.0), 60)
    return f"{int(m):02d}:{s:04.1f}"


def probe(path):
    r = run(["ffprobe", "-v", "error", "-show_entries",
             "format=duration:stream=codec_type,width,height,avg_frame_rate",
             "-of", "json", path])
    if r.returncode:
        sys.exit(f"ffprobe 读取失败：{r.stderr.strip()}")
    data = json.loads(r.stdout)
    video = next((s for s in data["streams"] if s.get("codec_type") == "video"), None) or {}
    num, _, den = video.get("avg_frame_rate", "0/1").partition("/")
    fps = round(float(num) / float(den), 3) if den and float(den) else None
    return {
        "duration": float(data["format"]["duration"]),
        "width": video.get("width"),
        "height": video.get("height"),
        "fps": fps,
        "has_video": bool(video),
        "has_audio": any(s.get("codec_type") == "audio" for s in data["streams"]),
    }


def detect_changes(video, threshold, start, end):
    """整片解码计算画面差异分，返回 (切镜, 弱变化候选)，均为 [(时间, 分数)]。

    超过阈值记为切镜；口播跳剪、渐变或滑动转场、快速动效常低于阈值，
    取 WEAK_FLOOR 以上分数最高的 10 个列为弱变化候选，只供复核。
    """
    floor = min(WEAK_FLOOR, threshold)
    r = run(["ffmpeg", "-hide_banner", "-nostats", "-i", video, "-an", "-vf",
             f"scale=320:-2,select='gt(scene,{floor})',metadata=print:key=lavfi.scene_score",
             "-f", "null", "-"])
    points, pending = [], None
    for line in r.stderr.splitlines():
        m = re.search(r"pts_time:([\d.]+)", line)
        if m:
            pending = float(m.group(1))
            continue
        m = re.search(r"lavfi\.scene_score=([\d.]+)", line)
        if m and pending is not None:
            if start < pending < end:
                points.append((round(pending, 3), round(float(m.group(1)), 3)))
            pending = None
    cuts = [p for p in points if p[1] > threshold]
    weak = sorted(sorted((p for p in points if p[1] <= threshold), key=lambda p: -p[1])[:10])
    return cuts, weak


def sample_times(start, end, interval, cuts, fps):
    """等间隔采样加每个切镜后的首帧；离切镜太近的等间隔帧去掉。"""
    lead = 2 / fps if fps else 0.08
    cut_times = [round(min(c + lead, end - 0.05), 3) for c, _ in cuts]
    near = min(0.25, interval / 3)
    grid, t = [], start
    while t < end - 0.05:
        if all(abs(t - c) > near for c in cut_times):
            grid.append(round(t, 3))
        t += interval
    marks = [(t, False) for t in grid] + [(t, True) for t in cut_times]
    return sorted(set(marks))


def grab(video, t, path, width, is_cut):
    vf = f"scale={width}:-2"
    if is_cut:
        vf += ",drawbox=x=0:y=0:w=iw:h=ih:color=red:t=8"
    r = run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", video,
             "-frames:v", "1", "-vf", vf, "-q:v", "3", "-y", path])
    return r.returncode == 0 and path.exists()


def frame_size(path):
    r = run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height",
             "-of", "json", path])
    s = json.loads(r.stdout)["streams"][0]
    return s["width"], s["height"]


def make_sheet(paths, out, cols, cw, ch):
    if len(paths) == 1:
        shutil.copyfile(paths[0], out)
        return True
    args = []
    for p in paths:
        args += ["-i", p]
    pads = "".join(f"[{i}:v]" for i in range(len(paths)))
    layout = "|".join(f"{(i % cols) * (cw + GAP)}_{(i // cols) * (ch + GAP)}"
                      for i in range(len(paths)))
    r = run(["ffmpeg", "-v", "error", *args, "-filter_complex",
             f"{pads}xstack=inputs={len(paths)}:layout={layout}:fill=white",
             "-frames:v", "1", "-q:v", "3", "-y", out])
    return r.returncode == 0


def find_model(explicit):
    if explicit:
        return Path(explicit)
    env = os.environ.get("TEARDOWN_WHISPER_MODEL")
    if env:
        return Path(env)
    models = sorted(MODEL_DIR.glob("ggml-*.bin"))
    return models[0] if models else None


def dtw_preset(model):
    """按模型文件名找 -dtw 预设，认不出返回 None（这时不用 DTW，词时间退回 token 偏移）。"""
    name = Path(model).name.lower()
    name = name[5:] if name.startswith("ggml-") else name
    return next((preset for key, preset in DTW_PRESETS if name.startswith(key)), None)


def detect_silence(wav, span, db, min_seconds):
    """ffmpeg silencedetect，返回相对 wav 开头的 [(起, 止)]；失败返回 None。"""
    r = run(["ffmpeg", "-hide_banner", "-nostats", "-i", wav, "-af",
             f"silencedetect=n={db}dB:d={min_seconds}", "-f", "null", "-"])
    if r.returncode:
        return None
    spans, begin = [], None
    for line in r.stderr.splitlines():
        m = re.search(r"silence_(start|end): (-?[\d.]+)", line)
        if not m:
            continue
        t = max(0.0, float(m.group(2)))
        if m.group(1) == "start":
            begin = t
        elif begin is not None:
            spans.append((begin, min(t, span)))
            begin = None
    if begin is not None:
        spans.append((begin, span))
    return spans


def transcribe(video, out, start, end, model, lang, prompt, silence_db=SILENCE_DB):
    """返回 (段落列表, 说明, 是否因缺工具跳过)。段落时间已换算回原片时间，逐词写进 words.json。"""
    for name in ("transcript.srt", "transcript.json", "words.json"):
        (out / name).unlink(missing_ok=True)  # 这次没转成时不留上一次的结果
    if not shutil.which("whisper-cli"):
        return None, "未找到 whisper-cli，跳过转写", True
    if not model or not model.exists():
        return None, f"未找到 whisper 模型（查找目录 {MODEL_DIR}），跳过转写", True
    wav = out / "audio-16k.wav"
    r = run(["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
             "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", wav])
    if r.returncode:
        return None, f"音频提取失败：{r.stderr.strip()[-200:]}", False
    cmd = ["whisper-cli", "-m", model, "-l", lang, "-f", wav,
           "-ojf", "-osrt", "-of", out / "transcript", "-np"]
    if prompt:
        cmd += ["--prompt", prompt]
    preset = dtw_preset(model)
    r = run(cmd + ["-nfa", "-dtw", preset] if preset else cmd)
    if r.returncode and preset:  # 这版 whisper-cli 不支持 DTW 时退回普通转写
        preset, r = None, run(cmd)
    silence = detect_silence(wav, end - start, silence_db, SILENCE_MIN)
    wav.unlink(missing_ok=True)
    raw = out / "transcript.json"
    if r.returncode or not raw.exists():
        return None, f"whisper-cli 失败：{r.stderr.strip()[-300:]}", False
    # 中文常被切成半个字的 token，先按原始字节保留，拼成分句、逐词后再解码
    data = json.loads(raw.read_bytes().decode("utf-8", "surrogateescape"))
    quiet = None if silence is None else [(start + a, start + b) for a, b in silence]
    entries = words(data, start, end, quiet)
    (out / "words.json").write_text(json.dumps(entries, ensure_ascii=False, indent=1), encoding="utf-8")
    spoken = sum(1 for w in entries if not w.get("isGap"))
    timing = "词时间用 DTW" if preset else "模型不在 DTW 预设里，词时间用 token 偏移"
    pauses = ("静音检测失败，没有停顿项" if silence is None else
              f"停顿项来自音频静音检测（{silence_db} dB、至少 {SILENCE_MIN} 秒，两侧各让出 {SILENCE_PAD} 秒）")
    return (clauses(data, start),
            f"whisper-cli，模型 {model.name}，语言 {lang}，按标点和停顿分句；逐词 {spoken} 个见 words.json，"
            f"{timing}，{pauses}；未人工校对",
            False)


def clauses(data, start):
    """把 whisper 的 token 时间拼成分句：遇到标点或超过 CLAUSE_GAP_MS 的停顿就断开。"""
    segs, buf = [], []

    def flush():
        if buf:
            text = "".join(t["text"] for t in buf)
            text = text.encode("utf-8", "surrogateescape").decode("utf-8", "replace").strip()
            if text.strip("".join(CLAUSE_PUNCT) + " "):
                segs.append({"from": round(start + buf[0]["offsets"]["from"] / 1000, 2),
                             "to": round(start + buf[-1]["offsets"]["to"] / 1000, 2),
                             "text": text})
            buf.clear()

    for seg in data.get("transcription", []):
        for tok in seg.get("tokens", []):
            text = tok.get("text", "")
            if text.startswith("[_"):
                continue
            if buf and tok["offsets"]["from"] - buf[-1]["offsets"]["to"] > CLAUSE_GAP_MS:
                flush()
            buf.append(tok)
            if text.strip() and text.strip()[-1] in CLAUSE_PUNCT:
                flush()
        flush()
    return segs


def words(data, start, end=None, silences=None):
    """把 whisper 的 token 整理成逐词列表，时间换算回原片秒数；静音记成停顿项。

    跳过 [_BEG_]、[_TT_…] 这类特殊 token；半个字的 token 和后面的拼到能解码为止；
    只有标点的 token 记到前一个词的 punctuation；英文、数字的分段按 ASCII_WORD 拼回一个词；
    多字 token（如“你是”）保持原样。

    时间：silences 是静音区间（原片秒数，来自 silencedetect）。每段静音两侧各让出 SILENCE_PAD，
    剩下超过 GAP_MIN 的记停顿项；其余是说话区段。词的锚点是首个 token 的 DTW 时间（没有就用偏移），
    强制不倒退；锚点落在哪个说话区段就归哪段，落在静音里归下一段（DTW 比起音晚）。区段内首词从区段头开始、
    末词到区段尾，相邻两词的分界在后一词锚点前 DTW_LAG，每词至少 WORD_MIN，区段太短就平分。
    没分到词的说话区段不出任何项。没有 silences（检测失败或没给）时不出停顿项，词铺满整段。
    停顿项 isGap 为真、text 为空，做字幕时跳过。
    """
    out, pending = [], None

    def add(text, toks):
        body = text.strip()
        if not body:
            return
        prev = out[-1] if out else None
        if (prev and not prev["tail"] and not text[:1].isspace()
                and ASCII_WORD.match(body[0]) and ASCII_WORD.match(prev["text"][-1])):
            prev["text"] += body
            prev["toks"] += toks
            return
        if all(c in WORD_PUNCT for c in body):
            if prev:
                prev["tail"] += body
            return
        out.append({"text": body, "tail": "", "toks": toks})

    for seg in data.get("transcription", []):
        for tok in seg.get("tokens", []):
            if tok.get("text", "").startswith("[_"):
                continue
            pending = pending + [tok] if pending else [tok]
            raw = "".join(t.get("text", "") for t in pending).encode("utf-8", "surrogateescape")
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                continue
            add(text, pending)
            pending = None
    if pending:
        add("".join(t.get("text", "") for t in pending).encode("utf-8", "surrogateescape").decode("utf-8", "replace"),
            pending)

    start = float(start)
    items, floor = [], start
    for w in out:
        text = w["text"].rstrip("".join(WORD_PUNCT))
        if not text:
            continue
        first = w["toks"][0]
        dtw = first.get("t_dtw", -1)
        dtw = start + dtw / 100 if isinstance(dtw, (int, float)) and dtw >= 0 else None  # t_dtw 单位是 10 毫秒
        anchor = max(floor, dtw if dtw is not None else start + first["offsets"]["from"] / 1000)
        floor = anchor
        probs = [t["p"] for t in w["toks"] if isinstance(t.get("p"), (int, float))]
        items.append({"text": text, "punctuation": w["text"][len(text):] + w["tail"], "anchor": anchor,
                      "dtw": dtw, "confidence": round(min(probs), 3) if probs else None})
    if not items:
        return []

    finish = end if end is not None else start + max(t["offsets"]["to"] for w in out for t in w["toks"]) / 1000
    quiet = []
    for a, b in sorted(silences or []):
        a = start if a - start <= EDGE_SNAP else a + SILENCE_PAD
        b = finish if finish - b <= EDGE_SNAP else b - SILENCE_PAD
        a, b = round(max(a, start), 3), round(min(b, finish), 3)
        if round(b - a, 3) > GAP_MIN:  # 按毫秒比，免得浮点误差把 0.1 秒算成停顿
            quiet.append((a, b))
    regions, cursor = [], round(start, 3)
    for a, b in quiet:
        if a > cursor:
            regions.append((cursor, a))
        cursor = max(cursor, b)
    if cursor < finish:
        regions.append((cursor, round(finish, 3)))
    if not regions:  # 整段都检测成静音却转出了字：不出停顿项，什么都不让剪
        quiet, regions = [], [(round(start, 3), round(finish, 3))]

    groups, ri = [[] for _ in regions], 0
    for item in items:
        while ri < len(regions) - 1 and item["anchor"] >= regions[ri][1]:
            ri += 1
        groups[ri].append(item)

    result = []
    for (r0, r1), group in zip(regions, groups):
        k = len(group)
        if not k:
            continue
        if r1 - r0 < k * WORD_MIN:
            bounds = [r0 + (r1 - r0) * i / k for i in range(k + 1)]
        else:
            bounds = [r0]
            for i in range(1, k):
                lag = DTW_LAG if group[i]["dtw"] is not None else 0
                want = group[i]["anchor"] - lag
                bounds.append(min(max(want, bounds[-1] + WORD_MIN), r1 - (k - i) * WORD_MIN))
            bounds.append(r1)
        for item, a, b in zip(group, bounds, bounds[1:]):
            a, b = round(a, 3), round(b, 3)
            word = {"id": None, "text": item["text"], "start": a, "end": b}
            if item["punctuation"]:
                word["punctuation"] = item["punctuation"]
            stamp = item["dtw"] if item["dtw"] is not None else (a + b) / 2
            word.update({"startMs": round(a * 1000), "endMs": round(b * 1000),
                         "timestampMs": min(max(round(stamp * 1000), round(a * 1000)), round(b * 1000)),
                         "confidence": item["confidence"]})
            result.append(word)

    for a, b in quiet:
        cursor = a
        while cursor < b - 0.0005:
            nxt = round(min(cursor + GAP_CHUNK, b), 3)
            result.append({"id": None, "text": "", "start": cursor, "end": nxt, "isGap": True,
                           "startMs": round(cursor * 1000), "endMs": round(nxt * 1000),
                           "timestampMs": None, "confidence": None})
            cursor = nxt
    result.sort(key=lambda e: e["start"])
    # 词和停顿共用一个序号，w- 是词、g- 是停顿
    for n, entry in enumerate(result, 1):
        entry["id"] = f"{'g' if entry.get('isGap') else 'w'}-{n:06d}"
    return result


def text_at(segs, t):
    for s in segs or []:
        if s["from"] <= t < s["to"]:
            return s["text"]
    return ""


def stats(start, end, cuts, segs):
    bounds = [start] + [c for c, _ in cuts] + [end]
    shots = [b - a for a, b in zip(bounds, bounds[1:]) if b - a > 0]
    span = end - start
    result = {
        "shots": len(shots),
        "avg_shot": round(sum(shots) / len(shots), 2) if shots else None,
        "min_shot": round(min(shots), 2) if shots else None,
        "max_shot": round(max(shots), 2) if shots else None,
        "cuts_per_10s": round(len(cuts) / span * 10, 2) if span else None,
    }
    if segs:
        chars = sum(len(re.findall(r"[一-鿿A-Za-z0-9]", s["text"])) for s in segs)
        voiced = sum(s["to"] - s["from"] for s in segs)
        result.update({"speech_chars": chars, "speech_seconds": round(voiced, 1),
                       "chars_per_second": round(chars / voiced, 2) if voiced else None})
    return result


def write_markdown(out, info):
    m, st, segs = info["meta"], info["stats"], info["transcript"]
    lines = [
        f"# 拆解证据：{Path(info['source']).name}",
        "",
        f"生成 {info['generated_at']}，脚本 teardown.py。源文件 `{info['source']}`。"
        "本文件只整理证据：切镜点是画面差异检测，转写未经人工校对，拆解时逐条复核。",
        "",
        "## 基本信息",
        "",
        f"- 时长 {m['duration']:.1f} 秒，{m['width']}×{m['height']}，{m['fps']} fps，"
        f"{'有' if m['has_audio'] else '无'}音轨；本次范围 {fmt(info['start'])}–{fmt(info['end'])}。",
        f"- 切镜 {len(info['cuts'])} 处（阈值 {info['threshold']}），{st['shots']} 个镜头，"
        f"平均 {st['avg_shot']} 秒，最短 {st['min_shot']} 秒，最长 {st['max_shot']} 秒，"
        f"每 10 秒 {st['cuts_per_10s']} 次。",
    ]
    if "speech_chars" in st:
        lines.append(f"- 转写 {st['speech_chars']} 字，覆盖 {st['speech_seconds']} 秒，"
                     f"约 {st['chars_per_second']} 字/秒（按转写段估算，含段内停顿）。")
    lines.append(f"- 转写：{info['transcript_note']}。")
    lines += ["", "## 切镜点", "", "| # | 时间 | 画面差异分 | 距上一切镜 |", "| --- | --- | --- | --- |"]
    prev = info["start"]
    for i, (t, score) in enumerate(info["cuts"], 1):
        lines.append(f"| {i} | {fmt(t)} | {score} | {t - prev:.1f} 秒 |")
        prev = t
    if not info["cuts"]:
        lines.append("| - | 未检测到 | - | - |")
    lines += ["", "## 弱变化候选", "",
              f"差异分低于阈值、高于 {WEAK_FLOOR} 的最高 10 处，可能是口播跳剪、渐变或滑动转场、快速动效，"
              "也可能只是人物动作。未抽帧，需要时用 --start/--end 加小 --interval 精读。", ""]
    if info["weak_changes"]:
        lines.append("、".join(f"{fmt(t)}（{s}）" for t, s in info["weak_changes"]))
    else:
        lines.append("无。")
    lines += ["", "## 联系表", "",
              f"每张 {info['cols']} 列，按行从左到右排列；红框表示切镜后首帧。"
              "下表把格子位置对到时间和当时的转写。", ""]
    for sheet in info["sheets"]:
        lines += [f"### [{sheet['file']}]({sheet['file']})", "",
                  "| 位置 | 时间 | 切镜 | 当时转写 |", "| --- | --- | --- | --- |"]
        for i, f in enumerate(sheet["frames"]):
            row, col = divmod(i, info["cols"])
            lines.append(f"| {row + 1}-{col + 1} | {fmt(f['time'])} | {'切' if f['cut'] else ''} "
                         f"| {text_at(segs, f['time']).replace('|', '/')} |")
        lines.append("")
    lines += ["## 转写（未校对）", ""]
    if segs:
        lines += ["| 起 | 止 | 文本 |", "| --- | --- | --- |"]
        lines += [f"| {fmt(s['from'])} | {fmt(s['to'])} | {s['text'].replace('|', '/')} |" for s in segs]
    else:
        lines.append("无。原因见上方“转写”说明；需要时请用户提供字幕或文案。")
    (out / "evidence.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="对标视频拆解的证据准备")
    ap.add_argument("video")
    ap.add_argument("--out", required=True, help="输出目录，建议 data/media/CNT-XXXX/teardown/ref-NN")
    ap.add_argument("--start", type=float, default=0.0, help="起点秒数")
    ap.add_argument("--end", type=float, help="终点秒数，默认到片尾")
    ap.add_argument("--interval", type=float, help="等间隔采样秒数；默认按时长自动选")
    ap.add_argument("--threshold", type=float, default=0.3, help="切镜检测阈值 0–1，越小越敏感")
    ap.add_argument("--width", type=int, help="每格宽度像素")
    ap.add_argument("--cols", type=int, help="联系表列数")
    ap.add_argument("--rows", type=int, help="联系表行数")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--no-transcribe", action="store_true")
    mode.add_argument("--transcribe-only", action="store_true",
                      help="只转写（音频文件也行）：写 transcript.srt/json 和 words.json，不切镜不抽帧；"
                           f"缺 whisper-cli 或模型时退出码 {SKIPPED}")
    ap.add_argument("--model", help="whisper.cpp 模型路径")
    ap.add_argument("--lang", default="zh")
    ap.add_argument("--prompt", help="转写提示词；中文默认要求简体")
    ap.add_argument("--silence-db", type=float, default=SILENCE_DB,
                    help=f"停顿检测的静音阈值 dB，默认 {SILENCE_DB}；底噪大时调高（如 -30）")
    ap.add_argument("--force", action="store_true", help="覆盖输出目录里已有的 frames/ 和 sheets/")
    a = ap.parse_args()

    need("ffmpeg")
    need("ffprobe")
    video = Path(a.video).expanduser().resolve()
    if not video.exists():
        sys.exit(f"找不到文件：{video}")
    out = Path(a.out).expanduser().resolve()
    meta = probe(video)
    start = max(0.0, a.start)
    end = min(a.end or meta["duration"], meta["duration"])
    if end <= start:
        sys.exit("终点必须大于起点")
    prompt = a.prompt if a.prompt is not None else (ZH_PROMPT if a.lang == "zh" else None)

    if a.transcribe_only:
        if not meta["has_audio"]:
            sys.exit("文件里没有音轨。")
        out.mkdir(parents=True, exist_ok=True)
        segs, note, missing = transcribe(video, out, start, end, find_model(a.model), a.lang, prompt, a.silence_db)
        if segs is None:
            print(note, file=sys.stderr)
            sys.exit(SKIPPED if missing else 1)
        print(f"完成：{out / 'words.json'}（{len(segs)} 句，转写：{note}）")
        return

    if not meta["has_video"]:
        sys.exit("文件里没有视频流；只要转写请加 --transcribe-only。")
    frames_dir, sheets_dir = out / "frames", out / "sheets"
    if (frames_dir.exists() and any(frames_dir.iterdir())) and not a.force:
        sys.exit(f"{frames_dir} 已有内容；换一个 --out，或加 --force 覆盖 frames/ 和 sheets/")
    for d in (frames_dir, sheets_dir):
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True)
    span = end - start
    interval = a.interval or (1.0 if span <= 90 else 2.0 if span <= 300 else round(span / 150, 1))
    portrait = (meta["height"] or 0) >= (meta["width"] or 0)
    width = a.width or (270 if portrait else 384)
    cols = a.cols or (4 if portrait else 3)
    rows = a.rows or (3 if portrait else 4)

    print(f"[1/4] 检测切镜（{fmt(start)}–{fmt(end)}）…", file=sys.stderr)
    cuts, weak = detect_changes(video, a.threshold, start, end)

    times = sample_times(start, end, interval, cuts, meta["fps"])
    print(f"[2/4] 抽取 {len(times)} 帧（间隔 {interval} 秒 + 切镜首帧）…", file=sys.stderr)
    jobs = [(t, is_cut, frames_dir / f"{i:04d}_{t:07.2f}s{'_cut' if is_cut else ''}.jpg")
            for i, (t, is_cut) in enumerate(times, 1)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        ok = list(pool.map(lambda j: grab(video, j[0], j[2], width, j[1]), jobs))
    frames = [{"time": t, "cut": c, "file": str(p.relative_to(out))}
              for (t, c, p), good in zip(jobs, ok) if good]
    if not frames:
        sys.exit("没有抽到任何帧")

    print("[3/4] 拼联系表…", file=sys.stderr)
    cw, ch = frame_size(out / frames[0]["file"])
    per = cols * rows
    sheets = []
    for n, i in enumerate(range(0, len(frames), per), 1):
        chunk = frames[i:i + per]
        name = f"sheets/sheet-{n:02d}.jpg"
        if make_sheet([out / f["file"] for f in chunk], out / name, cols, cw, ch):
            sheets.append({"file": name, "frames": chunk})

    segs, note = None, "按参数跳过"
    if a.no_transcribe:
        pass
    elif not meta["has_audio"]:
        note = "无音轨"
    else:
        print("[4/4] 转写…", file=sys.stderr)
        segs, note, _ = transcribe(video, out, start, end, find_model(a.model), a.lang, prompt, a.silence_db)

    info = {
        "source": str(video), "generated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "meta": meta, "start": start, "end": end, "interval": interval, "threshold": a.threshold,
        "cols": cols, "cuts": cuts, "weak_changes": weak, "frames": frames, "sheets": sheets,
        "transcript": segs, "transcript_note": note, "stats": stats(start, end, cuts, segs),
    }
    (out / "evidence.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    write_markdown(out, info)
    print(f"完成：{out / 'evidence.md'}（{len(frames)} 帧，{len(sheets)} 张联系表，"
          f"{len(cuts)} 处切镜，转写：{note}）")


if __name__ == "__main__":
    main()
