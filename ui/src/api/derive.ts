// What the UI derives from the API's answers, for both clients alike.

import type { Event, Participant, ProjectStatus } from "./types";

/** Does the event's `To` name this person, or everyone? */
export function addressedTo(event: Event, person: string): boolean {
  const who = person.toLowerCase();
  return event.to.some((name) => {
    const n = name.toLowerCase();
    return n === who || n === "all";
  });
}

/**
 * The inbox rule of TAB-0004: an agent event is waiting on a person when its
 * `To` names them or `all`, and no event on their human line answers it.
 */
export function waitingOn(events: readonly Event[], person: string): Event[] {
  const who = person.toLowerCase();
  const answered = new Set(
    events
      .filter((e) => e.line === "human" && e.author.toLowerCase() === who && e.re !== null)
      .map((e) => e.re),
  );
  return events.filter((e) => e.line === "agent" && addressedTo(e, who) && !answered.has(e.id));
}

/**
 * The agent's inbox rule of TAB-0004: an event on either line is waiting on
 * an agent when it is not in the agent's own file, its `To` names the agent or
 * `all`, and no entry in the agent's own file answers it.
 */
export function waitingOnAgent(events: readonly Event[], agent: string): Event[] {
  const who = agent.toLowerCase();
  const own = (e: Event) => e.line === "agent" && e.author.toLowerCase() === who;
  const answered = new Set(events.filter((e) => own(e) && e.re !== null).map((e) => e.re));
  return events.filter((e) => !own(e) && addressedTo(e, who) && !answered.has(e.id));
}

/**
 * Stream order: by time; at the same minute the human line first, then by
 * author, then by ordinal.
 */
export function compareStream(a: Event, b: Event): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.line !== b.line) return a.line === "human" ? -1 : 1;
  if (a.author !== b.author) return a.author < b.author ? -1 : 1;
  return a.ordinal - b.ordinal;
}

export function streamOrder(events: readonly Event[]): Event[] {
  return [...events].sort(compareStream);
}

/** Merges new events into a list in stream order, once each. */
export function mergeEvents(events: readonly Event[], more: readonly Event[]): Event[] {
  if (more.length === 0) return [...events];
  const seen = new Set(events.map((e) => e.id));
  const fresh = more.filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
  return fresh.length === 0 ? [...events] : streamOrder([...events, ...fresh]);
}

/** A card's source split into its frontmatter, key by key, and the rest. */
export interface SplitCard {
  /** Each top-level key with its value as written; a nested value keeps its lines. */
  frontmatter: [string, string][];
  body: string;
}

/**
 * Splits the YAML frontmatter off a card's source. The API serves the
 * source whole, so the context panel's frontmatter is read here; the values
 * are shown as written, not interpreted.
 */
export function splitFrontmatter(source: string): SplitCard {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (match === null) return { frontmatter: [], body: source };
  const frontmatter: [string, string][] = [];
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const key = /^([A-Za-z0-9_][^:\s]*):\s?(.*)$/.exec(line);
    const last = frontmatter[frontmatter.length - 1];
    if (key !== null) {
      frontmatter.push([key[1] ?? "", key[2] ?? ""]);
    } else if (last !== undefined && line.trim() !== "") {
      last[1] = last[1] === "" ? line.trim() : `${last[1]}\n${line.trim()}`;
    }
  }
  return { frontmatter, body: source.slice(match[0].length).replace(/^\s*\n/, "") };
}

/** The local date and time to the minute, `YYYY-MM-DDTHH:MM`, the notation of entries. */
export function localMinute(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

/** `YYYY-MM-DDTHH:MM` shifted by whole minutes, in the same notation. */
export function addMinutes(at: string, minutes: number): string {
  const d = new Date(`${at}:00Z`);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}

/** Why a registered project cannot be opened, for a person; null when it can. */
export function projectProblem(status: ProjectStatus): string | null {
  switch (status) {
    case "ok":
      return null;
    case "missing":
      return "The path no longer exists.";
    case "no-vault":
      return "There is no vault at the repository's root or in doc/: a vault is a folder with a .hmd/ folder in it.";
  }
}

/** The agent whose role says orchestrator, by the server's rule, or undefined when the roster names none. */
export function namedOrchestrator(roster: readonly Participant[]): Participant | undefined {
  return roster.find((m) => m.kind === "agent" && m.role.toLowerCase().startsWith("orchestrator"));
}

/** The agent who keeps the summary and the plan: the one whose role says orchestrator, else the first agent. */
export function orchestratorOf(roster: readonly Participant[]): Participant | undefined {
  return namedOrchestrator(roster) ?? roster.find((m) => m.kind === "agent");
}
