import type {
  AddProjectRequest,
  Card,
  CardListItem,
  DiscussionDetail,
  DiscussionSummary,
  Event,
  FeedbackRequest,
  Health,
  InboxItem,
  Line,
  Project,
  RegisteredProject,
  Settings,
} from "./types";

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

  /** `GET /api/projects` */
  projects(): Promise<Project[]>;
  /** `POST /api/projects` */
  addProject(request: AddProjectRequest): Promise<Project>;
  /** `DELETE /api/projects/{p}`; the files stay. */
  removeProject(project: string): Promise<RegisteredProject>;

  /** `GET /api/inbox`: every project's waiting items, newest first. */
  inbox(): Promise<InboxItem[]>;
  /** `GET /api/projects/{p}/inbox` */
  projectInbox(project: string): Promise<InboxItem[]>;

  /** `GET /api/projects/{p}/discussions`, newest first. */
  discussions(project: string): Promise<DiscussionSummary[]>;
  /** `GET /api/projects/{p}/discussions/{id}` */
  discussion(project: string, id: string): Promise<DiscussionDetail>;
  /** `GET /api/projects/{p}/discussions/{id}/events`, in stream order; one line only when `line` is given. */
  events(project: string, id: string, line?: Line): Promise<Event[]>;
  /** `POST /api/projects/{p}/discussions/{id}/feedback`: appends the person's entry and returns it as read back. */
  postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event>;

  /** `GET /api/projects/{p}/cards`, by path. */
  cards(project: string): Promise<CardListItem[]>;
  /** `GET /api/projects/{p}/cards/{path}` */
  card(project: string, path: string): Promise<Card>;
  /** `PUT /api/projects/{p}/cards/{path}` with the whole source; creates the card if it is missing. */
  saveCard(project: string, path: string, source: string): Promise<Card>;
}
