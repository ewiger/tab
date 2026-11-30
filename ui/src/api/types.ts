// The shapes the HTTP API serves (TAB-0004, TAB-0003). Field names follow the
// JSON the server writes, so the HTTP client can return these unchanged.

/** Which line an event belongs to, decided by where its file sits. */
export type Line = "agent" | "human";

/** The kind of a person's feedback entry. Only the human line carries one. */
export type FeedbackKind = "decision" | "correction" | "approval" | "question" | "note";

export const FEEDBACK_KINDS: readonly FeedbackKind[] = [
  "decision",
  "correction",
  "approval",
  "question",
  "note",
];

/** Where in the files an event was read from. */
export interface EventSource {
  path: string;
  first_line: number;
  last_line: number;
}

/** One entry in a participant's file, parsed. */
export interface Event {
  /** `<discussion>/<author>/<ordinal>` */
  id: string;
  discussion: string;
  line: Line;
  /** The participant's file name without `.hmd`, in lowercase. */
  author: string;
  ordinal: number;
  /** Local date and time to the minute, `YYYY-MM-DDTHH:MM`. */
  at: string;
  subject: string;
  /** Participant names, or `["all"]`. */
  to: string[];
  /** The identifier of the entry this one answers, when it resolves. */
  re: string | null;
  /** The `Re:` line as written. */
  re_text: string | null;
  /** On the human line only. */
  kind: FeedbackKind | null;
  /** HyperMarkDown. */
  body: string;
  source: EventSource;
}

/** A session that had entries in the last day. */
export interface RecentSession {
  discussion: string;
  agents: number;
}

/** A project registered with Tab, with its counts (`GET /api/projects`). */
export interface Project {
  /** The name the API addresses the project by. */
  id: string;
  name: string;
  path: string;
  /** Items waiting on the person: the size of the project inbox. */
  waiting: number;
  recent_sessions: RecentSession[];
  last_entry_at: string | null;
  /** Why the project cannot be opened, such as a missing path or no vault. */
  problem: string | null;
}

/** One member of a discussion's roster (TAB-0003, the folder note). */
export interface RosterMember {
  name: string;
  kind: "agent" | "human";
  role: string;
  /** The runtime session an agent runs in; null for a person. */
  session: string | null;
}

/** A protocol problem the reader reported. */
export interface Diagnostic {
  message: string;
  path: string;
  line: number;
}

/** A discussion as the list shows it (`GET /api/projects/{p}/discussions`). */
export interface DiscussionListItem {
  id: string;
  goal: string;
  participants: string[];
  last_entry_at: string | null;
  waiting: number;
}

/** One discussion's shared state (`GET /api/projects/{p}/discussions/{id}`). */
export interface Discussion {
  id: string;
  title: string;
  goal: string;
  roster: RosterMember[];
  /** `summary.hmd`, as HyperMarkDown. */
  summary: string;
  /** `plan.hmd`, when the discussion has one. */
  plan: string | null;
  /** The *Waiting on* list of the summary, as the orchestrator wrote it. */
  waiting_on: string[];
  diagnostics: Diagnostic[];
}

/** An agent event waiting on the person, labelled with its project. */
export interface InboxEntry {
  project: string;
  event: Event;
}

/** A session summary's *Waiting on* list. */
export interface WaitingOnList {
  project: string;
  discussion: string;
  /** The orchestrator who keeps the summary. */
  author: string;
  items: string[];
}

/** `GET /api/inbox` and `GET /api/projects/{p}/inbox`. */
export interface Inbox {
  entries: InboxEntry[];
  waiting_on: WaitingOnList[];
}

/** `POST /api/projects/{p}/discussions/{id}/feedback`. */
export interface FeedbackRequest {
  /** The name the person writes feedback as; must match Tab's settings. */
  author: string;
  to: string[];
  /** The identifier of the entry it answers, or null. */
  re: string | null;
  kind: FeedbackKind;
  subject: string;
  body: string;
}

export type GitState = "clean" | "modified" | "new";

/** A card in the vault's tree. */
export interface CardListItem {
  path: string;
  title: string;
  git: GitState;
}

export interface CardLink {
  path: string;
  title: string;
}

/** One card with its references resolved. */
export interface Card {
  path: string;
  title: string;
  /** The card's source, without the frontmatter. */
  body: string;
  frontmatter: Record<string, string>;
  git: GitState;
  backlinks: CardLink[];
}

/** Who is using Tab, from its settings. */
export interface Person {
  /** The name shown to the person. */
  name: string;
  /** The name of their file under `feedback/`, and the name agents address. */
  feedback_as: string;
}

/** `GET /api/health`. */
export interface Health {
  name: string;
  version: string;
}
