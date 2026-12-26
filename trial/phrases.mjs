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

/** Compared without spaces, so "shut down" is "shutdown". One letter in eight
 *  may be wrong, so a short phrase has to be exact. Said twice is said once. */
export function hear(text, phrases = ["emergency shutdown"]) {
  const said = trim(words(text));
  if (!said.length) return { kind: "nothing" };
  let doubt;
  for (const phrase of phrases) {
    const want = words(phrase).join(""), allowed = Math.floor(want.length / 8);
    for (let times = 1; times <= 4; times++) {
      const wrong = distance(said.join(""), want.repeat(times));
      if (wrong <= allowed * times) return { kind: "stop-all", phrase, wrong };
      if (times === 1 && allowed && (wrong <= 5 || (said.length <= 3 && distance(said[0], words(phrase)[0]) <= 1))) doubt = { kind: "unsure", phrase, wrong };
    }
  }
  if (doubt) return doubt;
  if (said.join(" ") === "stop") return { kind: "tab", what: "hush" };
  return { kind: "message", text: text.trim() };
}
