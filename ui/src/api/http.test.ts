import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, isNameUnset } from "./errors";
import { HttpClient, backoff } from "./http";
import type { Event } from "./types";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

let calls: Call[];
let answer: () => Promise<Response>;

function json(status: number, value: unknown): () => Promise<Response> {
  return () => Promise.resolve(new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  calls = [];
  answer = json(200, {});
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: { ...(init.headers as Record<string, string> | undefined) },
      body: typeof init.body === "string" ? init.body : undefined,
    });
    return answer();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const D = "2026-11-29-ui-shell-01";

const event: Event = {
  id: `${D}/jo/6`,
  discussion: D,
  line: "human",
  author: "jo",
  ordinal: 6,
  at: "2026-11-30T09:00",
  subject: "s",
  to: ["Alice"],
  re: null,
  re_text: null,
  kind: "note",
  body: "",
  source: { path: "feedback/jo.hmd", first_line: 40, last_line: 44 },
};

describe("the HTTP client's routes", () => {
  const client = new HttpClient();

  it.each<[string, () => Promise<unknown>, string, string]>([
    ["health", () => client.health(), "GET", "/api/health"],
    ["settings", () => client.settings(), "GET", "/api/settings"],
    ["projects", () => client.projects(), "GET", "/api/projects"],
    ["removeProject", () => client.removeProject("my project"), "DELETE", "/api/projects/my%20project"],
    ["inbox", () => client.inbox(), "GET", "/api/inbox"],
    ["projectInbox", () => client.projectInbox("tab"), "GET", "/api/projects/tab/inbox"],
    ["agentInbox", () => client.agentInbox("tab", "bob"), "GET", "/api/projects/tab/agents/bob/inbox"],
    ["agentInbox in one discussion", () => client.agentInbox("tab", "bob", D), "GET", `/api/projects/tab/agents/bob/inbox?discussion=${D}`],
    ["discussions", () => client.discussions("tab"), "GET", "/api/projects/tab/discussions"],
    ["discussion", () => client.discussion("tab", D), "GET", `/api/projects/tab/discussions/${D}`],
    ["events", () => client.events("tab", D), "GET", `/api/projects/tab/discussions/${D}/events`],
    ["events of one line", () => client.events("tab", D, "human"), "GET", `/api/projects/tab/discussions/${D}/events?line=human`],
    ["cards", () => client.cards("tab"), "GET", "/api/projects/tab/cards"],
    ["sources", () => client.sources("tab"), "GET", "/api/projects/tab/sources"],
    ["card", () => client.card("tab", "wiki/a b.hmd"), "GET", "/api/projects/tab/cards/wiki/a%20b.hmd"],
  ])("%s", async (_, call, method, url) => {
    answer = json(200, { ok: true });
    await expect(call()).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ url, method, headers: { Accept: "application/json" }, body: undefined }]);
  });

  it("registers a project with a JSON body", async () => {
    const project = { name: "demo", path: "/r/demo", vault: "/r/demo/doc", status: "ok", waiting: 0 };
    answer = json(201, project);
    await expect(client.addProject({ path: "/r/demo", name: "demo" })).resolves.toEqual(project);
    expect(calls[0]?.url).toBe("/api/projects");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ path: "/r/demo", name: "demo" });
  });

  it("posts feedback as JSON and returns the event read back", async () => {
    answer = json(201, event);
    const sent = { author: "jo", to: ["Alice"], re: `${D}/alice/2`, kind: "decision" as const, subject: "s", body: "b" };
    await expect(client.postFeedback("tab", D, sent)).resolves.toEqual(event);
    expect(calls[0]?.url).toBe(`/api/projects/tab/discussions/${D}/feedback`);
    expect(calls[0]?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual(sent);
  });

  it("saves a card by sending its raw source, not JSON", async () => {
    const card = { path: "a.hmd", name: "a", title: "A", source: "# A\n", references: [], backlinks: [] };
    answer = json(200, card);
    await expect(client.saveCard("tab", "notes/a.hmd", "---\nx: 1\n---\n# A\n")).resolves.toEqual(card);
    expect(calls[0]?.url).toBe("/api/projects/tab/cards/notes/a.hmd");
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.headers["Content-Type"]).toBe("text/plain; charset=utf-8");
    expect(calls[0]?.body).toBe("---\nx: 1\n---\n# A\n");
  });

  it("uses another base when given one", async () => {
    await new HttpClient("http://127.0.0.1:7340/api").health();
    expect(calls[0]?.url).toBe("http://127.0.0.1:7340/api/health");
  });

  it("asks for a drawing and a run, and saves over the text it started from", async () => {
    answer = json(200, {});
    await client.draw("d2", "a");
    await client.runCells("tab", { path: "a.hmd", source: "" });
    await client.saveCard("tab", "a.hmd", "b", "abc");
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "/api/diagrams", '{"engine":"d2","source":"a"}'],
      ["POST", "/api/projects/tab/runs", '{"path":"a.hmd","source":""}'],
      ["PUT", "/api/projects/tab/cards/a.hmd", "b"],
    ]);
    expect(calls[2]?.headers["If-Match"]).toBe('"abc"');
  });
});

describe("the HTTP client's errors", () => {
  const client = new HttpClient();

  async function failure(call: () => Promise<unknown>): Promise<ApiError> {
    const error: unknown = await call().then(
      () => null,
      (e: unknown) => e,
    );
    if (!(error instanceof ApiError)) throw new Error(`expected an ApiError, got ${String(error)}`);
    return error;
  }

  it("carries the server's message and status when the name is not set", async () => {
    answer = json(409, { error: "the person's name is not set; set it with `tab settings set name NAME`" });
    const error = await failure(() => client.inbox());
    expect(error.status).toBe(409);
    expect(error.message).toContain("tab settings set name NAME");
    expect(isNameUnset(error)).toBe(true);
    expect(error.unreachable).toBe(false);
  });

  it("tells another 409 from the unset name", async () => {
    answer = json(409, { error: "project novault has no vault at its root or in doc/" });
    const error = await failure(() => client.cards("novault"));
    expect(error.status).toBe(409);
    expect(isNameUnset(error)).toBe(false);
    expect(error.message).toBe("project novault has no vault at its root or in doc/");
  });

  it("keeps a refused card write's reason", async () => {
    answer = json(403, { error: 'refused "../x.hmd": it leaves the vault', reason: "parent-component" });
    const error = await failure(() => client.saveCard("tab", "../x.hmd", "x"));
    expect(error.status).toBe(403);
    expect(error.reason).toBe("parent-component");
  });

  it.each([400, 403, 404, 500])("surfaces the message of a %i", async (status) => {
    answer = json(status, { error: `failure ${status}` });
    const error = await failure(() => client.projects());
    expect(error.status).toBe(status);
    expect(error.message).toBe(`failure ${status}`);
    expect(error.reason).toBeNull();
  });

  it("reports a server that does not answer", async () => {
    answer = () => Promise.reject(new TypeError("Failed to fetch"));
    const error = await failure(() => client.health());
    expect(error.unreachable).toBe(true);
    expect(error.message).toContain("tab serve");
  });

  it("reports the development proxy's bare 5xx as a server that does not answer", async () => {
    answer = () => Promise.resolve(new Response("", { status: 502 }));
    const error = await failure(() => client.health());
    expect(error.unreachable).toBe(true);
  });

  it("names the request when an error has no JSON body", async () => {
    answer = () => Promise.resolve(new Response("nope", { status: 404 }));
    const error = await failure(() => client.card("tab", "a.hmd"));
    expect(error.status).toBe(404);
    expect(error.message).toBe("GET /api/projects/tab/cards/a.hmd: HTTP 404");
  });

  it("refuses a success that is not JSON", async () => {
    answer = () => Promise.resolve(new Response("<html>", { status: 200 }));
    const error = await failure(() => client.projects());
    expect(error.status).toBe(200);
    expect(error.message).toContain("not JSON");
  });
});

describe("the HTTP client's newer routes", () => {
  const client = new HttpClient();

  it.each<[string, () => Promise<unknown>, string, string]>([
    ["waiting", () => client.waiting(), "GET", "/api/waiting"],
    ["projectWaiting", () => client.projectWaiting("tab"), "GET", "/api/projects/tab/waiting"],
    ["joinPrompt", () => client.joinPrompt("tab", D, "dave", "the relay & more"), "GET", `/api/projects/tab/discussions/${D}/join?name=dave&role=the+relay+%26+more`],
    ["hive", () => client.hive("my hive"), "GET", "/api/projects/my%20hive/hive"],
    ["boards", () => client.boards("my board"), "GET", "/api/projects/my%20board/boards"],
  ])("%s", async (_, call, method, url) => {
    answer = json(200, { ok: true });
    await expect(call()).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ url, method, headers: { Accept: "application/json" }, body: undefined }]);
  });

  it("sends a move as JSON", async () => {
    answer = json(200, {});
    const move = { board: "issues", issue: "0001", from: "todo", to: "doing", before: null };
    await client.moveIssue("tab", move);
    expect(calls).toEqual([
      {
        url: "/api/projects/tab/boards/moves",
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(move),
      },
    ]);
  });

  it("creates a discussion with a JSON body", async () => {
    answer = json(201, { id: "2026-11-30-x-01", folder: "doc/discussion/2026-11-30-x-01", warnings: [] });
    await client.createDiscussion("tab", { slug: "x", goal: "g", orchestrator: "alice" });
    expect(calls[0]?.url).toBe("/api/projects/tab/discussions");
    expect(calls[0]?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ slug: "x", goal: "g", orchestrator: "alice" });
  });

  it("assembles a seed with a JSON body", async () => {
    const seed = { path: "seeds/pair.hmd", name: "pair", genomes: ["organisms/ada/g0/genome.hmd"], note: "n" };
    answer = json(201, seed);
    await expect(client.createSeed("hive", { name: "pair", genomes: seed.genomes, note: "n" })).resolves.toEqual(seed);
    expect(calls[0]?.url).toBe("/api/projects/hive/hive/seeds");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ name: "pair", genomes: seed.genomes, note: "n" });
  });

  it("carries a refused seed's status", async () => {
    answer = json(409, { error: "the seed pair already exists at seeds/pair.hmd" });
    const error: unknown = await client.createSeed("hive", { name: "pair", genomes: [], note: "" }).catch((e: unknown) => e);
    expect(error instanceof ApiError && error.status).toBe(409);
    expect(error instanceof ApiError && error.message).toContain("already exists");
  });

  it("sets the name with PUT", async () => {
    answer = json(200, { name: "jo" });
    await expect(client.saveSettings({ name: "jo" })).resolves.toEqual({ name: "jo" });
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.url).toBe("/api/settings");
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ name: "jo" });
  });
});

/** Enough of `EventSource` to drive the client: the test opens, sends and fails it. */
class FakeEventSource extends EventTarget {
  static all: FakeEventSource[] = [];
  readonly url: string;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.all.push(this);
  }

  close() {
    this.closed = true;
  }

  open() {
    this.dispatchEvent(new globalThis.Event("open"));
  }

  send(type: string, value: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(value) }));
  }

  fail() {
    this.dispatchEvent(new globalThis.Event("error"));
  }
}

describe("the HTTP client's streams", () => {
  beforeEach(() => {
    FakeEventSource.all = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the project's or the discussion's stream", () => {
    const client = new HttpClient();
    client.subscribe({ project: "my project" }, {})();
    client.subscribe({ project: "tab", discussion: D, line: "agent" }, {})();
    expect(FakeEventSource.all.map((s) => s.url)).toEqual([
      "/api/projects/my%20project/events/stream",
      `/api/projects/tab/discussions/${D}/events/stream?line=agent`,
    ]);
    expect(FakeEventSource.all.every((s) => s.closed)).toBe(true);
  });

  it("delivers entries, diagnostics, new discussions and the server's errors", () => {
    const seen: string[] = [];
    const stop = new HttpClient().subscribe(
      { project: "tab" },
      {
        onEntry: (e) => seen.push(`entry ${e.id}`),
        onDiagnostic: (d) => seen.push(`diagnostic ${d.discussion} ${d.kind}`),
        onDiscussion: (id) => seen.push(`discussion ${id}`),
        onError: (e) => seen.push(`error ${e.discussion ?? "-"} ${e.error}`),
        onStatus: (s, resumed) => seen.push(`status ${s}${resumed ? " resumed" : ""}`),
      },
    );
    const source = FakeEventSource.all[0];
    if (source === undefined) throw new Error("no stream");
    source.open();
    source.send("entry", event);
    source.send("diagnostic", { discussion: D, kind: "entry_rewritten", path: "a.hmd", line: 3, event: null, message: "m" });
    source.send("discussion", { discussion: "2026-11-30-new-01" });
    source.send("read_error", { discussion: null, error: "cannot list the discussions" });
    expect(seen).toEqual([
      "status connecting",
      "status live",
      `entry ${event.id}`,
      `diagnostic ${D} entry_rewritten`,
      "discussion 2026-11-30-new-01",
      "error - cannot list the discussions",
    ]);
    // The server's own `error` event does not close the stream.
    expect(source.closed).toBe(false);
    stop();
    expect(source.closed).toBe(true);
  });

  it("opens a dropped stream again with backoff, and says it resumed", () => {
    const statuses: string[] = [];
    const stop = new HttpClient().subscribe({ project: "tab" }, { onStatus: (s, resumed) => statuses.push(`${s}${resumed ? " resumed" : ""}`) });
    FakeEventSource.all[0]?.open();
    FakeEventSource.all[0]?.fail();
    expect(FakeEventSource.all[0]?.closed).toBe(true);
    expect(statuses.at(-1)).toBe("reconnecting");

    vi.advanceTimersByTime(999);
    expect(FakeEventSource.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.all).toHaveLength(2);
    FakeEventSource.all[1]?.fail();
    vi.advanceTimersByTime(1999);
    expect(FakeEventSource.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.all).toHaveLength(3);
    FakeEventSource.all[2]?.open();
    expect(statuses).toEqual(["connecting", "live", "reconnecting", "reconnecting", "live resumed"]);

    stop();
    FakeEventSource.all[2]?.fail();
    vi.advanceTimersByTime(60_000);
    expect(FakeEventSource.all).toHaveLength(3);
  });

  it("waits at most thirty seconds between attempts", () => {
    expect([0, 1, 2, 5, 10].map(backoff)).toEqual([1000, 2000, 4000, 30_000, 30_000]);
  });
});
