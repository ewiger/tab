// What a finished utterance is to Tab: a stop for every agent, a doubt, a word
// for Tab itself, or a message for the orchestrator. Pure, and needs no agent.
const words = (s) => s.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const FILLER = new Set(["um", "uh", "er", "erm", "hey", "ok", "okay", "please", "now", "tab"]);
const trim = (w) => { let a = 0, b = w.length; while (a < b && FILLER.has(w[a])) a++; while (b > a && FILLER.has(w[b - 1])) b--; return w.slice(a, b); };

/** Letters to change, add, drop or swap. */
export function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/** The phrase itself, its spellings and fillers, also said twice, stops at once.
 *  "Shut down" is a spelling of "shutdown", so spaces do not count. What comes
 *  close is a doubt: Tab asks, and passes nothing on. */
export function hear(text, phrases = ["emergency shutdown"]) {
  const said = trim(words(text)), all = said.join("");
  if (!said.length) return { kind: "nothing" };
  let doubt;
  for (const phrase of phrases) {
    const want = words(phrase), whole = want.join(""), allowed = Math.floor(whole.length / 8);
    if ([1, 2, 3, 4].some((n) => all === whole.repeat(n))) return { kind: "stop-all", phrase };
    // Fillers between two of them, such as "emergency shutdown, please, emergency shutdown".
    if (said.filter((w) => !FILLER.has(w)).join("") === whole.repeat(2)) return { kind: "stop-all", phrase };
    if (!allowed) continue;
    // Close: a few letters off, or the phrase with one or two words around it.
    let inside = false;
    for (let a = 0; a < said.length; a++) for (let b = a + 1; b <= Math.min(said.length, a + want.length + 1); b++) inside ||= distance(said.slice(a, b).join(""), whole) <= allowed;
    if (distance(all, whole) <= 5 || (inside && said.length <= want.length + 2) || (said.length <= 3 && distance(said[0], want[0]) <= 1)) doubt ??= { kind: "unsure", phrase, same: all };
  }
  if (doubt) return doubt;
  if (said.join(" ") === "stop") return { kind: "tab", what: "hush" };
  return { kind: "message", text: text.trim() };
}
