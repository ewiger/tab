import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { FEEDBACK_KINDS } from "../api/types";

const SESSION = "2026-11-30-ui-shell-01";

function openAt(hash: string) {
  window.location.hash = hash;
  const client = new FixtureClient();
  const view = render(<App client={client} />);
  return { client, ...view };
}

async function conversation(): Promise<HTMLElement> {
  return screen.findByRole("list", { name: "Conversation" });
}

describe("the hub view", () => {
  it("shows every project's waiting count, and every inbox above them", async () => {
    openAt("#/");
    const tab = await screen.findByRole("link", { name: "Open tab" });
    expect(within(tab).getByLabelText("3 waiting")).toBeTruthy();
    expect(within(screen.getByRole("link", { name: "Open atlas" })).getByLabelText("1 waiting")).toBeTruthy();
    expect(within(screen.getByRole("link", { name: "Open garden" })).queryByLabelText(/waiting/)).toBeNull();
    expect(within(screen.getByRole("link", { name: "Open garden" })).getByText("nothing waiting, no session today")).toBeTruthy();

    await waitFor(() => expect(screen.getByTestId("hub-waiting-total").textContent).toBe("· 5"));
    expect(screen.getByText("Relaycast needs a key")).toBeTruthy();
  });

  it("puts projects with items waiting first, and does not open a broken one", async () => {
    const { container } = openAt("#/");
    await screen.findByRole("link", { name: "Open tab" });
    const order = [...container.querySelectorAll("[data-project]")].map((el) => el.getAttribute("data-project"));
    expect(order.slice(0, 3)).toEqual(["tab", "atlas", "orbit"]);
    expect(order.slice(3)).toContain("garden");
    expect(screen.getByText("The path no longer exists.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open sketchbook" })).toBeNull();
  });
});

describe("the project menu", () => {
  it("carries the inbox count, and only that", async () => {
    openAt("#/p/tab/inbox");
    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("3"));
    const menu = screen.getByRole("navigation", { name: "Project menu" });
    expect(menu.querySelectorAll(".count")).toHaveLength(1);
    for (const later of ["Discussions", "Agents", "Team"]) {
      expect(within(menu).getByText(later).closest("a")?.textContent).toContain("later");
    }
  });
});

describe("a session's conversation", () => {
  it("sets human feedback apart from agent entries", async () => {
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const list = await conversation();
    const human = [...list.querySelectorAll<HTMLElement>('article[data-line="human"]')];
    const agent = [...list.querySelectorAll<HTMLElement>('article[data-line="agent"]')];
    expect(human).toHaveLength(5);
    expect(agent.length).toBeGreaterThanOrEqual(10);

    for (const entry of human) {
      expect(entry.classList.contains("entry--human")).toBe(true);
      expect(entry.parentElement?.classList.contains("conversation__row--human")).toBe(true);
      expect(entry.querySelector(".kind")).not.toBeNull();
    }
    for (const entry of agent) {
      expect(entry.classList.contains("entry--human")).toBe(false);
      expect(entry.parentElement?.classList.contains("conversation__row--agent")).toBe(true);
      expect(entry.querySelector(".kind")).toBeNull();
    }
    const kinds = new Set(human.map((e) => e.querySelector(".kind")?.textContent));
    expect([...kinds].sort()).toEqual([...FEEDBACK_KINDS].sort());
  });

  it("fills To and Re when replying to an entry", async () => {
    const user = userEvent.setup();
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    await conversation();
    await user.click(screen.getByRole("button", { name: "Reply to Carol 22:20" }));
    const to = screen.getByRole("combobox", { name: "To" });
    const re = screen.getByRole("combobox", { name: "Re" });
    expect(to instanceof HTMLSelectElement && to.value).toBe("Carol");
    expect(re instanceof HTMLSelectElement && re.value).toBe(`${SESSION}/carol/2`);
  });

  it("writes feedback that answers the entry and leaves the inbox", async () => {
    const user = userEvent.setup();
    const { client } = openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    await conversation();
    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("3"));

    await user.click(screen.getByRole("button", { name: "Reply to Carol 22:20" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "decision");
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "A few proposals");
    await user.type(screen.getByRole("textbox", { name: "Feedback text" }), "Fixture a few proposals and one wiki card.");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(screen.getByTestId("menu-inbox-count").textContent).toBe("2"));
    const written = (await client.events("tab", SESSION, "human")).at(-1);
    expect(written?.re).toBe(`${SESSION}/carol/2`);
    expect(written?.kind).toBe("decision");
    expect(written?.to).toEqual(["Carol"]);
    const list = await conversation();
    expect(within(list).getByText("A few proposals").closest("article")?.getAttribute("data-line")).toBe("human");
  });

  it("sends a message with no subject under its first line", async () => {
    const user = userEvent.setup();
    const { client } = openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    await conversation();
    const send = screen.getByRole("button", { name: "Send" });
    expect(send instanceof HTMLButtonElement && send.disabled).toBe(true);
    expect(send.title).toBe("Write a message first");
    await user.type(screen.getByRole("textbox", { name: "Feedback text" }), "Only English.");
    await user.click(send);
    await waitFor(async () => {
      const written = (await client.events("tab", SESSION, "human")).at(-1);
      expect(written?.subject).toBe("Only English.");
    });
  });

  it("filters to the entries addressed to the person", async () => {
    const user = userEvent.setup();
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const list = await conversation();
    await user.selectOptions(screen.getByRole("combobox", { name: "Filter entries" }), "me");
    expect(list.querySelectorAll('article[data-line="human"]')).toHaveLength(0);
    expect(within(list).getByText("Menu: one level or two?")).toBeTruthy();
    expect(within(list).queryByText("Parser reads the fixture, 14 events")).toBeNull();
  });

  it("shows the roster and the summary's waiting list in the context panel", async () => {
    openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const panel = await screen.findByRole("complementary", { name: "Roster" });
    for (const name of ["Alice", "Bob", "Carol", "Jo"]) expect(within(panel).getByText(name)).toBeTruthy();
    expect(within(panel).getByText("tab-c2")).toBeTruthy();
    expect(within(panel).getByText("Waiting on Jo")).toBeTruthy();
  });

  it("shows what waits on each agent, and opens its entries", async () => {
    const { client } = openAt(`#/p/tab/sessions/${SESSION}?tab=conversation`);
    const panel = await screen.findByRole("complementary", { name: "Roster" });
    const roster = await client.discussion("tab", SESSION);
    const counts = await Promise.all(
      roster.roster
        .filter((m) => m.kind === "agent")
        .map(async (m) => [m.name, (await client.agentInbox("tab", m.name, SESSION)).length] as const),
    );
    const [name, n] = counts.find(([, n]) => n > 0) ?? ["", 0];
    expect(n).toBeGreaterThan(0);
    const toggle = await within(panel).findByRole("button", { name: `${n} waiting on ${name}` });
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const list = toggle.parentElement?.querySelector("ul");
    expect(list?.querySelectorAll("a").length).toBe(n);
  });
});

describe("the inbox", () => {
  it("answers an item, which then leaves the inbox", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/inbox");
    await screen.findByText("Relaycast needs a key");
    expect(screen.getByText(/the name of the Sessions section/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reply to Dave 18:05" }));
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Run it locally");
    await user.type(screen.getByRole("textbox", { name: "Feedback text" }), "No hosted key for now.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.queryByText("Relaycast needs a key")).toBeNull());
    expect(screen.getByTestId("menu-inbox-count").textContent).toBe("2");
  });
});

describe("knowledge", () => {
  it("renders a card with its backlinks, and edits it", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/knowledge/proposals/TAB-0002.hmd");
    expect(await screen.findByRole("heading", { level: 1, name: "TAB-0002: The UI shell" })).toBeTruthy();
    const panel = screen.getByRole("complementary", { name: "Card" });
    expect(within(panel).getByRole("link", { name: "TAB-0001: The initial version" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "UI status" })).toBeTruthy();

    const link = screen.getAllByRole("link", { name: "TAB-0001" })[0];
    expect(link?.getAttribute("href")).toBe("#/p/tab/knowledge/proposals/TAB-0001.hmd");

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Card source" });
    await user.clear(editor);
    await user.type(editor, "# The shell, renamed");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { level: 1, name: "The shell, renamed" })).toBeTruthy();
  });

  it("never renders raw HTML from a card", async () => {
    const user = userEvent.setup();
    const { container } = openAt("#/p/tab/knowledge/stack.hmd");
    await screen.findByRole("heading", { level: 1, name: "Stack" });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Card source" });
    await user.clear(editor);
    await user.type(editor, "# Stack{enter}{enter}<img src=x onerror=alert(1)>");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Edit" });
    expect(container.querySelector(".card-view__body img")).toBeNull();
  });
});

describe("activity", () => {
  it("puts the agent line and the human line in two columns", async () => {
    const user = userEvent.setup();
    const { container } = openAt("#/p/tab/activity");
    await screen.findByRole("table", { name: "Timeline" });
    const humanRows = [...container.querySelectorAll('.timeline__row[data-line="human"]')];
    expect(humanRows.length).toBeGreaterThan(0);
    for (const row of humanRows) {
      expect(row.querySelector(".timeline__cell--human .timeline__event")).not.toBeNull();
    }
    await user.click(screen.getByRole("button", { name: /Keep the menu flat/ }));
    const panel = screen.getByRole("complementary", { name: "Event" });
    expect(within(panel).getByText("decision")).toBeTruthy();
    expect(within(panel).getByText("re Alice 22:31")).toBeTruthy();
  });
});

describe("the user menu", () => {
  it("shows the feedback name, the version and the server state", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/inbox");
    await user.click(await screen.findByRole("button", { name: "User menu for Jo" }));
    const menu = screen.getByRole("menu", { name: "User menu" });
    expect(within(menu).getByText("jo")).toBeTruthy();
    expect(within(menu).getByText(/0\.1\.0/)).toBeTruthy();
    expect(within(menu).getByText("up")).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Projects" }).getAttribute("href")).toBe("#/");
    await user.click(within(menu).getByRole("menuitem", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
  });
});

describe("every screen", () => {
  it.each([
    ["#/p/tab/sessions", "Sessions"],
    ["#/p/atlas/inbox", "Waiting on you"],
    ["#/p/garden/knowledge", "garden"],
    ["#/p/tab/later/discussions", "Discussions"],
    ["#/p/tab/boards", "The work in flight"],
    ["#/p/atlas/boards", "Boards"],
  ])("renders %s", async (hash, heading) => {
    openAt(hash);
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeTruthy();
  });
});
