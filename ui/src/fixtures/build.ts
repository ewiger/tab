import type { DiscussionDetail, Event, FeedbackKind } from "../api/types";

/** One entry as a fixture writes it: the way it reads in the file. */
export interface EntrySpec {
  author: string;
  /** `HH:MM`, on the discussion's date. */
  time: string;
  subject: string;
  to: string[];
  /** The answered entry, as `Name HH:MM`. */
  re?: string;
  kind?: FeedbackKind;
  body: string;
}

/** What a fixture writes of a discussion; the client derives the rest from its events. */
export type FixtureSession = Pick<DiscussionDetail, "id" | "title" | "goal" | "roster" | "summary" | "plan" | "diagnostics">;

export interface FixtureDiscussion {
  project: string;
  discussion: FixtureSession;
  events: Event[];
}

/**
 * The items of a summary's *Waiting on* list: the list under any heading
 * that starts with "Waiting on". The server reads it for the API; the
 * fixtures read it the same way, so both clients answer alike.
 */
export function waitingOnList(summary: string | null): string[] {
  if (summary === null) return [];
  const items: string[] = [];
  let inside = false;
  for (const line of summary.split("\n")) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading !== null) {
      inside = /^waiting on\b/i.test(heading[1]?.trim() ?? "");
      continue;
    }
    if (!inside) continue;
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    const last = items.length - 1;
    if (item !== null) {
      items.push(item[1]?.trim() ?? "");
    } else if (last >= 0 && /^\s+\S/.test(line)) {
      items[last] = `${items[last] ?? ""} ${line.trim()}`;
    }
  }
  return items.filter((i) => i !== "");
}

/** The date a discussion opened, from its folder name. */
export function discussionDate(id: string): string {
  return id.slice(0, 10);
}

/**
 * Turns entries into events the way the reader would: the line from who
 * wrote it, ordinals per author, and `Re` resolved when exactly one entry
 * matches.
 */
export function buildEvents(
  id: string,
  humans: readonly string[],
  entries: readonly EntrySpec[],
): Event[] {
  const date = discussionDate(id);
  const ordinals = new Map<string, number>();
  const lines = new Map<string, number>();
  const events: Event[] = [];
  for (const spec of entries) {
    const author = spec.author.toLowerCase();
    const ordinal = (ordinals.get(author) ?? 0) + 1;
    ordinals.set(author, ordinal);
    const human = humans.includes(author);
    const path = human ? `feedback/${author}.hmd` : `${author}.hmd`;
    const first = (lines.get(author) ?? 2) + 1;
    const last = first + 3 + spec.body.split("\n").length;
    lines.set(author, last + 1);

    let re: string | null = null;
    if (spec.re !== undefined) {
      const [name, time] = spec.re.split(" ");
      const matches = events.filter(
        (e) => e.author === name?.toLowerCase() && e.at === `${date}T${time ?? ""}`,
      );
      const only = matches[0];
      if (matches.length === 1 && only !== undefined) {
        re = only.id;
      }
    }

    events.push({
      id: `${id}/${author}/${ordinal}`,
      discussion: id,
      line: human ? "human" : "agent",
      author,
      ordinal,
      at: `${date}T${spec.time}`,
      subject: spec.subject,
      to: spec.to,
      re,
      re_text: spec.re ?? null,
      kind: human ? (spec.kind ?? "note") : null,
      body: spec.body,
      source: { path, first_line: first, last_line: last },
    });
  }
  return events;
}
