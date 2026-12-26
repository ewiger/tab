#!/usr/bin/env python3
"""Whether a setting holds a model back: python3 settings_check.py [FOLDER]

Runs each model over the read texts, with other time
stamps, cut at pauses, and with either vocabulary, and counts the wrong words.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

import bench
from normalise import compare, normalise

folder = Path(sys.argv[1]) if len(sys.argv) > 1 else bench.HERE.parents[2] / "voice-recordings"
clips = [(w, w.with_suffix(".reference.txt")) for w in sorted(folder.glob("*.wav"))]
clips = [(w, r.read_text()) for w, r in clips if r.exists() and w.stem[0] != "t" and len(normalise(r.read_text())) > 3]
with tempfile.TemporaryDirectory() as tmp:
    wavs = [Path(tmp) / w.name for w, _ in clips]
    for (w, _), out in zip(clips, wavs):
        subprocess.run(["ffmpeg", "-v", "error", "-i", w, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", out], check=True)
    for model, (_, takes) in bench.MODELS.items():
        for vocabulary in (None, "vocabulary-first.txt", "vocabulary.txt")[:3 if takes else 1]:
            for stamps, longest in (("none", None), ("segment", None), ("none", 30), ("none", 15)):
                if stamps == "segment" and model != "whisper-large-v3":
                    continue  # the others do not step by a window, and Qwen has no time stamps
                bench.TIMESTAMPS[model] = stamps
                run = bench.transcribe(model, wavs, "en", vocabulary and bench.HERE / vocabulary, longest)
                wrong = [compare(ref, text)[0] for (_, ref), text in zip(clips, run["texts"])]
                print(f"{model:22} {vocabulary or '':21} timestamps {stamps:8} pieces {longest or 'no':3} {sum(wrong):3}  {wrong}", flush=True)
