#!/usr/bin/env python3
"""Puts the project's names right in a finished text, after any model.

    python3 correct.py score  PROJECT      on the kept texts of the bench
    python3 correct.py harm   PROJECT FILE...   on ordinary English

Two steps. **Same letters**: the words heard, written together, have the letters
of a name, as "hyper mark down" or "tab hub". **Near**: they differ in a few
letters, and at least one of the words is in no dictionary. The names come from
vocabulary.py, so from the project alone. A name that people say as ordinary words
is not put in: one word such as Frank or Plan, words with a short one among them
such as "to do" for todo, and words joined by a sign, such as "Rust version" for
rust-version, unless they name a branch or a crate.
"""
import collections
import json
import re
import subprocess
import sys
from pathlib import Path

from normalise import SPOKEN, compare, name_counts, term_counts

HERE = Path(__file__).resolve().parent
KNOWN = {w.strip().lower() for w in open("/usr/share/dict/words")}
WORD = re.compile(r"[A-Za-z0-9]+")
letters = lambda s: "".join(WORD.findall(s)).lower()


def known(word):
    w = word.lower()
    return w.isdigit() or any(s in KNOWN for s in (w, w.removesuffix("s"), w.removesuffix("ed"), w.removesuffix("d"),
                              w.removesuffix("ing"), w.removesuffix("es"), w.removesuffix("ing") + "e"))


def names(project, commit="HEAD"):
    out = subprocess.run([sys.executable, HERE / "vocabulary.py", project, "--commit", commit, "--limit", "100000"],
                         capture_output=True, text=True, check=True).stdout.splitlines()
    git = lambda *a: subprocess.run(["git", "-C", project, *a], capture_output=True, text=True, check=True).stdout.split()
    own = {*git("branch", "--format=%(refname:short)"), *(f.split("/")[1] for f in git("ls-tree", "-r", "--name-only", commit, "crates/"))}
    keep = {}
    for name in out:
        words = WORD.findall(name)
        if len(words) == 1 and known(words[0]) and not re.search(r"[a-z][A-Z]", name):
            continue
        w = letters(name)
        if len(words) == 1 and any(known(w[:i]) and known(w[i:]) and min(i, len(w) - i) <= 2 for i in range(2, len(w) - 1)):
            continue
        if len(words) > 1 and all(map(known, words)) and re.search(r"[^\w ]|_", name) and name not in own:
            continue
        keep.setdefault(letters(name), name)
    return keep


def distance(a, b, most):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        last, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (x != y))
        if min(row) > most:
            return most + 1
    return row[-1]


def correct(text, keep, near=0.0, changes=None):
    """The text with the names put right. `near` is the share of a name's
    letters that may differ, 0 for none."""
    found = list(WORD.finditer(text))
    out, at, i = [], 0, 0
    longest = max((len(WORD.findall(n)) for n in keep.values()), default=1) + 3
    while i < len(found):
        for n in range(min(longest, len(found) - i), 0, -1):
            part = found[i:i + n]
            # Not over the end of a sentence or a comma.
            if any(not re.fullmatch(r" |[-/._]", text[a.end():b.start()]) for a, b in zip(part, part[1:])):
                continue
            words = [m[0].lower() for m in part]
            if words[0] in SPOKEN or words[-1] in SPOKEN:
                continue
            heard = "".join(w for w in words if w not in SPOKEN)
            name = keep.get(heard)
            if name is None and near and len(heard) >= 5 and not all(known(w) for w in words):
                best = min(((distance(heard, k, int(near * len(k))), k) for k in keep
                            if len(k) >= 5 and abs(len(k) - len(heard)) <= int(near * len(k))), default=None)
                if best and best[0] <= int(near * len(best[1])):
                    name = keep[best[1]]
            if name is None:
                continue
            old = text[part[0].start():part[-1].end()]
            if old != name and changes is not None:
                changes[(old, name)] += 1
            out += [text[at:part[0].start()], name]
            at = part[-1].end()
            i += n
            break
        else:
            i += 1
    return "".join(out) + text[at:]


STEPS = [("nothing", None), ("same letters", 0.0), ("near, 1/8", 1 / 8), ("near, 1/5", 1 / 5), ("near, 1/4", 1 / 4), ("near, 1/3", 1 / 3)]


def main():
    keep = names(sys.argv[2], "177b08f")
    print(f"{len(keep)} names")
    if sys.argv[1] == "score":
        read = lambda f: [t.strip() for t in (HERE / f).read_text().splitlines() if t.strip() and t[0] != "#"]
        terms, exact = read("terms.txt"), read("names.txt")
        clips = [c for c in json.loads((HERE / "out/yy/texts.json").read_text()) if c["clip"][0] == "r"]  # the free talks have no confirmed text
        for engine in clips[0]["engines"]:
            print(engine)
            for title, near in STEPS:
                seen = collections.Counter()
                pairs = [(c["reference"], c["engines"][engine] if near is None else correct(c["engines"][engine], keep, near, seen)) for c in clips]
                wrong = sum(compare(*p)[0] for p in pairs)
                t = [sum(x) for x in zip(*(term_counts(*p, terms) for p in pairs))]
                n = [sum(x) for x in zip(*(name_counts(*p, exact) for p in pairs))]
                print(f"  {title:13} wrong words {wrong:3}, terms wrong {t[0]:2} of {t[1]}, invented {t[2]}, names exact {n[0]:2} of {n[2]}, changes {sum(seen.values())}")
    else:
        for file in sys.argv[3:]:
            text = " ".join(Path(file).read_text(errors="replace").split())
            count = len(WORD.findall(text))
            print(f"{Path(file).name}: {count} words")
            for title, near in STEPS[1:]:
                seen = collections.Counter()
                correct(text, keep, near, seen)
                case = sum(n for (a, b), n in seen.items() if a.lower() == b.lower())
                print(f"  {title:13} {1e4 * sum(seen.values()) / count:5.1f} changes in 10,000 words, {1e4 * case / count:.1f} of them only capitals; most: "
                      + ", ".join(f"{a} -> {b} ({n})" for (a, b), n in [x for x in seen.most_common() if x[0][0].lower() != x[0][1].lower()][:9]))


if __name__ == "__main__":
    main()
