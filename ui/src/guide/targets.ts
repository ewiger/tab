import type { TabClient } from "../api/client";
import type { Board, CardListItem, DiscussionSummary } from "../api/types";
import { hrefFor, type Route } from "../lib/router";
import { normalise, readNumber, type OpenKind } from "./commands";

/** Something of the project that a person can ask for by name or number. */
export interface Target {
  kind: OpenKind;
  /** What it is called on the screen, such as `Issue 0013`. */
  label: string;
  title: string;
  number: number | null;
  /** The card's path, or the session's identifier: more words to find it by. */
  path: string;
  route: Route;
}

export interface ProjectIndex {
  boards: Board[];
  cards: CardListItem[];
  sessions: DiscussionSummary[];
}

export async function readIndex(client: TabClient, project: string): Promise<ProjectIndex> {
  const [boards, cards, sessions] = await Promise.all([client.boards(project), client.cards(project), client.discussions(project)]);
  return { boards, cards, sessions };
}

function plainTitle(title: string): string {
  return title.replace(/`/g, "").replace(/^\d{4}\s*[—–-]\s*/, "");
}

export function targetsOf(project: string, index: ProjectIndex): Target[] {
  const issues = index.boards.flatMap((b) =>
    b.columns.flatMap((c) =>
      c.issues.map(
        (i): Target => ({
          kind: "issue",
          label: `Issue ${i.id}`,
          title: plainTitle(i.title),
          number: Number(i.id),
          path: i.card,
          route: { screen: "boards", project, board: b.path, issue: i.id },
        }),
      ),
    ),
  );
  const cards = index.cards.map((c): Target => {
    const proposal = /(?:^|\/)TAB-(\d+)\/index\.hmd$/.exec(c.path);
    const numbered = /(?:^|\/)(\d{4})-[^/]*\.hmd$/.exec(c.path);
    return {
      kind: proposal === null ? "card" : "proposal",
      label: proposal === null ? "Card" : `TAB-${proposal[1]}`,
      title: plainTitle(c.title).replace(/^TAB-\d+:\s*/, ""),
      number: proposal !== null ? Number(proposal[1]) : numbered !== null ? Number(numbered[1]) : null,
      path: c.path,
      route: { screen: "knowledge", project, path: c.path },
    };
  });
  const sessions = index.sessions.map(
    (s): Target => ({
      kind: "session",
      label: "Session",
      title: s.title ?? s.id,
      number: null,
      path: s.id,
      route: { screen: "session", project, id: s.id, entry: null, tab: "conversation" },
    }),
  );
  return [...issues, ...cards, ...sessions];
}

const FILLER = new Set(["the", "a", "an", "of", "for", "on", "in", "about", "my", "our", "this", "that", "me", "to"]);

function matches(words: string[], text: string): boolean {
  const there = normalise(text).split(" ");
  return words.every((w) => there.some((t) => t === w || (w.length >= 4 && t.startsWith(w))));
}

function score(target: Target, name: string): number {
  const words = name.split(" ").filter((w) => !FILLER.has(w));
  if (words.length === 0) return 0;
  const title = normalise(target.title);
  const strip = (s: string) => s.split(" ").filter((w) => !FILLER.has(w)).join(" ");
  if (strip(title) === words.join(" ")) return 4;
  if (` ${strip(title)} `.includes(` ${words.join(" ")} `)) return 3;
  if (matches(words, target.title)) return 2;
  return matches(words, `${target.title} ${target.path}`) ? 1 : 0;
}

/** The targets that fit best, best kind of match only; none when nothing holds every word. */
export function find(targets: readonly Target[], kind: OpenKind | null, name: string): Target[] {
  // A proposal is a card too, and so is an issue asked for as a card.
  const pool = targets.filter((t) => (kind === null ? true : kind === "card" ? t.kind === "card" || t.kind === "proposal" : t.kind === kind));
  const wanted = normalise(name);
  const number = readNumber(wanted);
  if (number !== null && kind !== "session") {
    const numbered = pool.filter((t) => t.number === number);
    return kind === null ? numbered.filter((t) => t.kind !== "card") : numbered;
  }
  if (kind === "session" && /^(latest|last|newest|current)$/.test(wanted)) return pool.slice(0, 1);
  const scored = pool.map((t) => ({ t, s: score(t, wanted) })).filter((x) => x.s > 0);
  const best = Math.max(0, ...scored.map((x) => x.s));
  const found = scored.filter((x) => x.s === best).map((x) => x.t);
  // An issue and its own card are one thing; the board shows it better.
  const issues = new Set(found.filter((t) => t.kind === "issue").map((t) => t.path));
  return found.filter((t) => t.kind === "issue" || !issues.has(t.path));
}

export function targetKey(t: Target): string {
  return hrefFor(t.route);
}
