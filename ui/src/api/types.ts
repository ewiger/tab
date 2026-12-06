// The shapes the HTTP API serves, field for field as `crates/tab` writes
// them, so the HTTP client returns them unchanged. What the server does not
// serve is derived in the UI (see `derive.ts`), never invented here.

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

/** Where in the files an event was read from, relative to the discussion folder. */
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
  /** The participant's file name without its extension. */
  author: string;
  ordinal: number;
  /** Local date and time to the minute, `YYYY-MM-DDTHH:MM`. */
  at: string;
  subject: string;
  /** Participant names, or `["all"]`; empty when the entry has no `To` line. */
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

/** Where a registered project stands: there with a vault, gone, or without a vault. */
export type ProjectStatus = "ok" | "missing" | "no-vault";

/** A registered project (`GET /api/projects`). Its name addresses it in the API. */
export interface Project {
  name: string;
  /** The repository's root. */
  path: string;
  /** The vault's root, the directory with `.hmd/`; null unless the status is `ok`. */
  vault: string | null;
  status: ProjectStatus;
  /** Agent events waiting on the person; null when the name is not set or the project cannot be read. */
  waiting: number | null;
  /** The time of the latest entry in any of its discussions; null when there is none or it cannot be read. */
  last_entry_at: string | null;
  /** The discussions with an entry in the last day, newest first. */
  recent_sessions: RecentSession[];
}

/** A discussion with an entry in the last day, as the hub shows it. */
export interface RecentSession {
  id: string;
  title: string | null;
  /** The number of agents in the roster. */
  agents: number;
}

/** The body of `POST /api/projects`. */
export interface AddProjectRequest {
  /** An absolute path inside the repository. */
  path: string;
  /** Defaults to the repository root's directory name. */
  name?: string;
}

/** One member of a discussion's roster (TAB-0003, the folder note). */
export interface Participant {
  /** As the roster writes it, such as `Alice`. */
  name: string;
  kind: "agent" | "human";
  role: string;
  /** The runtime session an agent runs in; null for a person. */
  session: string | null;
}

/** A protocol problem the reader reported. */
export interface Diagnostic {
  /** A snake_case code, such as `malformed_heading`. */
  kind: string;
  path: string | null;
  line: number | null;
  event: string | null;
  message: string;
}

/** `index.hmd` with a human line, or the older `README.md` layout without one. */
export type Layout = "current" | "legacy";

/** A discussion as the list shows it (`GET /api/projects/{p}/discussions`). */
export interface DiscussionSummary {
  id: string;
  title: string | null;
  /** The first paragraph of the folder note after its title. */
  goal: string | null;
  layout: Layout;
  participants: Participant[];
  /** The number of events, on both lines. */
  events: number;
  /** The number of diagnostics. */
  diagnostics: number;
  last_entry_at: string | null;
  /** Agent events waiting on the person; null when the name is not set. */
  waiting: number | null;
}

/** What one read found in one participant file. */
export interface FileRead {
  path: string;
  line: Line;
  author: string;
  bytes: number;
  read: boolean;
  entries: number;
}

/** One discussion's shared state (`GET /api/projects/{p}/discussions/{id}`). */
export interface DiscussionDetail {
  id: string;
  title: string | null;
  goal: string | null;
  layout: Layout;
  roster: Participant[];
  /** `summary.hmd` as written, or null. */
  summary: string | null;
  /** `plan.hmd` as written, or null. */
  plan: string | null;
  /** The items of the summary's *Waiting on* list. */
  waiting_on: string[];
  files: FileRead[];
  /** The reader's diagnostics, then the rewrites the server has seen since it started. */
  diagnostics: Diagnostic[];
  events: number;
  last_entry_at: string | null;
  waiting: number | null;
}

/** A summary's *Waiting on* list (`GET /api/waiting`, `GET /api/projects/{p}/waiting`). */
export interface WaitingList {
  project: string;
  discussion: string;
  discussion_title: string | null;
  items: string[];
}

/** The body of `POST /api/projects/{p}/discussions`. */
export interface NewDiscussionRequest {
  /** The subject's slug; the server normalises it. */
  slug: string;
  /** One paragraph. */
  goal: string;
  /** The orchestrating agent's name, when there is one yet. */
  orchestrator?: string;
  /** From the slug when left out. */
  title?: string;
}

/** A discussion just created: its detail, with where it is and what the person should know. */
export interface CreatedDiscussion extends DiscussionDetail {
  /** The folder, relative to the repository root. */
  folder: string;
  /** Such as a `discussion/` that Git does not ignore. */
  warnings: string[];
}

/** `GET /api/projects/{p}/discussions/{id}/join` */
export interface JoinPrompt {
  prompt: string;
}

/** The data of a stream's `diagnostic` event. */
export interface StreamDiagnostic extends Diagnostic {
  discussion: string;
}

/** The data of a stream's `error` event; `discussion` is null for the project's own folder. */
export interface StreamError {
  discussion: string | null;
  error: string;
}

/**
 * An agent event waiting on the person, labelled with its project
 * (`GET /api/inbox`, `GET /api/projects/{p}/inbox`): the event's fields
 * with two more.
 */
export interface InboxItem extends Event {
  project: string;
  discussion_title: string | null;
}

/** The body of `POST /api/projects/{p}/discussions/{id}/feedback`. */
export interface FeedbackRequest {
  /** Participant names, or `["all"]`. */
  to: string[];
  /** The identifier of the event it answers. */
  re?: string | null;
  /** `note` when left out. */
  kind?: FeedbackKind | null;
  subject: string;
  body?: string;
  /** When given, it must be the person's name in Tab's settings. */
  author?: string;
}

/** Whether a card is changed since the last commit. The API does not serve it yet. */
export type GitState = "clean" | "modified" | "new";

/** A card in the vault (`GET /api/projects/{p}/cards`). */
export interface CardListItem {
  /** Relative to the vault's namespace root. */
  path: string;
  /** The file name without its extension. */
  name: string;
  title: string;
  /** Only the fixtures carry it; absent over HTTP, where nothing is shown. */
  git?: GitState;
}

/** Where a reference leads. */
export type ReferenceTarget =
  | { kind: "card"; path: string }
  | { kind: "no-card" }
  | { kind: "ambiguous"; candidates: string[] }
  | { kind: "escapes" };

/** One reference a card makes, such as `[[wiki/events]]`. */
export interface Reference {
  raw: string;
  page: string;
  embed: boolean;
  line: number;
  column: number;
  target: ReferenceTarget;
}

/** A reference from another card to this one. */
export interface Backlink {
  /** The path of the card that makes the reference. */
  source: string;
  raw: string;
  line: number;
  column: number;
}

/** One card (`GET`/`PUT /api/projects/{p}/cards/{path}`). */
export interface Card {
  path: string;
  name: string;
  title: string;
  /** The whole file, frontmatter included. A save sends it back whole. */
  source: string;
  references: Reference[];
  backlinks: Backlink[];
  /** Only the fixtures carry it; absent over HTTP. */
  git?: GitState;
}

/** The body of `PUT /api/settings`. */
export interface SettingsRequest {
  name: string;
}

/** `GET /api/settings`. */
export interface Settings {
  /** The name the person writes feedback as, the stem of their file under `feedback/`; null until set. */
  name: string | null;
}

/** `GET /api/health`. */
export interface Health {
  name: string;
  version: string;
  /** `local` from `tab`, `hub` from TabHub. Older servers leave it out. */
  mode?: "local" | "hub";
}

/** Who builds (`organism`: Genesis, generations, leap designs) or what is built (`product`). */
export type GenomeKind = "organism" | "runtime" | "product";

/** One row of a genome's gene table. */
export interface Gene {
  /** The `Gene` cell, a wikilink reduced to its heading or label. */
  name: string;
  /** The `Contract` cell as written; empty when the table has none. */
  contract: string;
  /** Whether the `Active` cell starts with `yes`; null when the table has no such column. */
  active: boolean | null;
  /** Whether the `Expressed` cell starts with `yes`; null when the table has no such column. */
  expressed: boolean | null;
  /** The `Record` cell as written; empty when the table has none. */
  record: string;
}

/** A genome card: a card whose frontmatter has a `genome:` mapping (TAB-0010). */
export interface Genome {
  /** Relative to the vault it was read from. */
  path: string;
  name: string;
  kind: GenomeKind;
  /** The registered project it was read from: this one, or one the hive works on. */
  project: string;
  generation: number | null;
  /** `<organism>/g<N>` or a genome card's path; null for none. */
  parent: string | null;
  /** Roles or entities, such as `software developer agent`. */
  gives_rise_to: string[];
  genes: Gene[];
}

/** A generation's seal: no `SHA256SUMS`, every hash matching, or not. */
export type Seal = "open" | "intact" | "broken";

/** A folder `organisms/<name>/g<N>/` holding `genome.hmd`. */
export interface Generation {
  number: number;
  /** The generation's `genome.hmd`. */
  path: string;
  /** `<organism>/g<N>` or a genome card's path; null for none. */
  parent: string | null;
  seal: Seal;
  /** The number of genes in its genome. */
  genes: number;
}

/** A folder `organisms/<name>/`, its generations in order. */
export interface Organism {
  name: string;
  generations: Generation[];
}

/** A run card under `organisms/<name>/g<N>/runs/`: an organism generation meeting a product gene. */
export interface Run {
  path: string;
  organism: string;
  generation: number;
  /** A product gene as `<genome>#<gene>`; null when the run names none. */
  expresses: string | null;
  /** `expressed`, `partial` or `failed` as written; null when the run names none. */
  outcome: string | null;
  title: string;
}

/** A card whose frontmatter has a `leap:` mapping: a designed configuration reached without the generations between. */
export interface Leap {
  path: string;
  name: string;
  /** As written, such as `genesis at the tag seal/genesis/g0`. */
  from: string;
  authorized: boolean;
}

/** A card under `seeds/`: genomes that worked together, the start of the next generation. */
export interface Seed {
  path: string;
  name: string;
  /** Genome card paths. */
  genomes: string[];
  note: string;
}

/** A decision entry of the Sovereign's feedback file. */
export interface Operation {
  /** Local date and time to the minute, `YYYY-MM-DDTHH:MM`. */
  time: string;
  /** The `**Operation:**` line, such as `genesis`, `leap` or `selection`; null when the entry has none. */
  operation: string | null;
  /** What the operation applies to; null when it names nothing. */
  subject: string | null;
  title: string;
}

/** A project read as biology (`GET /api/projects/{p}/hive`). */
export interface Hive {
  /** The vault holds `hive/index.hmd` or `organisms/`. */
  is_hive: boolean;
  /** From `hive/index.hmd` frontmatter. */
  sovereign: string | null;
  genomes: Genome[];
  organisms: Organism[];
  runs: Run[];
  leaps: Leap[];
  seeds: Seed[];
  operations: Operation[];
}

/** The body of `POST /api/projects/{p}/hive/seeds`. */
export interface NewSeedRequest {
  /** A slug; the card is written at `seeds/<name>.hmd`. */
  name: string;
  /** Paths of genome cards of this hive. */
  genomes: string[];
  note: string;
}

// Boards: the project's kanban.yaml boards (TAB-0011). Read-only; the files
// are the only state.

/**
 * Where a board and an issue's card disagree, or the card is missing. The
 * Kanban convention requires none of these to happen; the board shows them
 * instead of choosing a side.
 */
export type BoardCheck =
  | { kind: "missing-card" }
  | { kind: "no-column-line" }
  | { kind: "column-mismatch"; line: string }
  | { kind: "number-mismatch"; heading: string }
  | { kind: "duplicate-id" }
  | { kind: "above-last-id"; last_id: number }
  | { kind: "unquoted-id" };

/** A link of an issue card's `**Related**:` line. */
export interface BoardRelated {
  label: string;
  /** The link as the card writes it. */
  href: string;
  /** The card it leads to, relative to the vault, when it is one. */
  card: string | null;
}

/** An issue as the board lists it, with what its card adds. */
export interface BoardIssue {
  /** The persistent identifier as the board writes it, such as `0007`. */
  id: string;
  title: string;
  /** The `file` the board gives, relative to the board. */
  file: string;
  /** The card's path relative to the vault, when the vault has it. */
  card: string | null;
  /** Whether the file is under the board's `archive/`. */
  archived: boolean;
  /** The card's `**Opened**:` line. */
  opened: string | null;
  /** The card's `**Column**:` line. */
  column_line: string | null;
  related: BoardRelated[];
  /** The first paragraph of the card's *What*, on one line. */
  summary: string | null;
  checks: BoardCheck[];
}

/** A column and its issues, highest priority first. */
export interface BoardColumn {
  name: string;
  description: string;
  /** False for a column that `items` uses and `columns` does not declare. */
  declared: boolean;
  issues: BoardIssue[];
}

/** One `kanban.yaml` (`GET /api/projects/{p}/boards`). */
export interface Board {
  /** The file's path relative to the vault, such as `issues/kanban.yaml`. */
  path: string;
  title: string;
  description: string;
  last_id: number | null;
  columns: BoardColumn[];
  /** What is wrong with the board as a whole, one sentence each. */
  problems: string[];
}
