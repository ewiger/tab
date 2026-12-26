import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FixtureClient } from "../api/fixture";
import { askable, STATUS_SUBJECT, statusFolder, statusRequest, statusThreads } from "../api/status";
import type { CardListItem, Event, Participant } from "../api/types";
import { App } from "../App";
import { hrefFor, parseRoute } from "../lib/router";

const SESSION = "2026-11-30-ui-shell-01";
const RELAY = "2026-11-30-relay-poc-01";
const EVENING = () => new Date(2026, 10, 30, 23, 0);

function openAt(hash: string, client = new FixtureClient()) {
  window.location.hash = hash;
  const post = vi.spyOn(client, "postFeedback");
  return { client, post, ...render(<App client={client} now={EVENING} />) };
}

async function askButton(name = "Ask Alice for a status"): Promise<HTMLButtonElement> {
  const button = await screen.findByRole("button", { name });
  if (!(button instanceof HTMLButtonElement)) throw new Error("not a button");
  return button;
}

/** The fixtures, with the orchestrators' roles taken away. */
class NoOrchestrator extends FixtureClient {
  override async discussions(project: string) {
    const list = await super.discussions(project);
    return list.map((d) => ({ ...d, participants: d.participants.map((p): Participant => (p.kind === "agent" ? { ...p, role: "the parser" } : p)) }));
  }
}

describe("the Status route", () => {
  it("has a report and a log, and old Activity links open the log", () => {
    expect(parseRoute("#/p/tab/status")).toEqual({ screen: "status", project: "tab", view: "report", show: "all" });
    expect(parseRoute("#/p/tab/activity")).toEqual({ screen: "status", project: "tab", view: "log", show: "all" });
    expect(parseRoute("#/p/tab/status/nope").screen).toBe("missing");
    for (const hash of ["#/p/tab/status", "#/p/tab/status/log", "#/p/tab/status/log?show=status"]) expect(hrefFor(parseRoute(hash))).toBe(hash);
  });

  it("is one menu entry, for the report, the log, and an old Activity link", async () => {
    openAt("#/p/tab/activity");
    expect(await screen.findByRole("table", { name: "Timeline" })).toBeTruthy();
    const menu = screen.getByRole("navigation", { name: "Project menu" });
    expect(within(menu).queryByRole("link", { name: "Activity" })).toBeNull();
    expect(within(menu).getByRole("link", { name: "Status" }).getAttribute("aria-current")).toBe("page");
    await userEvent.click(screen.getByRole("link", { name: "Report" }));
    expect(await screen.findByRole("heading", { name: "Where we stand" })).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Timeline" })).toBeNull();
  });

  it("opens with g t, and its log with g a; both are listed", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/inbox");
    await screen.findByRole("navigation", { name: "Project menu" });
    await user.keyboard("gt");
    expect(window.location.hash).toBe("#/p/tab/status");
    await user.keyboard("ga");
    expect(window.location.hash).toBe("#/p/tab/status/log");
    await user.keyboard("?");
    const rows = within(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).getAllByRole("row").map((r) => r.textContent);
    expect(rows.slice(2, 8)).toEqual(["gbBoards", "gkKnowledge", "gsSessions", "giInbox", "gtStatus", "gaThe log of activity, in Status"]);
  });
});

describe("asking for a status", () => {
  it("writes nothing when the page opens or the files are read again", async () => {
    const { client, post } = openAt("#/p/tab/status");
    await askButton();
    const cards = vi.spyOn(client, "card");
    await userEvent.click(await screen.findByRole("button", { name: "Read the files again" }));
    await waitFor(() => expect(cards).toHaveBeenCalledWith("tab", "status/index.hmd"));
    expect(screen.getByText("Nobody has asked for a status yet.")).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it("writes one question to the orchestrator of the most recently active session, and not a second one", async () => {
    const { client, post } = openAt("#/p/tab/status");
    await userEvent.dblClick(await askButton());

    const waiting = await screen.findByRole("status", { name: "Unanswered question" });
    expect(waiting.textContent).toContain("Jo asked Alice at 22:51");
    expect(waiting.textContent).toContain("Tab does not run agents");
    expect((await askButton()).disabled).toBe(true);
    await userEvent.click(await askButton());

    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("tab", SESSION, statusRequest("jo", "Alice"));
    const written = (await client.events("tab", SESSION, "human")).filter((e) => e.subject === STATUS_SUBJECT);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ to: ["Alice"], kind: "question", line: "human", re: null });
  });

  it("does not ask when the question is already there and the page has not heard of it", async () => {
    const client = new FixtureClient();
    const { post } = openAt("#/p/tab/status", client);
    const button = await askButton();
    // Written elsewhere, with the stream down.
    const read = client.events.bind(client);
    const question = { ...(await read("tab", SESSION))[1], id: `${SESSION}/jo/9`, re: null, to: ["Alice"], kind: "question", subject: STATUS_SUBJECT } as Event;
    vi.spyOn(client, "events").mockImplementation(async (p, id, line) => [...(await read(p, id, line)), question]);
    await userEvent.click(button);
    expect(await screen.findByRole("status", { name: "Unanswered question" })).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it("shows the answer when it arrives, and can then ask again", async () => {
    const { client } = openAt("#/p/tab/status");
    await userEvent.click(await askButton());
    await screen.findByRole("status", { name: "Unanswered question" });
    const question = (await client.events("tab", SESSION, "human")).at(-1);

    act(() => {
      client.push("tab", SESSION, { author: "bob", subject: "Not mine to say", to: ["Jo"], re: question?.id });
      client.push("tab", SESSION, { author: "alice", subject: "Something else", to: ["Jo"] });
    });
    expect(screen.getByRole("status", { name: "Unanswered question" })).toBeTruthy();

    act(() => {
      client.push("tab", SESSION, { author: "alice", subject: "Two passes done", to: ["Jo"], body: "The composer is **blocked** on you.", re: question?.id });
    });
    expect(await screen.findByRole("heading", { name: "Two passes done" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Unanswered question" })).toBeNull();
    expect((await askButton()).disabled).toBe(false);

    // The earlier answer stays in view while the next question waits.
    await userEvent.click(await askButton());
    expect(await screen.findByRole("status", { name: "Unanswered question" })).toBeTruthy();
    expect(screen.getByText("The last answer, to an earlier question")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Two passes done" })).toBeTruthy();

    // And the log shows the questions and answers alone.
    await userEvent.click(screen.getByRole("link", { name: "All 2 status questions, in the log" }));
    const timeline = await screen.findByRole("table", { name: "Timeline" });
    expect(timeline.querySelectorAll(".timeline__event")).toHaveLength(3);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Show" }), "all");
    expect(timeline.querySelectorAll(".timeline__event").length).toBeGreaterThan(3);
  });

  it("asks in the session the person picks, and keeps the pick while others are active", async () => {
    const { client, post } = openAt("#/p/tab/status");
    await askButton();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Session to ask in" }), RELAY);
    act(() => {
      client.push("tab", SESSION, { author: "bob", subject: "Busy here", to: ["Alice"] });
    });
    await userEvent.click(await askButton("Ask Dave for a status"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("tab", RELAY, statusRequest("jo", "Dave")));
    await screen.findByRole("status", { name: "Unanswered question" });
    // The unanswered question is Dave's; Alice can still be asked.
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Session to ask in" }), SESSION);
    expect((await askButton()).disabled).toBe(false);
  });

  it("says so when no agent is an orchestrator, and offers no other agent", async () => {
    const { post } = openAt("#/p/tab/status", new NoOrchestrator());
    const button = await askButton("Ask for a status");
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/no session of this project has an agent whose role is orchestrator/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ask Alice/ })).toBeNull();
    await userEvent.click(button);
    expect(post).not.toHaveBeenCalled();
  });

  it("asks for the name first when it is not set, and shows a refusal", async () => {
    const view = openAt("#/p/tab/status", new FixtureClient({ name: null }));
    await screen.findByRole("heading", { name: "From the orchestrator" });
    await waitFor(() => expect(screen.getAllByText(/Tab does not know your name yet/).length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /for a status/ })).toBeNull();
    view.unmount();

    const { post } = openAt("#/p/tab/status");
    post.mockRejectedValueOnce(new Error("the folder is read-only"));
    await userEvent.click(await askButton());
    expect((await screen.findByRole("alert")).textContent).toContain("The question was not written: the folder is read-only");
    expect((await askButton()).disabled).toBe(false);
  });
});

describe("the status folder", () => {
  it("shows the folder note, and links to the other cards", async () => {
    openAt("#/p/tab/status");
    expect(await screen.findByText(/one tracker per thing that ships/)).toBeTruthy();
    const cards = screen.getByRole("navigation", { name: "Status cards" });
    expect(within(cards).getByRole("link", { name: "UI status" }).getAttribute("href")).toBe("#/p/tab/knowledge/status/ui.hmd");
    expect(screen.getByRole("link", { name: "The UI" }).getAttribute("href")).toBe("#/p/tab/knowledge/status/ui.hmd");
  });

  it("says so when the project has none, or the folder has no note", async () => {
    const client = new FixtureClient();
    openAt("#/p/garden/status", client);
    expect(await screen.findByText(/This project has no status folder/)).toBeTruthy();
    await client.saveCard("garden", "docs/status/beds.hmd", "# The beds\n");
    await userEvent.click(screen.getByRole("button", { name: "Read the files again" }));
    expect(await screen.findByRole("link", { name: "The beds" })).toBeTruthy();
    expect(screen.getByText(/has no folder note/)).toBeTruthy();
  });

  it("is the one nearest the vault's root, wherever that is", () => {
    const cards = ["a/b/status/index.hmd", "doc/status/index.hmd", "doc/status/deep/x.hmd", "doc/status.hmd"].map((path): CardListItem => ({ path, name: "", title: path }));
    const found = statusFolder(cards);
    expect(found?.path).toBe("doc/status");
    expect(found?.note?.path).toBe("doc/status/index.hmd");
    expect(found?.cards.map((c) => c.path)).toEqual(["doc/status/deep/x.hmd"]);
    expect(statusFolder([])).toBeNull();
  });
});

describe("reading the status questions", () => {
  const base = { discussion: "s", ordinal: 1, body: "", source: { path: "", first_line: 0, last_line: 0 }, re: null, re_text: null };
  const question = (id: string, at: string): Event => ({ ...base, id, at, line: "human", author: "jo", to: ["Alice"], kind: "question", subject: STATUS_SUBJECT });
  const answer = (at: string, re_text: string): Event => ({ ...base, id: `a${at}`, at, line: "agent", author: "alice", to: ["Jo"], kind: null, subject: "x", re_text });

  it("reads a Re the reader could not resolve, for the latest entry it can mean", () => {
    const first = question("q1", "2026-11-29T09:00");
    const second = question("q2", "2026-11-30T09:00");
    const threads = statusThreads([first, second, answer("2026-11-30T09:05", "Jo 09:00")]);
    expect(threads.map((t) => [t.question.id, t.answers.length])).toEqual([["q2", 1], ["q1", 0]]);
  });

  it("does not guess between two entries of the same minute", () => {
    const at = "2026-11-30T09:00";
    const note: Event = { ...question("n", at), subject: "Another thing", kind: "note" };
    expect(statusThreads([question("q", at), note, answer("2026-11-30T09:05", "Jo 09:00")])[0]?.answers).toEqual([]);
  });

  it("asks only in sessions that take feedback", async () => {
    const list = await new FixtureClient().discussions("tab");
    expect(askable(list.map((d) => ({ ...d, waiting_on: [] }))).map((t) => t.orchestrator.name)).toEqual(["Alice", "Dave", "Alice"]);
    expect(askable(list.map((d) => ({ ...d, waiting_on: [], layout: "legacy" })))).toEqual([]);
  });
});
