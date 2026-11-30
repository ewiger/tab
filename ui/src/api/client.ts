import type {
  Card,
  CardListItem,
  Discussion,
  DiscussionListItem,
  Event,
  FeedbackRequest,
  Health,
  Inbox,
  Line,
  Person,
  Project,
} from "./types";

/**
 * Everything the UI asks of the system. Components reach data only through
 * this interface, so the fixtures and the HTTP API are interchangeable.
 */
export interface TabClient {
  /** Which implementation this is, shown in About. */
  readonly source: "fixtures" | "http";

  health(): Promise<Health>;
  person(): Promise<Person>;

  projects(): Promise<Project[]>;
  addProject(path: string): Promise<Project>;
  removeProject(project: string): Promise<void>;

  /** Every project's waiting items. */
  inbox(): Promise<Inbox>;
  /** One project's waiting items. */
  projectInbox(project: string): Promise<Inbox>;

  /** Newest first. */
  discussions(project: string): Promise<DiscussionListItem[]>;
  discussion(project: string, id: string): Promise<Discussion>;
  /** In stream order; one line only when `line` is given. */
  events(project: string, id: string, line?: Line): Promise<Event[]>;
  /** Appends the person's entry and returns it as an event. */
  postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event>;

  cards(project: string): Promise<CardListItem[]>;
  card(project: string, path: string): Promise<Card>;
  saveCard(project: string, path: string, body: string): Promise<Card>;
}
