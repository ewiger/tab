import type {
  AddProjectRequest,
  Board,
  Card,
  CardListItem,
  CreatedDiscussion,
  DiscussionDetail,
  DiscussionSummary,
  Event,
  FeedbackRequest,
  Health,
  Hive,
  InboxItem,
  JoinPrompt,
  Line,
  MoveIssueRequest,
  NewDiscussionRequest,
  NewSeedRequest,
  Project,
  Seed,
  Settings,
  SettingsRequest,
  StreamDiagnostic,
  StreamError,
  WaitingList,
  VaultSources,
  DiagramEngine,
  Drawing,
  RunAnswer,
  RunRequest,
} from "./types";

/** Where a stream stands: opening, open, or waiting to open again after it dropped. */
export type StreamStatus = "connecting" | "live" | "reconnecting";

/** What a stream delivers. Every handler is optional. */
export interface StreamHandlers {
  /** A new entry; its `discussion` names the session. */
  onEntry?: (event: Event) => void;
  /** A rewrite, a removal or a shrunk file the reader found. */
  onDiagnostic?: (diagnostic: StreamDiagnostic) => void;
  /** A new discussion folder appeared (the project stream only). */
  onDiscussion?: (discussion: string) => void;
  /** A read failed; sent once until the reads succeed again. */
  onError?: (error: StreamError) => void;
  /**
   * The stream's state changed. `resumed` is true when it is open again
   * after a drop: the server sends nothing old, so what happened in between
   * must be read again.
   */
  onStatus?: (status: StreamStatus, resumed: boolean) => void;
}

/** What to follow: every discussion of a project, or one discussion, of one line or both. */
export type StreamScope = { project: string } | { project: string; discussion: string; line?: Line };

/**
 * Everything the UI asks of the system, one method per endpoint of the API.
 * Components reach data only through this interface, so the fixtures and
 * the HTTP API are interchangeable. Every failure is an `ApiError`.
 */
export interface TabClient {
  /** Which implementation this is, shown in About. */
  readonly source: "fixtures" | "http";

  /** `GET /api/health` */
  health(): Promise<Health>;
  /** `GET /api/settings` */
  settings(): Promise<Settings>;
  /** `PUT /api/settings`: sets the name the person writes feedback as. */
  saveSettings(request: SettingsRequest): Promise<Settings>;

  /** `GET /api/projects`, with each project's waiting count, latest entry and recent sessions. */
  projects(): Promise<Project[]>;
  /** `POST /api/projects` */
  addProject(request: AddProjectRequest): Promise<Project>;
  /** `DELETE /api/projects/{p}`; the files stay. Answers the project as it was listed. */
  removeProject(project: string): Promise<Project>;

  /** `GET /api/inbox`: every project's waiting items, newest first. */
  inbox(): Promise<InboxItem[]>;
  /** `GET /api/projects/{p}/inbox` */
  projectInbox(project: string): Promise<InboxItem[]>;
  /** `GET /api/projects/{p}/agents/{name}/inbox`: what waits on an agent, newest first; in one discussion when `discussion` is given. */
  agentInbox(project: string, agent: string, discussion?: string): Promise<InboxItem[]>;
  /** `GET /api/waiting`: every project's summaries' *Waiting on* lists. */
  waiting(): Promise<WaitingList[]>;
  /** `GET /api/projects/{p}/waiting` */
  projectWaiting(project: string): Promise<WaitingList[]>;

  /** `GET /api/projects/{p}/discussions`, newest first. */
  discussions(project: string): Promise<DiscussionSummary[]>;
  /** `POST /api/projects/{p}/discussions` */
  createDiscussion(project: string, request: NewDiscussionRequest): Promise<CreatedDiscussion>;
  /** `GET /api/projects/{p}/discussions/{id}` */
  discussion(project: string, id: string): Promise<DiscussionDetail>;
  /** `GET /api/projects/{p}/discussions/{id}/events`, in stream order; one line only when `line` is given. */
  events(project: string, id: string, line?: Line): Promise<Event[]>;
  /** `POST /api/projects/{p}/discussions/{id}/feedback`: appends the person's entry and returns it as read back. */
  postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event>;
  /** `GET /api/projects/{p}/discussions/{id}/join`: the prompt that brings a new agent in; writes nothing. */
  joinPrompt(project: string, id: string, name: string, role: string): Promise<JoinPrompt>;

  /**
   * Follows new events as they are written: `GET /api/projects/{p}/events/stream`,
   * or `.../discussions/{id}/events/stream` for one discussion. Nothing old
   * is delivered. A dropped stream opens again with backoff. Returns the
   * function that stops it.
   */
  subscribe(scope: StreamScope, handlers: StreamHandlers): () => void;

  /** `GET /api/projects/{p}/cards`, by path. */
  cards(project: string): Promise<CardListItem[]>;
  /** `GET /api/projects/{p}/sources`: the text of every card, so that one can be shown with the cards it embeds. */
  sources(project: string): Promise<VaultSources>;
  /** `GET /api/projects/{p}/cards/{path}` */
  card(project: string, path: string): Promise<Card>;
  /** `PUT /api/projects/{p}/cards/{path}` with the whole source; creates the card if it is missing. With the SHA-256 of the text it started from it is refused, 409, once the card has changed. */
  saveCard(project: string, path: string, source: string, revision?: string): Promise<Card>;
  /** `POST /api/projects/{p}/runs`: runs HQL cells of a card, and writes nothing. */
  runCells(project: string, request: RunRequest): Promise<RunAnswer>;
  /** `POST /api/diagrams` */
  draw(engine: DiagramEngine, source: string): Promise<Drawing>;

  /** `GET /api/projects/{p}/boards`: the project's boards, by path; none when no card is typed as an issue. */
  boards(project: string): Promise<Board[]>;
  /** `POST /api/projects/{p}/boards/moves`: moves an issue, in its card's frontmatter, and answers the board as read back. */
  moveIssue(project: string, request: MoveIssueRequest): Promise<Board>;

  /** `GET /api/projects/{p}/hive`: the project read as biology. */
  hive(project: string): Promise<Hive>;
  /** `POST /api/projects/{p}/hive/seeds`: writes `seeds/<name>.hmd` and answers the seed as read back. */
  createSeed(project: string, request: NewSeedRequest): Promise<Seed>;
}
