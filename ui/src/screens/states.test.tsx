import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TabClient } from "../api/client";
import { splitFrontmatter } from "../api/derive";
import { waitingOnList } from "../fixtures/build";
import { FixtureClient } from "../api/fixture";
import { HttpClient } from "../api/http";
import { App } from "../App";

const SESSION = "2026-11-30-ui-shell-01";
/** The fixtures' evening: the tab, atlas and orbit sessions had entries in the last day. */
const EVENING = () => new Date(2026, 10, 30, 23, 0);

function openAt(hash: string, client: TabClient = new FixtureClient()) {
  window.location.hash = hash;
  return { client, ...render(<App client={client} now={EVENING} />) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("before the person's name is set", () => {
  it("says how to set it, on the hub and in the waiting strip", async () => {
    openAt("#/", new FixtureClient({ name: null }));
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain("Your name is not set");
    expect(within(banner).getByText("tab settings set name NAME")).toBeTruthy();
    const strip = screen.getByRole("region", { name: /Waiting on you/ });
    expect(await within(strip).findByText(/Set your name to see what is waiting on you/)).toBeTruthy();
    expect(screen.queryByTestId("hub-waiting-total")).toBeNull();
    // The projects still show, without counts.
    const tab = await screen.findByRole("link", { name: "Open tab" });
    expect(within(tab).queryByLabelText(/waiting/)).toBeNull();
  });

  it("shows a session but offers the command instead of the composer", async () => {
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`, new FixtureClient({ name: null }));
    await screen.findByRole("list", { name: "Conversation" });
    expect(screen.queryByRole("form", { name: "Write feedback" })).toBeNull();
    expect(screen.getByText(/Tab does not know your name yet/)).toBeTruthy();
  });

  it("shows the inbox's prompt instead of an error", async () => {
    openAt("#/p/tab/inbox", new FixtureClient({ name: null }));
    expect(await screen.findByText(/Tab does not know your name yet/)).toBeTruthy();
    expect(screen.queryByText(/Could not load this/)).toBeNull();
  });
});

describe("when the server does not answer", () => {
  it("says so, with how to start it, and every read shows why it failed", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    openAt("#/", new HttpClient());
    await waitFor(() => expect(screen.getAllByRole("alert").map((a) => a.textContent).join(" ")).toContain("The Tab server is not reachable."));
    expect(screen.getAllByText(/tab serve/).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Could not load this/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
  });
});

describe("the hub view's states", () => {
  it("lists the sessions of the last day by the clock", async () => {
    openAt("#/");
    const tab = await screen.findByRole("link", { name: "Open tab" });
    await waitFor(() => expect(within(tab).getByText(/ui-shell-01 · 3 agents/)).toBeTruthy());
    expect(within(tab).getByText(/relay-poc-01 · 1 agent$/)).toBeTruthy();
    expect(within(tab).queryByText(/events-01/)).toBeNull();
  });

  it("invites adding a project when none is registered", async () => {
    const client = new FixtureClient();
    for (const p of await client.projects()) await client.removeProject(p.name);
    openAt("#/", client);
    expect(await screen.findByText(/No project is registered with Tab yet/)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Repository path" })).toBeTruthy();
  });

  it("shows why a project has no vault, and does not open it", async () => {
    openAt("#/");
    await screen.findByRole("link", { name: "Open tab" });
    expect(screen.getByText(/There is no vault at the repository's root or in doc\//)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open scratch" })).toBeNull();
  });

  it("shows the server's message when adding a project fails", async () => {
    const user = userEvent.setup();
    openAt("#/");
    await screen.findByRole("link", { name: "Open tab" });
    await user.click(screen.getByRole("button", { name: "+ Add project" }));
    await user.type(screen.getByRole("textbox", { name: "Repository path" }), "relative/path");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByText("`path` must be absolute")).getAttribute("role")).toBe("alert");
  });

  it("adds and removes a project", async () => {
    const user = userEvent.setup();
    openAt("#/");
    await screen.findByRole("link", { name: "Open tab" });
    await user.click(screen.getByRole("button", { name: "+ Add project" }));
    await user.type(screen.getByRole("textbox", { name: "Repository path" }), "/home/jo/code/fresh");
    await user.click(screen.getByRole("button", { name: "Add" }));
    const fresh = await screen.findByRole("link", { name: "Open fresh" });
    const card = fresh.closest("li");
    if (card === null) throw new Error("no card");
    await user.click(within(card).getByRole("button", { name: "Remove" }));
    await user.click(within(card).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Open fresh" })).toBeNull());
  });
});

describe("a project that cannot be opened", () => {
  it.each([
    ["sketchbook", "The path no longer exists."],
    ["scratch", /There is no vault/],
    ["nowhere", "This project is not registered with Tab."],
  ])("explains %s", async (project, why) => {
    openAt(`#/p/${project}/inbox`);
    expect(await screen.findByText(why)).toBeTruthy();
  });
});

describe("a failed write", () => {
  it("shows the server's message in the composer", async () => {
    const user = userEvent.setup();
    const client = new FixtureClient();
    client.postFeedback = () => Promise.reject(new Error("the body must not hold a level-two heading"));
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`, client);
    await screen.findByRole("list", { name: "Conversation" });
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "x");
    await user.type(screen.getByRole("textbox", { name: "Feedback text" }), "y");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByText("the body must not hold a level-two heading")).getAttribute("role")).toBe("alert");
  });
});

describe("knowledge without Git state", () => {
  it("shows no Git marks when the client has none, and the frontmatter from the source", async () => {
    const client = new FixtureClient();
    const cards = client.cards.bind(client);
    const card = client.card.bind(client);
    client.cards = async (p) => (await cards(p)).map(({ git: _, ...c }) => c);
    client.card = async (p, path) => {
      const { git: _, ...c } = await card(p, path);
      return c;
    };
    openAt("#/p/tab/knowledge/status/ui.hmd", client);
    const panel = await screen.findByRole("complementary", { name: "Card" });
    expect(within(panel).queryByText("Git")).toBeNull();
    expect(within(panel).getByText("owner")).toBeTruthy();
    expect(within(panel).getByText("carol")).toBeTruthy();
    expect(screen.queryByText(/changed since the last commit/)).toBeNull();
  });
});

describe("what the UI reads out of documents", () => {
  it("takes a summary's Waiting on list under any such heading", () => {
    expect(waitingOnList("# Summary\n\n### Waiting on\n\n- Jo: the menu depth.\n\n## Log\n\n- not this\n")).toEqual(["Jo: the menu depth."]);
    expect(waitingOnList("## Waiting on Jo\n\n1. One\n2. Two\n   continued\n")).toEqual(["One", "Two continued"]);
    expect(waitingOnList(null)).toEqual([]);
  });

  it("splits a card's frontmatter from its body", () => {
    const split = splitFrontmatter("---\nowner: carol\nimport:\n  - from a\n---\n\n# Title\n");
    expect(split.frontmatter).toEqual([
      ["owner", "carol"],
      ["import", "- from a"],
    ]);
    expect(split.body).toBe("# Title\n");
    expect(splitFrontmatter("# No frontmatter\n")).toEqual({ frontmatter: [], body: "# No frontmatter\n" });
  });
});
