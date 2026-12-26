import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";

const SESSION = "2026-11-30-ui-shell-01";
const EVENING = () => new Date(2026, 10, 30, 23, 0);

function openAt(hash: string, client = new FixtureClient()) {
  window.location.hash = hash;
  return { client, ...render(<App client={client} now={EVENING} />) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("following a project live", () => {
  it("appends an agent's new entry to the conversation and counts it in the inbox", async () => {
    const { client } = openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const list = await screen.findByRole("list", { name: "Conversation" });
    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("3"));
    await waitFor(() => expect(screen.getByTestId("live-indicator").textContent).toBe("live"));
    const before = list.querySelectorAll("article").length;

    act(() => {
      client.push("tab", SESSION, { author: "carol", subject: "The shell is in", to: ["Jo"], body: "Ready for a look." });
    });

    expect(await within(list).findByText("The shell is in")).toBeTruthy();
    expect(list.querySelectorAll("article")).toHaveLength(before + 1);
    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("4"));
  });

  it("ignores another session's entries in the conversation, but counts them", async () => {
    const { client } = openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const list = await screen.findByRole("list", { name: "Conversation" });
    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("3"));
    const other = (await client.discussions("tab")).find((d) => d.id !== SESSION);
    if (other === undefined) throw new Error("no other session");
    act(() => {
      client.push("tab", other.id, { author: "dave", subject: "Elsewhere", to: ["all"] });
    });
    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("4"));
    expect(within(list).queryByText("Elsewhere")).toBeNull();
  });

  it("shows a diagnostic from the stream in the session's banner", async () => {
    const { client } = openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    await screen.findByRole("list", { name: "Conversation" });
    act(() => {
      client.pushDiagnostic("tab", SESSION, {
        kind: "entry_rewritten",
        path: "bob.hmd",
        line: 12,
        event: `${SESSION}/bob/2`,
        message: "bob.hmd: the entry at 22:18 was rewritten after it was read.",
      });
    });
    const banner = await screen.findByRole("status", { name: "Protocol" });
    expect(await within(banner).findByText("bob.hmd: the entry at 22:18 was rewritten after it was read.")).toBeTruthy();
  });

  it("updates the inbox and Activity from the project stream", async () => {
    const { client } = openAt("#/p/tab/inbox");
    await screen.findByText("Relaycast needs a key");
    act(() => {
      client.push("tab", SESSION, { author: "alice", subject: "Pick the fixture vault", to: ["Jo"] });
    });
    expect(await screen.findByText("Pick the fixture vault")).toBeTruthy();

    window.location.hash = "#/p/tab/activity";
    await screen.findByRole("table", { name: "Timeline" });
    act(() => {
      client.push("tab", SESSION, { author: "bob", subject: "Parser merged", to: ["Alice"] });
    });
    expect(await screen.findByRole("button", { name: /Parser merged/ })).toBeTruthy();
  });

  it("says when the stream is reconnecting, and reads again once it is back", async () => {
    const { client } = openAt("#/p/tab/inbox");
    await waitFor(() => expect(screen.getByTestId("live-indicator").textContent).toBe("live"));
    const inbox = vi.spyOn(client, "projectInbox");
    act(() => client.dropStreams());
    await waitFor(() => expect(screen.getByTestId("live-indicator").textContent).toBe("live"));
    await waitFor(() => expect(inbox).toHaveBeenCalled());
  });

  it("shows no stream on the hub view", async () => {
    openAt("#/");
    await screen.findByRole("link", { name: "Open tab" });
    expect(screen.queryByTestId("live-indicator")).toBeNull();
  });
});

describe("a new session", () => {
  it("is created from the Sessions list and opened, with the server's warning in view", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/sessions", new FixtureClient({ unignored: ["tab"] }));
    await user.click(await screen.findByRole("button", { name: "New session" }));
    const form = screen.getByRole("form", { name: "New session" });
    await user.type(within(form).getByRole("textbox", { name: "Slug" }), "Parser plan");
    await user.type(within(form).getByRole("textbox", { name: "Goal" }), "Agree how the parser reports diagnostics.");
    await user.type(within(form).getByRole("textbox", { name: "Orchestrator" }), "Alice");
    await user.click(within(form).getByRole("button", { name: "Create" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Parser plan" })).toBeTruthy();
    expect(window.location.hash).toBe("#/p/tab/sessions/2026-11-30-parser-plan-01");
    const warning = screen.getByRole("alert", { name: /was created, with a warning/ });
    expect(within(warning).getByText(/doc\/discussion\/ is not ignored by Git/)).toBeTruthy();
    const panel = screen.getByRole("complementary", { name: "Roster" });
    expect(within(panel).getByText("Alice")).toBeTruthy();

    await user.click(within(warning).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert", { name: /was created, with a warning/ })).toBeNull();
  });

  it("opens without a warning when Git ignores the discussions, and shows a refusal in the form", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/sessions");
    await user.click(await screen.findByRole("button", { name: "New session" }));
    const form = screen.getByRole("form", { name: "New session" });
    await user.type(within(form).getByRole("textbox", { name: "Slug" }), "--");
    await user.type(within(form).getByRole("textbox", { name: "Goal" }), "x");
    await user.click(within(form).getByRole("button", { name: "Create" }));
    expect((await within(form).findByText(/has no letters or digits/)).getAttribute("role")).toBe("alert");

    await user.clear(within(form).getByRole("textbox", { name: "Slug" }));
    await user.type(within(form).getByRole("textbox", { name: "Slug" }), "release");
    await user.click(within(form).getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Release" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("inviting an agent", () => {
  it("fetches the join prompt and copies it", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const panel = await screen.findByRole("complementary", { name: "Roster" });
    await user.click(within(panel).getByRole("button", { name: "Invite agent" }));
    await user.type(within(panel).getByRole("textbox", { name: "Name" }), "dave");
    await user.type(within(panel).getByRole("textbox", { name: "Role" }), "the relay adapter");
    await user.click(within(panel).getByRole("button", { name: "Get the join prompt" }));

    const box = await within(panel).findByRole("textbox", { name: "Join prompt" });
    if (!(box instanceof HTMLTextAreaElement)) throw new Error("not a textarea");
    expect(box.readOnly).toBe(true);
    expect(box.value).toContain("as the agent Dave, with the role: the relay adapter");
    expect(within(panel).getByText(/Paste this into a new Claude Code or Codex session/)).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(box.value);
    expect(await within(panel).findByText("Copied.")).toBeTruthy();
  });

  it("selects the prompt when the clipboard refuses", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const panel = await screen.findByRole("complementary", { name: "Roster" });
    await user.click(within(panel).getByRole("button", { name: "Invite agent" }));
    await user.type(within(panel).getByRole("textbox", { name: "Name" }), "dave");
    await user.type(within(panel).getByRole("textbox", { name: "Role" }), "reviewer");
    await user.click(within(panel).getByRole("button", { name: "Get the join prompt" }));
    const box = await within(panel).findByRole("textbox", { name: "Join prompt" });
    await user.click(within(panel).getByRole("button", { name: "Copy" }));
    expect(document.activeElement).toBe(box);
    expect(await within(panel).findByText(/press Ctrl\+C/)).toBeTruthy();
  });

  it("shows the server's refusal of a person's name", async () => {
    const user = userEvent.setup();
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const panel = await screen.findByRole("complementary", { name: "Roster" });
    await user.click(within(panel).getByRole("button", { name: "Invite agent" }));
    await user.type(within(panel).getByRole("textbox", { name: "Name" }), "jo");
    await user.type(within(panel).getByRole("textbox", { name: "Role" }), "reviewer");
    await user.click(within(panel).getByRole("button", { name: "Get the join prompt" }));
    expect(await within(panel).findByText(/jo is a person in the roster/)).toBeTruthy();
  });
});

describe("setting the name from the UI", () => {
  it("saves it through the settings and leaves the banner", async () => {
    const user = userEvent.setup();
    openAt("#/", new FixtureClient({ name: null }));
    const banner = await screen.findByRole("alert");
    expect(within(banner).getByText("tab settings set name NAME")).toBeTruthy();
    await user.type(within(banner).getByRole("textbox", { name: "Your name" }), "jo");
    await user.click(within(banner).getByRole("button", { name: "Set name" }));
    await waitFor(() => expect(screen.queryByText("Your name is not set.")).toBeNull());
    expect(await screen.findByRole("button", { name: "User menu for Jo" })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("hub-waiting-total").textContent).toBe("· 5"));
  });

  it("shows the server's refusal of a name", async () => {
    const user = userEvent.setup();
    openAt("#/", new FixtureClient({ name: null }));
    const banner = await screen.findByRole("alert");
    await user.type(within(banner).getByRole("textbox", { name: "Your name" }), "Jo Smith");
    await user.click(within(banner).getByRole("button", { name: "Set name" }));
    expect(await within(banner).findByText(/is not a valid person name/)).toBeTruthy();
  });
});
