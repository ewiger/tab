"""How a text is prepared before its words are counted, and the counting.

The same steps run on the reference and on what an engine wrote:

1. Case, punctuation and accents on letters are dropped.
2. `-`, `/`, `_`, `.` and `:` inside a name separate words, and the spoken
   "dot", "slash", "dash", "minus" and "underscore" are dropped: `settings.rs`
   and "settings dot rs" are equal.
3. Numbers become digits: "two" is 2, "four oh nine" and "four hundred and nine"
   are 409, "TAB-0012" and "tab twelve" are equal.
4. "um", "uh", "er", "erm", "hmm" and "mhm" are dropped.
5. Contractions are opened: "don't" is "do not", "it's" is "it is".
6. "-ise" and "-ize" are one spelling, as are a few pairs such as colour, color.

Wrong words are the changed, missing and added words over the words of the
reference. For this count, words that differ only in where they are divided are
equal: "work tree" and "worktree".

A term of the project is right only if it is written as one unit, in place, so
"hyper mark down" is a mistake there. Its capitals are not checked. An invented
term is one the engine wrote where nothing like it was said.

A name that must be typed exactly is counted on its own, in the text as it was
written: "feature slash voice settings" is wrong there, and so is "Settings.rs".
"""
import re
import unicodedata

SPOKEN = {"dot", "slash", "dash", "minus", "underscore"}
FILLERS = {"um", "uh", "er", "erm", "hmm", "mhm", "uhm"}
UNITS = {w: i for i, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
    "fifteen sixteen seventeen eighteen nineteen".split())}
TENS = {w: 10 * i for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
PAIRS = {"colour": "color", "behaviour": "behavior", "favourite": "favorite", "centre": "center",
         "catalogue": "catalog", "ok": "okay", "gonna": "going to", "wanna": "want to"}


def numbers(words):
    out, i = [], 0
    while i < len(words):
        run = []  # digit groups said one after the other: "four oh nine"
        while i < len(words):
            w = words[i]
            if w in TENS:
                value = TENS[w]
                if i + 1 < len(words) and 0 < UNITS.get(words[i + 1], 0) < 10:
                    i += 1
                    value += UNITS[words[i]]
                run.append(str(value))
            elif w in UNITS:
                run.append(str(UNITS[w]))
            elif w in ("oh", "o") and run and i + 1 < len(words) and words[i + 1] in UNITS:
                run.append("0")
            elif w == "hundred" and run:
                i += 1
                if i < len(words) and words[i] == "and":
                    i += 1
                tail = 0
                if i < len(words) and words[i] in TENS:
                    tail, i = TENS[words[i]], i + 1
                if i < len(words) and words[i] in UNITS:
                    tail, i = tail + UNITS[words[i]], i + 1
                run[-1] = str(int(run[-1]) * 100 + tail)
                continue
            else:
                break
            i += 1
        if run:
            out.append("".join(run))
        else:
            out.append(words[i])
            i += 1
    return [w.lstrip("0") or "0" if w.isdigit() else w for w in out]


def normalise(text):
    text = unicodedata.normalize("NFKD", text.lower().replace("\u2019", "'"))
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"\bcan't\b", "can not", re.sub(r"\bcannot\b", "can not", text))
    text = re.sub(r"\bwon't\b", "will not", text)
    for short, full in {"n't": " not", "'re": " are", "'ll": " will", "'ve": " have", "'m": " am"}.items():
        text = re.sub(short + r"\b", full, text)
    text = re.sub(r"\b(it|that|what|there|here|he|she|where|who|how)'s\b", r"\1 is", text)
    text = re.sub(r"\blet's\b", "let us", text)
    text = re.sub(r"(?<=\d),(?=\d{3}\b)", "", text).replace("'", "")
    words = re.findall(r"[^\W_]+", text)
    words = [w for i, w in enumerate(words)
             if w not in FILLERS and not (w in SPOKEN and 0 < i < len(words) - 1)]
    words = numbers(words)
    words = [re.sub(r"^(\w{3,})is(e|er|ers|ed|es|ing|ation|ations)$", r"\1iz\2", w) for w in words]
    return " ".join(PAIRS.get(w, w) for w in words).split()


def align(ref, hyp):
    """The least-cost alignment: the mistakes, and for each word of the
    reference the place in `hyp` of the same word, or None, and the places in
    `hyp` that say what the reference says."""
    n, m = len(ref), len(hyp)
    cost = [[0] * (m + 1) for _ in range(n + 1)]
    back = [[None] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        for j in range(m + 1):
            options = [] if i or j else [(0, None)]
            if i and j:
                options.append((cost[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]), (1, 1)))
                for a, b in ((1, 2), (2, 1), (1, 3), (3, 1), (2, 3), (3, 2)):
                    if a <= i and b <= j and "".join(ref[i - a:i]) == "".join(hyp[j - b:j]):
                        options.append((cost[i - a][j - b], (a, b)))
            if i:
                options.append((cost[i - 1][j] + 1, (1, 0)))
            if j:
                options.append((cost[i][j - 1] + 1, (0, 1)))
            cost[i][j], back[i][j] = min(options, key=lambda o: o[0])
    place, same, i, j = [None] * n, set(), n, m
    while i or j:
        a, b = back[i][j]
        if (a, b) == (1, 1) and ref[i - 1] == hyp[j - 1]:
            place[i - 1] = j - 1
            same.add(j - 1)
        elif a and b and a + b > 2:
            same |= set(range(j - b, j))
        i, j = i - a, j - b
    return cost[n][m], place, same


def compare(ref, hyp):
    """The wrong words, and the words there are."""
    ref = normalise(ref)
    return align(ref, normalise(hyp))[0], len(ref)


def find(words, terms):
    """Where the terms stand, the longest first, without overlapping."""
    spans, taken = [], set()
    for term in sorted({tuple(normalise(t)) for t in terms}, key=len, reverse=True):
        for i in range(len(words) - len(term) + 1):
            span = range(i, i + len(term))
            if tuple(words[i:i + len(term)]) == term and not taken & set(span):
                taken |= set(span)
                spans.append((i, term))
    return spans


def term_counts(ref, hyp, terms):
    """The terms written wrong, the terms said, and the terms invented."""
    ref, hyp = normalise(ref), normalise(hyp)
    _, place, same = align(ref, hyp)
    said = find(ref, terms)
    wrong = 0
    for i, term in said:
        at = place[i:i + len(term)]
        wrong += None in at or at != list(range(at[0], at[0] + len(term)))
    invented = sum(1 for i, term in find(hyp, terms) if not same & set(range(i, i + len(term))))
    return wrong, len(said), invented


def name_counts(ref, hyp, names):
    """The names written letter for letter, those right but for their capitals,
    and those said."""
    def count(text, name):
        return len(re.findall(rf"(?<![\w/.-]){re.escape(name)}(?![\w/-]|\.\w)", text))
    exact = near = said = 0
    for name in names:
        n = count(ref.lower(), name.lower())
        said += n
        exact += min(n, count(hyp, name))
        near += min(n, count(hyp.lower(), name.lower()))
    return exact, near, said
