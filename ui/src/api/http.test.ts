import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, isNameUnset } from "./errors";
import { HttpClient } from "./http";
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
    ["discussions", () => client.discussions("tab"), "GET", "/api/projects/tab/discussions"],
    ["discussion", () => client.discussion("tab", D), "GET", `/api/projects/tab/discussions/${D}`],
    ["events", () => client.events("tab", D), "GET", `/api/projects/tab/discussions/${D}/events`],
    ["events of one line", () => client.events("tab", D, "human"), "GET", `/api/projects/tab/discussions/${D}/events?line=human`],
    ["cards", () => client.cards("tab"), "GET", "/api/projects/tab/cards"],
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
