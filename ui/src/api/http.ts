import type { TabClient } from "./client";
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

/** An error answer from the API, with its status. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const enc = encodeURIComponent;

/** A card path keeps its slashes; each segment is encoded. */
function encodePath(path: string): string {
  return path.split("/").map(enc).join("/");
}

/**
 * The client over Tab's HTTP API. The discussion, event, feedback and inbox
 * paths are TAB-0004's. The person, project registration and card paths
 * are not specified yet, and are this client's assumption until they are.
 */
export class HttpClient implements TabClient {
  readonly source = "http";
  private readonly base: string;

  constructor(base = "/api") {
    this.base = base;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      init.headers = { ...init.headers, "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${this.base}${path}`, init);
    if (!response.ok) {
      throw new ApiError(response.status, `${method} ${path}: HTTP ${response.status}`);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    // The server is the authority on these shapes; they are not re-checked here.
    return (await response.json()) as T;
  }

  health(): Promise<Health> {
    return this.request("GET", "/health");
  }

  person(): Promise<Person> {
    return this.request("GET", "/person");
  }

  projects(): Promise<Project[]> {
    return this.request("GET", "/projects");
  }

  addProject(path: string): Promise<Project> {
    return this.request("POST", "/projects", { path });
  }

  removeProject(project: string): Promise<void> {
    return this.request("DELETE", `/projects/${enc(project)}`);
  }

  inbox(): Promise<Inbox> {
    return this.request("GET", "/inbox");
  }

  projectInbox(project: string): Promise<Inbox> {
    return this.request("GET", `/projects/${enc(project)}/inbox`);
  }

  discussions(project: string): Promise<DiscussionListItem[]> {
    return this.request("GET", `/projects/${enc(project)}/discussions`);
  }

  discussion(project: string, id: string): Promise<Discussion> {
    return this.request("GET", `/projects/${enc(project)}/discussions/${enc(id)}`);
  }

  events(project: string, id: string, line?: Line): Promise<Event[]> {
    const query = line === undefined ? "" : `?line=${line}`;
    return this.request("GET", `/projects/${enc(project)}/discussions/${enc(id)}/events${query}`);
  }

  postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event> {
    return this.request("POST", `/projects/${enc(project)}/discussions/${enc(id)}/feedback`, feedback);
  }

  cards(project: string): Promise<CardListItem[]> {
    return this.request("GET", `/projects/${enc(project)}/cards`);
  }

  card(project: string, path: string): Promise<Card> {
    return this.request("GET", `/projects/${enc(project)}/cards/${encodePath(path)}`);
  }

  saveCard(project: string, path: string, body: string): Promise<Card> {
    return this.request("PUT", `/projects/${enc(project)}/cards/${encodePath(path)}`, { body });
  }
}
