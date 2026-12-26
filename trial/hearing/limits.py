#!/usr/bin/env python3
"""What the models do at the edges of a dictation, on audio made here:

    python3 limits.py

Silence and faint noise, for which nothing should be written, and one person
reading on for about one, two and five minutes, without repeating anything, whole
and cut at pauses.
"""
import re
import subprocess
import tempfile
from pathlib import Path

from bench import HERE, MODELS, transcribe
from normalise import compare

PROSE = HERE.parents[1] / "doc/proposals/TAB-0012/index.hmd"


def prose():
    text = PROSE.read_text().split("## Specification")[1]
    text = re.sub(r"```.*?```|^\|.*?$|^#+ .*?$", "", text, flags=re.S | re.M)
    text = re.sub(r"\[([^]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[*`]|^- ", "", text, flags=re.M)
    sentences = re.split(r"(?<=[.?!])\s+", " ".join(text.split()))
    # `say` stops speaking at a "<name>", and reads "[[" as a command.
    return [s for s in sentences if not re.search(r"[<>\[\]]", s)]


def main():
    with tempfile.TemporaryDirectory() as tmp:
        tmp, clips = Path(tmp), {}
        for name, source in {"silence, 5 s": "anullsrc=r=16000:cl=mono", "faint noise, 5 s": "anoisesrc=r=16000:a=0.01:c=pink:s=1"}.items():
            wav = tmp / f"{len(clips)}.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", source, "-t", "5", "-c:a", "pcm_s16le", wav], check=True)
            clips[name] = (wav, None)
        for minutes, words in ((1, 165), (2, 330), (5, 825)):
            text = []
            for sentence in prose():
                text.append(sentence)
                if len(" ".join(text).split()) >= words:
                    break
            wav = tmp / f"{len(clips)}.wav"
            (tmp / "text").write_text(" ".join(text))
            subprocess.run(["say", "-v", "Daniel", "-f", tmp / "text", "-o", wav, "--data-format=LEI16@16000"], check=True)
            seconds = (wav.stat().st_size - 44) / 32000
            clips[f"reading, {seconds:.0f} s"] = (wav, " ".join(text))
        for model, (_, takes) in MODELS.items():
            for vocabulary in (None, HERE / "vocabulary.txt")[:1 + takes]:
                for longest in (None, 30):
                    print(f"\n{model}{' + vocabulary' if vocabulary else ''}{f', in pieces of {longest} s' if longest else ''}")
                    run = transcribe(model, [w for w, _ in clips.values()], "en", vocabulary, longest)
                    for (name, (_, ref)), text, ms in zip(clips.items(), run["texts"], run["ms"]):
                        if ref:
                            wrong, total = compare(ref, text)
                            print(f"  {name}: {100 * wrong / total:.1f} % wrong, {ms / 1000:.1f} s")
                        elif not longest:
                            print(f"  {name}: {text[:80]!r}{' and more' if len(text) > 80 else ''}, {ms / 1000:.1f} s", flush=True)


if __name__ == "__main__":
    main()
