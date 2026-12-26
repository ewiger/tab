#!/usr/bin/env python3
"""Words while speaking, with a model that writes only finished audio:

    python3 live.py [--step SECONDS] [--window SECONDS] [FOLDER]

Each recording is given to Cohere as it would arrive: every `step` seconds the
whole of what has been said so far, again. With a window, what is older than it
is cut off at a pause and kept as it was written, and only the newest piece is
written again. It needs no reference text, only the recordings. It shows how
long a step takes, how much of the time the graphics hardware works, how often a
word on the screen changes, and how long after it was said a word appears.
"""
import argparse
import array
import difflib
import json
import re
import statistics
import subprocess
import tempfile
import wave
from pathlib import Path

import bench
from normalise import compare

RATE = 16000
MODEL = "cohere-transcribe-2.0"

p = argparse.ArgumentParser()
p.add_argument("folder", type=Path, nargs="?", default=bench.HERE.parents[2] / "voice-recordings")
p.add_argument("--step", type=float, default=1.0)
p.add_argument("--window", type=float, help="write only about the last so many seconds again")
p.add_argument("--join", type=int, default=1, help="say this many recordings after one another, as one")
a = p.parse_args()


def words(file):
    """The words of the whole recording, with the second each one ends at."""
    out = subprocess.run([bench.CLI, "-m", bench.HERE / "models" / bench.MODELS[MODEL][0], "-l", "en", "--timestamps", "word", file],
                         capture_output=True, text=True).stdout
    return [(w, float(end)) for end, w in re.findall(r"^  \[ *[\d.]+ -> +([\d.]+)\] (\S+)$", out.split("words:")[1], re.M)]


def run(files):
    with tempfile.NamedTemporaryFile("w", suffix=".list") as listing:
        listing.write("".join(f"{f}\n" for f in [files[0], *files]))
        listing.flush()
        out = subprocess.run(["/usr/bin/time", "-l", bench.CLI, "-m", bench.HERE / "models" / bench.MODELS[MODEL][0], "-l", "en",
                              "--timestamps", "none", "--batch", listing.name, "--batch-jsonl"], capture_output=True, text=True)
    results = [json.loads(x) for x in out.stdout.splitlines() if '"file"' in x][1:]
    if len(results) != len(files):
        raise SystemExit(out.stderr[-2000:])
    times = out.stderr.split(" real")[1].split()
    return results, float(times[0]) + float(times[2])


def save(path, audio):
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, RATE, 0, "NONE", ""))
        w.writeframes(audio.tobytes())
    return path


def quietest(audio, start, end):
    step = RATE // 10
    return min(range(start, end - step, step), key=lambda i: sum(x * x for x in audio[i:i + step])) + step // 2



with tempfile.TemporaryDirectory() as tmp:
    tmp, clips = Path(tmp), []
    wavs = [w for w in sorted(a.folder.glob("*.wav")) if w.stem[0] != "c"]
    for k in range(0, len(wavs), a.join):
        audio = array.array("h")
        for w in wavs[k:k + a.join]:
            raw = subprocess.run(["ffmpeg", "-v", "error", "-i", w, "-ar", str(RATE), "-ac", "1", "-f", "s16le", "-"],
                                 capture_output=True, check=True).stdout
            audio.frombytes(raw)
        clips.append(audio)
    files, steps = [], []  # for each clip, its steps: (end, kept files, newest file)
    for n, audio in enumerate(clips):
        start, kept, mine = 0, [], []
        ends = [int(RATE * a.step * k) for k in range(1, int(len(audio) / RATE / a.step) + 1)]
        if ends[-1] < len(audio):
            ends.append(len(audio))
        for end in ends:
            if a.window and end - start > a.window * RATE:
                # Never cut in the newest two seconds: a pause may still come.
                cut = quietest(audio, start + int(a.window * RATE / 2), end - 2 * RATE)
                files.append(save(tmp / f"{n}-{len(files)}.wav", audio[start:cut]))
                kept = [*kept, len(files) - 1]
                start = cut
            files.append(save(tmp / f"{n}-{len(files)}.wav", audio[start:end]))
            mine.append((end, kept, len(files) - 1))
        steps.append(mine)
    whole = [save(tmp / f"whole-{n}.wav", audio) for n, audio in enumerate(clips)]
    results, cpu = run(files)
    final = [words(w) for w in whole]
    ms = [r["mel_ms"] + r["encode_ms"] + r["decode_ms"] for r in results]
    total = sum(len(c) for c in clips) / RATE

    shown = {}  # how many of the newest words are held back: the figures
    for back in (0, 1, 2, 3):
        changed_steps = changed = far = displayed = all_steps = 0
        wrong = words = 0
        for mine, last in zip(steps, final):
            before = []
            for k, (end, kept, newest) in enumerate(mine):
                now = " ".join(results[i]["text"].strip() for i in [*kept, newest]).split()
                if back and k < len(mine) - 1:
                    now = now[:-back]
                # Capitals and punctuation may change unseen; words may not.
                plain = lambda ws: [w.lower().strip(".,?!:;\"'") for w in ws]
                gone = [i for op, i1, i2, _, _ in difflib.SequenceMatcher(None, plain(before), plain(now), autojunk=False).get_opcodes()
                        if op in ("replace", "delete") for i in range(i1, i2)]
                changed += len(gone)
                far += sum(len(before) - i > 5 for i in gone)
                changed_steps += bool(gone)
                displayed += max(0, len(now) - len(before))
                all_steps += 1
                before = now
            w, t = compare(" ".join(w for w, _ in last), " ".join(before))
            wrong, words = wrong + w, words + t
        shown[back] = (changed_steps, all_steps, changed, far, displayed, wrong, words)

    delays = {0: [], 1: [], 2: [], 3: []}
    for mine, last in zip(steps, final):
        for back in delays:
            for n, word in enumerate(last):
                for end, kept, newest in mine:
                    have = sum(len(results[i]["text"].split()) for i in [*kept, newest])
                    if end >= mine[-1][0] or have - back > n:
                        delays[back].append(end / RATE + ms[newest] / 1000 - word[1])
                        break
    print(f"{len(clips)} recordings, {total:.0f} s, longest {max(map(len, clips)) / RATE:.0f} s; every {a.step} s; "
          + (f"window {a.window} s" if a.window else "all of it each time"))
    newest = sorted(ms[s[2]] for mine in steps for s in mine)
    print(f"a step takes {statistics.median(newest):.0f} ms in the middle, {newest[int(.95 * len(newest))]:.0f} ms at 95 %, {newest[-1]:.0f} ms at most")
    print(f"the graphics hardware works {sum(ms) / 10 / total:.0f} % of the time, the processor {100 * cpu / total:.0f} % of one core with loading")
    for back, (cs, al, ch, fa, di, wr, wo) in shown.items():
        d = sorted(delays[back])
        late = f"a word appears {statistics.median(d):.1f} s after it was said, {d[int(.95 * len(d))]:.1f} s at 95 %" if d else "no word times"
        print(f"  newest {back} words held back: at {100 * cs / al:.0f} % of the steps a shown word changes, {100 * ch / di:.0f} changed for 100 shown, {100 * fa / di:.0f} of them more than five words back; {late}; "
              f"the last text differs from the whole recording's in {wr} of {wo} words")
