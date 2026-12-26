// How the Status page reads a project: its status questions with their
// answers out of the events, whom to ask, and the vault's status folder.

import { addMinutes, namedOrchestrator, waitingOn, waitingOnAgent } from "./derive";
import type { CardListItem, DiscussionSummary, Event, FeedbackRequest, Participant } from "./types";

/**
 * The subject of a status question, which is also how one is recognised: the
 * files have no other mark for it. Changing the words here makes the page
 * forget the questions asked with the old ones.
 */
export const STATUS_SUBJECT = "Where do we stand?";

const STATUS_BODY =
  "A short status, please: where the work stands, what is blocked, and what waits on me. Answer in your own file, with `Re:` naming this entry.";

/** The entry the ask button writes, on the human line. */
export function statusRequest(person: string, orchestrator: string): FeedbackRequest {
  return { author: person, to: [orchestrator], re: null, kind: "question", subject: STATUS_SUBJECT, body: STATUS_BODY };
}

export function isStatusQuestion(event: Event): boolean {
  return event.line === "human" && event.kind === "question" && event.subject.trim().toLowerCase() === STATUS_SUBJECT.toLowerCase();
}

function names(to: readonly string[], who: string): boolean {
  return to.some((n) => n.toLowerCase() === who.toLowerCase());
}

/**
 * Does the entry answer the question? By its resolved `Re`; and when the
 * reader could not resolve it, which happens in a session of several days
 * where the person wrote at the same time on two of them, by its `Re:` text,
 * for the latest entry it can mean.
 */
function answers(entry: Event, question: Event, events: readonly Event[]): boolean {
  if (entry.re !== null) return entry.re === question.id;
  const m = /^(\S+)\s+(?:(\d{4}-\d{2}-\d{2})\s+)?(\d{2}:\d{2})$/.exec(entry.re_text?.trim() ?? "");
  if (m === null) return false;
  const [, name = "", date, time = ""] = m;
  const meant = events.filter(
    (e) =>
      e.discussion === entry.discussion &&
      e.author.toLowerCase() === name.toLowerCase() &&
      e.at.slice(11, 16) === time &&
      (date === undefined || e.at.slice(0, 10) === date) &&
      e.at <= entry.at,
  );
  const latest = meant.reduce<string>((max, e) => (e.at > max ? e.at : max), "");
  const last = meant.filter((e) => e.at === latest);
  return last.length === 1 && last[0]?.id === question.id;
}

/** A status question, and what the agent it was put to has answered. */
export interface StatusThread {
  question: Event;
  /** In stream order; empty while the question is unanswered. */
  answers: Event[];
}

/** The status questions among the events, newest first. Events come in stream order. */
export function statusThreads(events: readonly Event[]): StatusThread[] {
  return events
    .filter(isStatusQuestion)
    .map((question) => ({
      question,
      answers: events.filter(
        (e) =>
          e.line === "agent" &&
          e.discussion === question.discussion &&
          (names(question.to, e.author) || names(question.to, "all")) &&
          answers(e, question, events),
      ),
    }))
    .reverse();
}

/** What the page needs of a session; its *Waiting on* list as the summary has it. */
export interface SessionState extends Pick<DiscussionSummary, "id" | "layout" | "participants" | "last_entry_at"> {
  waiting_on: string[];
}

/** A session whose orchestrator can be asked. */
export interface Askable {
  session: SessionState;
  orchestrator: Participant;
}

/** The sessions that take feedback and whose roster names an orchestrator, the most recently active first. */
export function askable(sessions: readonly SessionState[]): Askable[] {
  return sessions
    .flatMap((session) => {
      const orchestrator = namedOrchestrator(session.participants);
      return orchestrator === undefined || session.layout === "legacy" ? [] : [{ session, orchestrator }];
    })
    .sort((a, b) => (b.session.last_entry_at ?? "").localeCompare(a.session.last_entry_at ?? ""));
}

/** The question this orchestrator has not answered yet, so that it is not asked again. */
export function openQuestion(threads: readonly StatusThread[], target: Askable): Event | null {
  const open = threads.find(
    (t) => t.answers.length === 0 && t.question.discussion === target.session.id && names(t.question.to, target.orchestrator.name),
  );
  return open?.question ?? null;
}

/** How long a session counts as active after its last entry. */
export const ACTIVE_DAYS = 7;

/**
 * The active sessions: those with an entry in the last `ACTIVE_DAYS`, or
 * opened in them and still empty; and always the most recent one, so that a
 * project left alone for a while still shows who was on it.
 */
export function activeSessions<T extends Pick<SessionState, "id" | "last_entry_at">>(sessions: readonly T[], now: string): T[] {
  const since = addMinutes(now, -ACTIVE_DAYS * 24 * 60);
  const seen = (s: T) => s.last_entry_at ?? `${s.id.slice(0, 10)}T23:59`;
  const latest = sessions.reduce<T | null>((max, s) => (max === null || seen(s) > seen(max) ? s : max), null);
  return sessions.filter((s) => s === latest || seen(s) >= since);
}

/** One agent in one session, and what waits between it and the others. Entries are newest first. */
export interface AgentRow {
  session: SessionState;
  agent: Participant;
  /** The last entry it wrote; null when it has written none. */
  last: Event | null;
  /** Its entries waiting on the person, by the inbox's rule. */
  onPerson: Event[];
  /** The entries waiting on it, by the agent's inbox rule. */
  onAgent: Event[];
  /** Its entries that name another participant who has not answered them. An entry to `all` waits on nobody in particular. */
  waitsOn: { name: string; entries: Event[] }[];
}

/** Every agent of the sessions' rosters: first those waiting on the person, then those with entries waiting on them, then the rest; the latest heard from first. */
export function agentRows(sessions: readonly SessionState[], events: readonly Event[], person: string | null): AgentRow[] {
  const rows = sessions.flatMap((session) => {
    const own = events.filter((e) => e.discussion === session.id);
    const you = person?.toLowerCase();
    const onPerson = person === null ? [] : waitingOn(own, person).reverse();
    return session.participants
      .filter((p) => p.kind === "agent")
      .map((agent): AgentRow => {
        const by = (e: Event) => e.line === "agent" && e.author.toLowerCase() === agent.name.toLowerCase();
        return {
          session,
          agent,
          last: own.filter(by).at(-1) ?? null,
          onPerson: onPerson.filter(by),
          onAgent: waitingOnAgent(own, agent.name).reverse(),
          waitsOn: session.participants
            .filter((p) => p !== agent && p.name.toLowerCase() !== you)
            .map((p) => ({
              name: p.name,
              entries: (p.kind === "agent" ? waitingOnAgent(own, p.name) : waitingOn(own, p.name)).filter((e) => by(e) && names(e.to, p.name)).reverse(),
            }))
            .filter((w) => w.entries.length > 0),
        };
      });
  });
  const rank = (r: AgentRow) => (r.onPerson.length > 0 ? 0 : r.onAgent.length > 0 ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b) || (b.last?.at ?? "").localeCompare(a.last?.at ?? ""));
}

/** A vault's status folder: its folder note, when it has one, and the other cards. */
export interface StatusFolder {
  path: string;
  note: CardListItem | null;
  cards: CardListItem[];
}

/** The folder named `status` nearest the vault's root, wherever the project keeps it; null when there is none. */
export function statusFolder(cards: readonly CardListItem[]): StatusFolder | null {
  const found = new Set<string>();
  for (const card of cards) {
    const parts = card.path.split("/").slice(0, -1);
    const at = parts.findIndex((p) => p.toLowerCase() === "status");
    if (at >= 0) found.add(parts.slice(0, at + 1).join("/"));
  }
  const [path] = [...found].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  if (path === undefined) return null;
  const inside = cards.filter((c) => c.path.startsWith(`${path}/`));
  const note = inside.find((c) => c.path === `${path}/index.hmd`) ?? null;
  return { path, note, cards: inside.filter((c) => c !== note) };
}
