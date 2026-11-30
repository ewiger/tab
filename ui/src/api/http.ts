import type { TabClient } from "./client";
import { ApiError } from "./errors";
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

const enc = encodeURIComponent;

/** A card path keeps its slashes; each segment is encoded. */
function encodePath(path: string): string {
  return path.split("/").map(enc).join("/");
}

/** What nothing answering looks like to a person. */
const UNREACHABLE = "Nothing answers at the API: start the server with `tab serve` (`tab serve --dev` beside the development UI).";

/** The `{"error": ..., "reason"?: ...}` body every error answer of the server carries. */
function errorBody(value: unknown): { error: string; reason: string | null } | null {
  if (typeof value !== "object" || value === null || !("error" in value)) return null;
  const { error } = value;
  if (typeof error !== "string") return null;
  const reason = "reason" in value && typeof value.reason === "string" ? value.reason : null;
  return { error, reason };
}

type Body = { json: unknown } | { text: string };

/**
 * The client over Tab's HTTP API, `crates/tab/src/server.rs`. The server is
 * the authority on the shapes; they are not re-checked here.
 */
export class HttpClient implements TabClient {
  readonly source = "http";
  private readonly base: string;

  constructor(base = "/api") {
    this.base = base;
  }

  private async request<T>(method: string, path: string, body?: Body): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      if ("json" in body) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body.json);
      } else {
        headers["Content-Type"] = "text/plain; charset=utf-8";
        init.body = body.text;
      }
    }

    let response: Response;
    try {
      response = await fetch(`${this.base}${path}`, init);
    } catch {
      throw new ApiError(0, UNREACHABLE);
    }

    let parsed: unknown = undefined;
    let isJson = false;
    try {
      parsed = await response.json();
      isJson = true;
    } catch {
      // Not JSON: an empty body, or something other than the Tab server answered.
    }

    if (!response.ok) {
      const error = isJson ? errorBody(parsed) : null;
      if (error !== null) throw new ApiError(response.status, error.error, error.reason);
      // The Tab server answers every error in JSON. A bare 5xx comes from the
      // development proxy when nothing listens behind it.
      if (response.status >= 500) throw new ApiError(0, UNREACHABLE);
      throw new ApiError(response.status, `${method} ${this.base}${path}: HTTP ${response.status}`);
    }
    if (!isJson) {
      throw new ApiError(response.status, `${method} ${this.base}${path}: the answer is not JSON`);
    }
    return parsed as T;
  }

  health(): Promise<Health> {
    return this.request("GET", "/health");
  }

  settings(): Promise<Settings> {
    return this.request("GET", "/settings");
  }

  projects(): Promise<Project[]> {
    return this.request("GET", "/projects");
  }

  addProject(request: AddProjectRequest): Promise<Project> {
    return this.request("POST", "/projects", { json: request });
  }

  removeProject(project: string): Promise<RegisteredProject> {
    return this.request("DELETE", `/projects/${enc(project)}`);
  }

  inbox(): Promise<InboxItem[]> {
    return this.request("GET", "/inbox");
  }

  projectInbox(project: string): Promise<InboxItem[]> {
    return this.request("GET", `/projects/${enc(project)}/inbox`);
  }

  discussions(project: string): Promise<DiscussionSummary[]> {
    return this.request("GET", `/projects/${enc(project)}/discussions`);
  }

  discussion(project: string, id: string): Promise<DiscussionDetail> {
    return this.request("GET", `/projects/${enc(project)}/discussions/${enc(id)}`);
  }

  events(project: string, id: string, line?: Line): Promise<Event[]> {
    const query = line === undefined ? "" : `?line=${line}`;
    return this.request("GET", `/projects/${enc(project)}/discussions/${enc(id)}/events${query}`);
  }

  postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event> {
    return this.request("POST", `/projects/${enc(project)}/discussions/${enc(id)}/feedback`, { json: feedback });
  }

  cards(project: string): Promise<CardListItem[]> {
    return this.request("GET", `/projects/${enc(project)}/cards`);
  }

  card(project: string, path: string): Promise<Card> {
    return this.request("GET", `/projects/${enc(project)}/cards/${encodePath(path)}`);
  }

  saveCard(project: string, path: string, source: string): Promise<Card> {
    return this.request("PUT", `/projects/${enc(project)}/cards/${encodePath(path)}`, { text: source });
  }
}
