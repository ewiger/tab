// What Tab understands by itself. Spoken and typed words take the same path:
// both arrive here as text, so a typed command does exactly what the spoken
// one would. Anything not recognised here belongs to the orchestrator.

import type { LaterSection, Section } from "../lib/router";

export type OpenKind = "issue" | "card" | "proposal" | "session";
export type Place = Section | LaterSection | "layouts" | "hub";

export type Command =
  /** Stops every agent of the project. Acts only when it is all that was said. */
  | { do: "shutdown" }
  /** Ends what Tab itself is doing: its speech, and the tour it leads. A proposal. */
  | { do: "stop" }
  | { do: "place"; place: Place }
  | { do: "open"; kind: OpenKind | null; name: string }
  | { do: "back" | "return" | "next" | "wait" | "go-on" | "repeat" | "tour" | "end-tour" }
  /** Picks from a list Tab has just offered. */
  | { do: "pick"; at: number }
  | { do: "yes" | "no" }
  | { do: "other" };

export const SHUTDOWN_PHRASES: readonly string[] = ["emergency shutdown", "emergency shut down"];
export const STOP_PHRASES: readonly string[] = ["stop", "stop talking", "be quiet"];

const PLACES = new Map<string, Place>(Object.entries({
  board: "boards",
  boards: "boards",
  "kanban board": "boards",
  sessions: "sessions",
  inbox: "inbox",
  knowledge: "knowledge",
  "knowledge base": "knowledge",
  cards: "knowledge",
  code: "code",
  editor: "code",
  "code editor": "code",
  activity: "status",
  status: "status",
  genome: "genome",
  discussions: "discussions",
  agents: "agents",
  team: "team",
  layouts: "layouts",
  "screen layouts": "layouts",
  hub: "hub",
} as const));

const PHRASES = new Map<string, Exclude<Command["do"], "place" | "open" | "pick">>(Object.entries({
  next: "next",
  "next step": "next",
  "go on": "go-on",
  continue: "go-on",
  resume: "go-on",
  back: "back",
  "go back": "back",
  previous: "back",
  "previous step": "back",
  "take me back": "return",
  "back to where i was": "return",
  wait: "wait",
  pause: "wait",
  "hold on": "wait",
  repeat: "repeat",
  "say that again": "repeat",
  "say it again": "repeat",
  tour: "tour",
  "start tour": "tour",
  "give me tour": "tour",
  "show me around": "tour",
  "end tour": "end-tour",
  "stop tour": "end-tour",
  yes: "yes",
  "yes please": "yes",
  no: "no",
  "no thanks": "no",
} as const));

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ORDINALS = ["first", "second", "third", "fourth", "fifth"];

/** Lower case, words and digits only, one space between them. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** `13`, `0013`, `thirteen`, `twenty one` and `zero zero one three` are numbers; null for anything else. */
export function readNumber(text: string): number | null {
  const words = normalise(text).split(" ");
  if (words.length === 1 && /^\d{1,4}$/.test(words[0] ?? "")) return Number(words[0]);
  const values = words.map((w) => (w === "oh" ? 0 : /^\d$/.test(w) ? Number(w) : UNITS.indexOf(w)));
  if (words.length === 1) {
    const unit = values[0] ?? -1;
    if (unit >= 0) return unit;
    const ten = TENS.indexOf(words[0] ?? "");
    return ten > 1 ? ten * 10 : null;
  }
  if (words.length === 2) {
    const ten = TENS.indexOf(words[0] ?? "");
    const unit = values[1] ?? -1;
    if (ten > 1 && unit > 0 && unit < 10) return ten * 10 + unit;
  }
  if (words.length <= 4 && values.every((v) => v >= 0 && v < 10)) return Number(values.join(""));
  return null;
}

const KINDS = new Map<string, OpenKind>(Object.entries({
  issue: "issue",
  ticket: "issue",
  card: "card",
  document: "card",
  page: "card",
  proposal: "proposal",
  record: "proposal",
  tab: "proposal",
  session: "session",
  discussion: "session",
} as const));

/** `issue 13`, `the workplace session`: the kind and the name it carries. */
function named(rest: string): { kind: OpenKind | null; name: string } {
  const joined = /^tab ?(\d+)$/.exec(rest);
  if (joined !== null) return { kind: "proposal", name: joined[1] ?? "" };
  const words = rest.split(" ");
  const [first = ""] = words;
  const last = words[words.length - 1] ?? "";
  const drop = (from: number, to: number) =>
    words
      .slice(from, to)
      .join(" ")
      .replace(/^(number|called|named|about) /, "");
  if (words.length > 1 && KINDS.get(first) !== undefined) {
    const name = drop(1, words.length);
    // "tab" starts many names; it means a proposal only before a number.
    if (first !== "tab" || readNumber(name) !== null) return { kind: KINDS.get(first) ?? null, name };
  }
  if (words.length > 1 && last !== "tab" && KINDS.get(last) !== undefined) return { kind: KINDS.get(last) ?? null, name: drop(0, words.length - 1) };
  return { kind: null, name: rest.replace(/^number /, "") };
}

/** Reads one utterance. It is a command only as a whole: a command inside a longer sentence is part of a message. */
export function parseCommand(text: string): Command {
  const said = normalise(text)
    .replace(/^(hey tab|please) /, "")
    .replace(/ please$/, "");
  if (SHUTDOWN_PHRASES.includes(said)) return { do: "shutdown" };
  if (STOP_PHRASES.includes(said)) return { do: "stop" };

  const bare = said.replace(/\b(the|a|an) /g, "");
  const phrase = PHRASES.get(said) ?? PHRASES.get(bare);
  if (phrase !== undefined) return { do: phrase };
  const section = PLACES.get(bare);
  if (section !== undefined) return { do: "place", place: section };

  const at = readNumber(bare);
  if (at !== null) return { do: "pick", at };
  const ordinal = ORDINALS.indexOf(bare.replace(/ one$/, ""));
  if (ordinal >= 0) return { do: "pick", at: ordinal + 1 };

  const verb = /^(?:open|show me|show|go to|take me to|bring up|switch to) (.+)$/.exec(bare);
  if (verb !== null) {
    const rest = verb[1] ?? "";
    if (rest === "tour") return { do: "tour" };
    const place = PLACES.get(rest.replace(/ (screen|section)$/, ""));
    if (place !== undefined) return { do: "place", place };
    return { do: "open", ...named(rest) };
  }

  // Without a verb only a number is clear enough: "issue 13", "TAB-0012".
  const short = named(bare);
  if (short.kind !== null && readNumber(short.name) !== null) return { do: "open", ...short };
  return { do: "other" };
}
