import type { StreamHandlers, StreamScope, StreamStatus, TabClient } from "./client";
import { ApiError } from "./errors";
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

const enc = encodeURIComponent;

/** How long to wait before opening a dropped stream again: one second, doubling, at most thirty. */
export function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt));
}

/** The stream's path under the API's base. */
export function streamPath(scope: StreamScope): string {
  if (!("discussion" in scope)) return `/projects/${enc(scope.project)}/events/stream`;
  const query = scope.line === undefined ? "" : `?line=${scope.line}`;
  return `/projects/${enc(scope.project)}/discussions/${enc(scope.discussion)}/events/stream${query}`;
}

/** The parsed data of a server-sent event, or null when it is not JSON. */
function data(message: MessageEvent): unknown {
  if (typeof message.data !== "string") return null;
  try {
    return JSON.parse(message.data) as unknown;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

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

  private async request<T>(method: string, path: string, body?: Body, more: Record<string, string> = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", ...more };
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

  saveSettings(request: SettingsRequest): Promise<Settings> {
    return this.request("PUT", "/settings", { json: request });
  }

  removeProject(project: string): Promise<Project> {
    return this.request("DELETE", `/projects/${enc(project)}`);
  }

  inbox(): Promise<InboxItem[]> {
    return this.request("GET", "/inbox");
  }

  projectInbox(project: string): Promise<InboxItem[]> {
    return this.request("GET", `/projects/${enc(project)}/inbox`);
  }

  agentInbox(project: string, agent: string, discussion?: string): Promise<InboxItem[]> {
    const query = discussion === undefined ? "" : `?discussion=${enc(discussion)}`;
    return this.request("GET", `/projects/${enc(project)}/agents/${enc(agent)}/inbox${query}`);
  }

  waiting(): Promise<WaitingList[]> {
    return this.request("GET", "/waiting");
  }

  projectWaiting(project: string): Promise<WaitingList[]> {
    return this.request("GET", `/projects/${enc(project)}/waiting`);
  }

  discussions(project: string): Promise<DiscussionSummary[]> {
    return this.request("GET", `/projects/${enc(project)}/discussions`);
  }

  createDiscussion(project: string, request: NewDiscussionRequest): Promise<CreatedDiscussion> {
    return this.request("POST", `/projects/${enc(project)}/discussions`, { json: request });
  }

  joinPrompt(project: string, id: string, name: string, role: string): Promise<JoinPrompt> {
    const query = new URLSearchParams({ name, role }).toString();
    return this.request("GET", `/projects/${enc(project)}/discussions/${enc(id)}/join?${query}`);
  }

  /**
   * One `EventSource` per subscription. The browser's own retry is not
   * used: a dropped stream is closed and opened again after `backoff`, so a
   * server that stays down is not hammered, and `onStatus` says when it is
   * open again so the caller can read what it missed.
   *
   * The server names one of its events `error`, which is also the name of
   * `EventSource`'s own connection failure. They are told apart by the
   * data: the server's carries JSON, the connection's carries none.
   */
  subscribe(scope: StreamScope, handlers: StreamHandlers): () => void {
    const url = `${this.base}${streamPath(scope)}`;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let wasOpen = false;
    let stopped = false;
    const status = (s: StreamStatus, resumed = false) => {
      if (!stopped) handlers.onStatus?.(s, resumed);
    };

    // A browser without server-sent events gets no live updates; the
    // views still read on every write.
    if (typeof EventSource === "undefined") return () => undefined;

    const open = () => {
      timer = null;
      if (stopped) return;
      const es = new EventSource(url);
      source = es;
      es.addEventListener("open", () => {
        const resumed = wasOpen;
        wasOpen = true;
        attempt = 0;
        status("live", resumed);
      });
      es.addEventListener("entry", (m: MessageEvent) => {
        const event = data(m);
        if (isObject(event) && typeof event.id === "string") handlers.onEntry?.(event as unknown as Event);
      });
      es.addEventListener("diagnostic", (m: MessageEvent) => {
        const d = data(m);
        if (isObject(d) && typeof d.message === "string") handlers.onDiagnostic?.(d as unknown as StreamDiagnostic);
      });
      es.addEventListener("discussion", (m: MessageEvent) => {
        const d = data(m);
        if (isObject(d) && typeof d.discussion === "string") handlers.onDiscussion?.(d.discussion);
      });
      es.addEventListener("read_error", (m: MessageEvent) => {
        const d = data(m);
        if (isObject(d) && typeof d.error === "string") handlers.onError?.(d as unknown as StreamError);
      });
      es.addEventListener("error", () => {
        // EventSource's own event: the connection failed or dropped. The
        // server's read errors come as `read_error`.
        es.close();
        if (source === es) source = null;
        if (stopped) return;
        status("reconnecting");
        timer = setTimeout(open, backoff(attempt));
        attempt += 1;
      });
    };

    status("connecting");
    open();
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      source?.close();
      source = null;
    };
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

  sources(project: string): Promise<VaultSources> {
    return this.request("GET", `/projects/${enc(project)}/sources`);
  }

  card(project: string, path: string): Promise<Card> {
    return this.request("GET", `/projects/${enc(project)}/cards/${encodePath(path)}`);
  }

  saveCard(project: string, path: string, source: string, revision?: string): Promise<Card> {
    const over: Record<string, string> = revision === undefined ? {} : { "If-Match": `"${revision}"` };
    return this.request("PUT", `/projects/${enc(project)}/cards/${encodePath(path)}`, { text: source }, over);
  }

  runCells(project: string, request: RunRequest): Promise<RunAnswer> {
    return this.request("POST", `/projects/${enc(project)}/runs`, { json: request });
  }

  draw(engine: DiagramEngine, source: string): Promise<Drawing> {
    return this.request("POST", "/diagrams", { json: { engine, source } });
  }

  boards(project: string): Promise<Board[]> {
    return this.request("GET", `/projects/${enc(project)}/boards`);
  }

  moveIssue(project: string, request: MoveIssueRequest): Promise<Board> {
    return this.request("POST", `/projects/${enc(project)}/boards/moves`, { json: request });
  }

  hive(project: string): Promise<Hive> {
    return this.request("GET", `/projects/${enc(project)}/hive`);
  }

  createSeed(project: string, request: NewSeedRequest): Promise<Seed> {
    return this.request("POST", `/projects/${enc(project)}/hive/seeds`, { json: request });
  }
}
