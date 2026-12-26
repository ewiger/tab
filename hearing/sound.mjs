// What is speech, where to cut it, and the project's names put right. Pure.

export const RATE = 16000;
const FRAME = 480; // 30 ms
/** The lowest level that can be speech. The recordings of the trial are quiet:
 *  half of their speech lies under 0.002. */
const LEAST = 0.001;

/** The loudness of each 30 ms, from 0 to 1. */
function loudness(pcm) {
  const out = [];
  for (let at = 0; at + FRAME <= pcm.length; at += FRAME) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i++) sum += pcm[i] * pcm[i];
    out.push(Math.sqrt(sum / FRAME) / 32768);
  }
  return out;
}

/** Whether somebody spoke: at least 150 ms in a row, with short gaps, that is
 *  clearly louder than the quiet parts of the same recording. A steady hum is
 *  its own quiet part, and faint noise is under the lowest level. */
export function hasSpeech(pcm) {
  const levels = loudness(pcm);
  if (levels.length === 0) return false;
  const quiet = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 10)];
  const enough = Math.max(LEAST, quiet * 2.5);
  let run = 0;
  for (const l of levels) {
    run = l > enough ? run + 1 : Math.max(0, run - 0.5);
    if (run >= 5) return true;
  }
  return false;
}

/** The middle of the quietest tenth of a second between two samples. */
export function quietest(pcm, from, to) {
  const step = RATE / 10;
  let best = from, least = Infinity;
  for (let at = from; at + step <= to; at += step) {
    let sum = 0;
    for (let i = at; i < at + step; i++) sum += pcm[i] * pcm[i];
    if (sum < least) { least = sum; best = at; }
  }
  return best + step / 2;
}

const letters = (s) => (s.match(/[A-Za-z0-9]+/g) ?? []).join("").toLowerCase();
const SPOKEN = new Set(["dot", "slash", "dash", "minus", "underscore"]);

/** Puts a name right where the words heard have exactly its letters, such as
 *  "hyper mark down" or "tab hub". Nothing that only sounds alike is touched. */
export function corrector(names) {
  const keep = new Map(names.map((n) => [letters(n), n]));
  const longest = Math.max(1, ...names.map((n) => (n.match(/[A-Za-z0-9]+/g) ?? []).length)) + 3;
  return (text) => {
    const found = [...text.matchAll(/[A-Za-z0-9]+/g)].map((m) => ({ word: m[0].toLowerCase(), from: m.index, to: m.index + m[0].length }));
    let out = "", at = 0;
    for (let i = 0; i < found.length; ) {
      let n = Math.min(longest, found.length - i);
      for (; n > 0; n--) {
        const part = found.slice(i, i + n);
        // Not over a comma or the end of a sentence.
        if (part.some((p, k) => k > 0 && !/^(?: |[-/._])$/.test(text.slice(part[k - 1].to, p.from)))) continue;
        if (SPOKEN.has(part[0].word) || SPOKEN.has(part[n - 1].word)) continue;
        const name = keep.get(part.filter((p) => !SPOKEN.has(p.word)).map((p) => p.word).join(""));
        if (name === undefined) continue;
        out += text.slice(at, part[0].from) + name;
        at = part[n - 1].to;
        break;
      }
      i += Math.max(1, n);
    }
    return out + text.slice(at);
  };
}
