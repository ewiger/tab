#!/usr/bin/env python3
"""Runs every model over a folder of recordings and counts the mistakes.

    python3 bench.py                      Yy's recordings
    python3 bench.py FOLDER --out DIR     another folder

A folder holds NAME.wav with NAME.reference.txt, what was said, and it may hold
NAME.claude-code.txt, what Claude Code wrote for the same speech. One model is in
memory at a time. How a text is prepared before counting is in normalise.py.

It needs ffmpeg, the models, and transcribe.cpp 0.6.0. To make them again, here:

    ./fetch-models.sh
    git clone --branch v0.6.0 --depth 1 \\
        https://github.com/handy-computer/transcribe.cpp vendor/transcribe.cpp
    cmake -S vendor/transcribe.cpp -B vendor/transcribe.cpp/build -DCMAKE_BUILD_TYPE=Release
    cmake --build vendor/transcribe.cpp/build --target transcribe-cli -j 8
"""
import argparse
import array
import itertools
import json
import random
import re
import subprocess
import tempfile
import time
import wave
from pathlib import Path

from normalise import compare, name_counts, normalise, term_counts

HERE = Path(__file__).resolve().parent
CLI = HERE / "vendor/transcribe.cpp/build/bin/transcribe-cli"
MODELS = {  # name: (file, takes a vocabulary)
    "qwen3-asr-1.7b": ("Qwen3-ASR-1.7B-Q8_0.gguf", True),
    "cohere-transcribe-2.0": ("cohere-transcribe-2.0-Q8_0.gguf", False),
    "parakeet-tdt-0.6b-v3": ("parakeet-tdt-0.6b-v3-Q8_0.gguf", True),
    "whisper-large-v3": ("whisper-large-v3-Q8_0.gguf", True),
}


def cut(wav, folder, longest):
    """Cuts a 16 kHz mono file at the quietest tenth of a second in the last
    third of each piece, so that no piece is longer than `longest` seconds."""
    with wave.open(str(wav)) as w:
        params, audio = w.getparams(), array.array("h", w.readframes(w.getnframes()))
    out, step = [], 1600
    while audio:
        end = len(audio)
        if end > longest * 16000:
            starts = range(longest * 16000 * 2 // 3, longest * 16000 - step + 1, step)
            end = min(starts, key=lambda i: sum(x * x for x in audio[i:i + step])) + step // 2
        out.append(Path(folder) / f"{Path(wav).stem}-{len(out)}.wav")
        with wave.open(str(out[-1]), "wb") as w:
            w.setparams(params)
            w.writeframes(audio[:end].tobytes())
        audio = audio[end:]
    return out


# With no timestamps Whisper steps on by a whole window of 30 s and loses the words
# at its end. With them it goes on from the last whole segment.
TIMESTAMPS = {"whisper-large-v3": "segment"}


def transcribe(model, wavs, language, vocabulary, longest=None):
    """The texts of the files in order, with the speed and the memory."""
    if longest:
        with tempfile.TemporaryDirectory() as tmp:
            pieces = [cut(w, tmp, longest) for w in wavs]
            run = transcribe(model, [p for ps in pieces for p in ps], language, vocabulary)
        texts, ms = iter(run["texts"]), iter(run["ms"])
        run["texts"] = [" ".join(next(texts) for _ in ps).strip() for ps in pieces]
        run["ms"] = [sum(next(ms) for _ in ps) for ps in pieces]
        run["first_ms"] = run["ms"][0]
        return run
    file = HERE / "models" / MODELS[model][0]
    with tempfile.TemporaryDirectory() as tmp:
        # The first file runs twice: the first time also warms the model up, and
        # is reported as such.
        listing = Path(tmp) / "files"
        listing.write_text("".join(f"{w}\n" for w in [wavs[0], *wavs]))
        cmd = ["/usr/bin/time", "-l", CLI, "-m", file, "-l", language, "--timestamps", TIMESTAMPS.get(model, "none"),
               "--batch", listing, "--batch-jsonl"]
        if vocabulary:
            cmd += ["--vocabulary-file", vocabulary]
        run = subprocess.run(cmd, capture_output=True, text=True)
    lines = [json.loads(line) for line in run.stdout.splitlines() if line.startswith("{")]
    results = [x for x in lines if "file" in x]
    if run.returncode or len(results) != len(wavs) + 1 or any("text" not in x for x in results):
        raise SystemExit(f"{model} failed:\n{run.stdout[-1500:]}\n{run.stderr[-3000:]}")
    ms = lambda x: x["mel_ms"] + x["encode_ms"] + x["decode_ms"]
    peak = int(re.search(r"(\d+)\s+peak memory footprint", run.stderr)[1])
    warnings = [x for x in run.stderr.splitlines()
                if re.search(r"warn", x, re.I) and re.search(r"vocab|prompt|term|drop|skip|trunc", x, re.I)]
    return {
        "texts": [x["text"].strip() for x in results[1:]],
        "ms": [ms(x) for x in results[1:]],
        "load_ms": next(x["load_ms"] for x in lines if "load_ms" in x),
        "first_ms": ms(results[0]),
        # The weights are mapped from the file and are not in the footprint.
        "memory": peak + file.stat().st_size,
        "warnings": sorted(set(warnings)),
    }


def rate(counts, picks=None):
    picks = picks or range(len(counts))
    return 100 * sum(counts[i][0] for i in picks) / max(1, sum(counts[i][1] for i in picks))


def interval(counts, base=None):
    """The middle 95 % when the recordings are drawn again with replacement:
    of the rate, or of the difference to another engine on the same ones."""
    r = random.Random(0)
    draws = []
    for _ in range(2000):
        picks = [r.randrange(len(counts)) for _ in counts]
        draws.append(rate(counts, picks) - (rate(base, picks) if base else 0))
    draws.sort()
    return draws[50], draws[1949]


def chance(counts, base):
    """How often a gap at least this large comes up when the two engines are
    swapped within each recording, in every possible way."""
    gaps = [a[0] - b[0] for a, b in zip(counts, base)]
    if len(gaps) > 16:
        r = random.Random(0)
        signs = [[r.choice((1, -1)) for _ in gaps] for _ in range(20000)]
    else:
        signs = list(itertools.product((1, -1), repeat=len(gaps)))
    return 100 * sum(abs(sum(s * g for s, g in zip(row, gaps))) >= abs(sum(gaps)) for row in signs) / len(signs)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("folder", type=Path, nargs="?", default=HERE.parents[2] / "voice-recordings")
    p.add_argument("--out", type=Path, default=HERE / "out")
    p.add_argument("--language", default="en")
    p.add_argument("--models", nargs="+", choices=MODELS, default=list(MODELS))
    p.add_argument("--vocabulary", type=Path, default=HERE / "vocabulary.txt")
    p.add_argument("--terms", type=Path, default=HERE / "terms.txt")
    p.add_argument("--names", type=Path, default=HERE / "names.txt")
    p.add_argument("--draft", nargs="*", default=["t1", "t2", "t3"], metavar="NAME",
                   help="recordings whose reference nobody has confirmed, counted in a table of their own")
    p.add_argument("--pieces", type=int, metavar="SECONDS",
                   help="cut each recording at a pause into pieces no longer than this")
    p.add_argument("--note", help="what these recordings are, printed over the result")
    a = p.parse_args()

    terms = [t.strip() for t in a.terms.read_text().splitlines() if t.strip() and t[0] != "#"]
    names = [t.strip() for t in a.names.read_text().splitlines() if t.strip() and t[0] != "#"]
    clips, skipped = [], []
    for wav in sorted(a.folder.resolve().glob("*.wav")):
        ref = wav.with_suffix(".reference.txt")
        if ref.exists() and normalise(ref.read_text()):
            clips.append((wav, ref.read_text().strip()))
        else:
            skipped.append(wav.stem)
    if not clips:
        raise SystemExit(f"no recordings with a reference text in {a.folder}")
    a.out.mkdir(parents=True, exist_ok=True)

    runs = {}
    with tempfile.TemporaryDirectory() as tmp:
        wavs = []
        for wav, _ in clips:
            wavs.append(Path(tmp) / wav.name)
            subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-ar", "16000", "-ac", "1",
                            "-c:a", "pcm_s16le", wavs[-1]], check=True)
        seconds = [(w.stat().st_size - 44) / 32000 for w in wavs]
        for model in a.models:
            for vocabulary in [None, a.vocabulary] if MODELS[model][1] else [None]:
                name = model + (" + vocabulary" if vocabulary else "")
                print(f"{time.strftime('%T')} {name}", flush=True)
                runs[name] = transcribe(model, wavs, a.language, vocabulary, a.pieces)
    heard = [w.with_suffix(".claude-code.txt") for w, _ in clips]
    if any(f.exists() for f in heard):
        runs["claude-code"] = {"texts": [f.read_text().strip() if f.exists() else None for f in heard]}

    # A clip of one to three words is a command: it is listed, not averaged.
    draft = [i for i, (w, _) in enumerate(clips) if w.stem in a.draft]
    long = [i for i, (_, ref) in enumerate(clips) if len(normalise(ref)) > 3 and i not in draft]
    short = [i for i in range(len(clips)) if i not in long + draft]
    # Every engine is counted on the same clips, those Claude Code has too.
    cc = runs.get("claude-code", {}).get("texts")
    both = [i for i in long if cc and cc[i]]
    if cc and not both:
        del runs["claude-code"]
    out = [f"# Hearing bench, {time.strftime('%F %H:%M')}", ""]
    if a.pieces:
        out += [f"Cut at pauses into pieces of at most {a.pieces} s.", ""]
    if a.note:
        out += [f"**{a.note}**", ""]

    def table(title, picks):
        if not picks:
            return
        words = sum(len(normalise(clips[i][1])) for i in picks)
        out.extend([f"## {title}", "",
                    f"{len(picks)} recordings, {sum(seconds[i] for i in picks):.0f} s, {words} words.", "",
                    "| Engine | Wrong words, % | 95 % interval | In each recording | Own terms wrong | Terms invented | Names exact, and but for capitals |"
                    + (f" Against {'Claude Code' if picks is both else 'the best'}, points | Chance of such a gap with no difference, % |"),
                    "|" + " --- |" * 9])
        scores = {}
        for name, run in runs.items():
            if name == "claude-code" and not all(run["texts"][i] for i in picks):
                continue
            scores[name] = [compare(clips[i][1], run["texts"][i]) for i in picks]
        for name, counts in scores.items():
            t = [term_counts(clips[i][1], runs[name]["texts"][i], terms) for i in picks]
            wrong, total, invented = (sum(x[k] for x in t) for k in range(3))
            lo, hi = interval(counts)
            exact, near, said = (sum(x) for x in zip(*(name_counts(clips[i][1], runs[name]["texts"][i], names) for i in picks)))
            row = (f"| {name} | {rate(counts):.1f} | {lo:.1f} to {hi:.1f} | {' '.join(str(c[0]) for c in counts)} | "
                   f"{wrong} of {total} | {invented} | {exact} and {near} of {said} |")
            base = "claude-code" if picks is both else min(scores, key=lambda n: rate(scores[n]))
            if name == base:
                row += " | |"
            else:
                dlo, dhi = interval(counts, scores[base])
                row += f" {rate(counts) - rate(scores[base]):+.1f} ({dlo:+.1f} to {dhi:+.1f}) | {chance(counts, scores[base]):.0f} |"
            out.append(row)
        out.append("")

    if both != long:
        table("All recordings", long)
    table("DRAFT references, not confirmed: no evidence for the choice", draft)
    table("Compared with Claude Code" if both else "", both)
    out += ["## Speed and memory", "",
            "| Engine | Seconds of speech per second | Slowest recording | Loading | Memory |",
            "| --- | --- | --- | --- | --- |"]
    for name, run in runs.items():
        if "ms" in run:
            k = max(range(len(clips)), key=lambda i: run["ms"][i])
            out.append(f"| {name} | {1000 * sum(seconds) / sum(run['ms']):.0f} | {run['ms'][k] / 1000:.1f} s for {seconds[k]:.0f} s |"
                       f" {(run['load_ms']) / 1000:.1f} s, and {(run['first_ms'] - run['ms'][0]) / 1000:.1f} s more on the first run | {run['memory'] / 1e9:.1f} GB |")
    out += ["", "Memory is the most the process used, plus the model file, which is mapped.", ""]
    if short:
        out += ["## Short commands, as written", "", "| Engine | " + " | ".join(clips[i][1] for i in short) + " |",
                "| --- |" + " --- |" * len(short)]
        for name, run in runs.items():
            out.append(f"| {name} | " + " | ".join((run["texts"][i] or "—").replace("|", "/") for i in short) + " |")
        out.append("")
    warnings = sorted({f"{n}: {w}" for n, r in runs.items() for w in r.get("warnings", [])})
    if skipped:
        out += ["Left out, with no reference text: " + ", ".join(skipped) + ".", ""]
    if warnings:
        out += ["Warnings:", "", *[f"- {w}" for w in warnings], ""]
    report = "\n".join(out)
    (a.out / "report.md").write_text(report)
    detail = [{"clip": w.stem, "seconds": seconds[i], "reference": ref,
               "engines": {n: r["texts"][i] for n, r in runs.items()}} for i, (w, ref) in enumerate(clips)]
    (a.out / "texts.json").write_text(json.dumps(detail, indent=1, ensure_ascii=False))
    print("\n" + report)
    print(f"The report and every text: {a.out}")


if __name__ == "__main__":
    main()
