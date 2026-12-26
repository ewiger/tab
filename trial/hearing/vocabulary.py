#!/usr/bin/env python3
"""Makes the vocabulary a recogniser gets, by a rule and not by hand:

    python3 vocabulary.py /path/to/project > vocabulary.txt

One term a line, the most important first, since a model drops the end of a
list that is too long: the person's own list, the project, its branch, its
agents, its crates, and then the words of its committed cards that are not in
the system's dictionary, by the number of cards that use them. It never reads
script.json, so the bench does not hand a model the answers.
"""
import collections
import re
import subprocess
import sys
from pathlib import Path

PERSON = ["HyperMarkDown", "TabHub", "HQL"]  # the example in TAB-0012
LIMIT = 60

project = Path(sys.argv[1])
git = lambda *a: subprocess.run(["git", "-C", project, *a], capture_output=True, text=True, check=True).stdout
known = {w.strip().lower() for w in open("/usr/share/dict/words")}


def ordinary(word):
    w = word.lower()
    stems = [w, w.removesuffix("s"), w.removesuffix("es"), w.removesuffix("ed"), w.removesuffix("d"),
             w.removesuffix("ing"), w.removesuffix("ing") + "e", re.sub(r"ies$|ied$", "y", w),
             re.sub(r"(.)\1(ed|ing)$", r"\1", w)]
    return any(s in known for s in stems)


terms = [*PERSON, project.resolve().name.split("-")[0].capitalize(), git("branch", "--show-current").strip()]
for roster in sorted(project.glob("doc/discussion/*/index.hmd"))[-1:]:
    terms += re.findall(r"^\| \*\*(\w+)\*\* \| agent", roster.read_text(), re.M)
terms += sorted(p.name for p in (project / "crates").iterdir() if p.is_dir())
cards = collections.Counter()
for name in git("ls-files", "doc").split():
    if name.endswith(".hmd") and (project / name).exists():
        text = re.sub(r"```.*?```|`[^`]*`|\]\([^)]*\)|\[\[[^\]|]*\|?|^---.*?^---", " ", (project / name).read_text(), flags=re.S | re.M)
        cards.update({w for w in re.findall(r"[A-Za-z][A-Za-z]{2,}", text) if not ordinary(w)})
for word, _ in cards.most_common():
    terms.append(word)
seen = set()
unique = [t for t in terms if not (t.lower() in seen or seen.add(t.lower()))]
print("\n".join(unique[:LIMIT]))
