#!/usr/bin/env python3
"""Makes the vocabulary a recogniser gets, by a rule and not by hand:

    python3 vocabulary.py PROJECT [--commit C] [--limit N] > vocabulary.txt

One term a line, the most important first, since a model drops the end of a
list that is too long. It uses only the project: the person's own list, the
project's name, its branches, its agents, its crates, and then the names in its
committed cards and the packages it depends on, by the number of files that hold
them. A name is what stands in code marks, or words that are capitalised
inside a sentence, or a word that has capitals or digits within it, or that no dictionary knows.

It never reads the recording script or a transcript, so that the bench does not
hand a model the answers.
"""
import argparse
import collections
import json
import re
import subprocess
import tomllib
from pathlib import Path

PERSON = ["HyperMarkDown", "TabHub", "HQL"]  # the example in TAB-0012

p = argparse.ArgumentParser()
p.add_argument("project", type=Path)
p.add_argument("--commit", default="HEAD")
p.add_argument("--limit", type=int, default=200)
a = p.parse_args()


def git(*args):
    return subprocess.run(["git", "-C", a.project, *args], capture_output=True, text=True, check=True).stdout


known = {w.strip().lower() for w in open("/usr/share/dict/words")}


def ordinary(word):
    """Whether the dictionary has the word, or what it is built from."""
    w = word.lower()
    seen, todo = set(), [w]
    while todo:
        s = todo.pop()
        if s in seen or len(s) < 2:
            continue
        seen.add(s)
        if s in known:
            return True
        for end, others in {"s": [""], "es": [""], "ies": ["y"], "ied": ["y"], "ed": ["", "e"], "ing": ["", "e"],
                            "er": ["", "e"], "est": ["", "e"], "ier": ["y"], "iest": ["y"], "ly": [""], "able": ["", "e"], "ation": ["", "e"], "ise": ["ize"],
                            "isation": ["ize"], "ising": ["ize"], "ised": ["ize"], "ises": ["ize"], "our": ["or"]}.items():
            if s.endswith(end) and len(s) - len(end) > 2:
                todo += [s[:-len(end)] + o for o in others]
        if re.search(r"(.)\1(ed|ing|er)$", s):
            todo.append(re.sub(r"(.)\1(ed|ing|er)$", r"\1", s))
        for start in ("un", "re", "non", "multi", "sub", "pre"):
            if s.startswith(start) and len(s) - len(start) > 2:
                todo.append(s[len(start):])
    return False


def named(span):
    """What stands in code marks, if it is a name a person would say."""
    span = span.strip()
    if not re.fullmatch(r"[A-Za-z@][\w@./-]*( [a-z]+)?", span) or not 3 <= len(span) <= 30:
        return None
    parts = [x for x in re.split(r"[^A-Za-z]+", span) if x]
    # A path is said by its last name; a plain word in code marks is a plain word.
    if span.count("/") > 1 or span.endswith("/"):
        return None
    if any(len(x) < 2 for x in parts):
        return None
    return None if parts == [span] and ordinary(span) and not re.search(r"[a-z][A-Z]", span) else span


files = git("ls-tree", "-r", "--name-only", a.commit).split("\n")
count, plain = collections.Counter(), collections.Counter()
for name in files:
    text = None
    if name.startswith("doc/") and name.endswith(".hmd"):
        text = re.sub(r"```.*?```|\A---.*?^---$", " ", git("show", f"{a.commit}:{name}"), flags=re.S | re.M)
        found = {n for s in re.findall(r"`([^`\n]+)`", text) if (n := named(s))}
        text = re.sub(r"`[^`]*`|\]\([^)]*\)|\[\[[^\]|]*\|?|https?:\S+", " ", text)
        inside = r"(?<=[a-z,] )"  # a capital here is a name, not the start of a sentence
        found |= set(re.findall(inside + r"[A-Z][a-z]+(?: [A-Z][a-z]+){1,2}\b", text))
        found |= set(re.findall(inside + r"[A-Z][a-z]{2,}\b(?! [A-Z])", text))
        plain.update(set(re.findall(r"\b[a-z]{3,}\b", text)))
        found |= set(re.findall(r"\b[A-Za-z]*[a-z][A-Z][A-Za-z]*\b|\b[A-Z]{3,}\b", text))
        found = {w for w in found if not (w.isupper() and ordinary(w))}
        found |= {w for w in re.findall(r"\b[a-z]{4,}\b", text) if not ordinary(w)}
        count.update(found)
    elif name.endswith("Cargo.toml"):
        manifest = tomllib.loads(git("show", f"{a.commit}:{name}"))
        count.update({d for k in ("dependencies", "dev-dependencies") for d in manifest.get(k, {})})
    elif name.endswith("package.json"):
        manifest = json.loads(git("show", f"{a.commit}:{name}"))
        count.update({d for k in ("dependencies", "devDependencies") for d in manifest.get(k, {}) if "/" not in d})

terms = [*PERSON, a.project.resolve().name.split("-")[0].capitalize()]
terms += git("branch", "--format=%(refname:short)").split()
for roster in sorted(a.project.glob("doc/discussion/*/index.hmd"))[-1:]:
    terms += re.findall(r"^\| \*\*(\w+)\*\* \| agent", roster.read_text(), re.M)
terms += sorted({f.split("/")[1] for f in files if f.startswith("crates/") and f.count("/") > 1})
# A word that is mostly written small is no name, wherever it has a capital once.
terms += [t for t, n in sorted(count.items(), key=lambda x: (-x[1], x[0].lower()))
          if not (t.istitle() and " " not in t and plain[t.lower()] >= n)]
seen = set()
print("\n".join([t for t in terms if not (t.lower() in seen or seen.add(t.lower()))][:a.limit]))
