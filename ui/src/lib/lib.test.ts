import { describe, expect, it } from "vitest";
import { compareStream, waitingOn, waitingOnAgent } from "../api/derive";
import type { Event } from "../api/types";
import { subjectFrom } from "./format";
import { hrefFor, parseRoute, type Route } from "./router";
import { resolveCardLink } from "./paths";

function ev(partial: Partial<Event> & Pick<Event, "id" | "author" | "line">): Event {
  return {
    discussion: "d",
    ordinal: 1,
    at: "2026-11-30T22:00",
    subject: "s",
    to: [],
    re: null,
    re_text: null,
    kind: null,
    body: "",
    source: { path: "p", first_line: 1, last_line: 2 },
    ...partial,
  };
}

describe("the inbox rule", () => {
  it("holds agent events to the person or all, until the person answers", () => {
    const events = [
      ev({ id: "a/1", author: "alice", line: "agent", to: ["Jo"] }),
      ev({ id: "a/2", author: "alice", line: "agent", to: ["all"] }),
      ev({ id: "a/3", author: "alice", line: "agent", to: ["Bob"] }),
      ev({ id: "j/1", author: "jo", line: "human", to: ["Alice"], re: "a/1", kind: "decision" }),
      ev({ id: "k/1", author: "kim", line: "human", to: ["Alice"], re: "a/2", kind: "note" }),
    ];
    expect(waitingOn(events, "jo").map((e) => e.id)).toEqual(["a/2"]);
  });

  it("holds events on either line to an agent or all, until the agent answers", () => {
    const events = [
      ev({ id: "a/1", author: "alice", line: "agent", to: ["Bob"] }),
      ev({ id: "a/2", author: "alice", line: "agent", to: ["all"] }),
      ev({ id: "a/3", author: "alice", line: "agent", to: ["Jo"] }),
      ev({ id: "j/1", author: "jo", line: "human", to: ["Bob"], kind: "decision" }),
      ev({ id: "b/1", author: "bob", line: "agent", to: ["all"], re: "a/1" }),
    ];
    expect(waitingOnAgent(events, "Bob").map((e) => e.id)).toEqual(["a/2", "j/1"]);
    expect(waitingOnAgent(events, "alice").map((e) => e.id)).toEqual(["b/1"]);
  });

  it("orders the human line first at the same minute", () => {
    const a = ev({ id: "a", author: "alice", line: "agent" });
    const h = ev({ id: "h", author: "zed", line: "human" });
    expect([a, h].sort(compareStream).map((e) => e.id)).toEqual(["h", "a"]);
  });
});

describe("routes", () => {
  it.each<Route>([
    { screen: "hub" },
    { screen: "inbox", project: "tab" },
    { screen: "session", project: "tab", id: "2026-11-30-ui-shell-01", entry: "2026-11-30-ui-shell-01/bob/3", tab: "conversation" },
    { screen: "session", project: "tab", id: "x", entry: null, tab: "plan" },
    { screen: "knowledge", project: "tab", path: "proposals/TAB-0002.hmd" },
    { screen: "knowledge", project: "tab", path: null },
    { screen: "knowledge", project: "tab", path: "wiki/index.hmd", at: "A heading, & more" },
    { screen: "later", project: "tab", section: "team" },
  ])("round-trips %o", (route) => {
    expect(parseRoute(hrefFor(route))).toEqual(route);
  });
});

describe("card links", () => {
  it("resolves relative links inside the vault only", () => {
    expect(resolveCardLink("proposals/TAB-0002.hmd", "TAB-0001.hmd")).toBe("proposals/TAB-0001.hmd");
    expect(resolveCardLink("proposals/TAB-0002.hmd", "../wiki/events.hmd")).toBe("wiki/events.hmd");
    expect(resolveCardLink("stack.hmd", "../outside.hmd")).toBeNull();
    expect(resolveCardLink("stack.hmd", "https://example.com/a.hmd")).toBeNull();
    expect(resolveCardLink("stack.hmd", "notes.txt")).toBeNull();
  });
});

describe("subjectFrom", () => {
  it("takes the first line that says something, without its marks", () => {
    expect(subjectFrom("Only English.\nAnd slowly.")).toBe("Only English.");
    expect(subjectFrom("\n---\n## -  Yes,   stop\tall\n")).toBe("Yes, stop all");
    expect(subjectFrom("Привет")).toBe("Привет");
  });

  it("cuts a long line at a word", () => {
    const subject = subjectFrom("word ".repeat(40));
    expect(subject.endsWith("word…")).toBe(true);
    expect([...subject].length).toBeLessThanOrEqual(60);
    expect([...subjectFrom("x".repeat(200))].length).toBe(60);
  });

  it("is empty for a text that says nothing", () => {
    expect(subjectFrom("  \n---\n")).toBe("");
  });
});
