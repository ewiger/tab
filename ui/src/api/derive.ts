import type { Event } from "./types";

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
      .filter((e) => e.line === "human" && e.author === who && e.re !== null)
      .map((e) => e.re),
  );
  return events.filter((e) => e.line === "agent" && addressedTo(e, who) && !answered.has(e.id));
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
