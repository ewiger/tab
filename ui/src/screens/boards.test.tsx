import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { fixtureBoards } from "../fixtures/boards";
import { HIVE_ENABLED } from "../lib/features";
import { sessionDraft } from "./Boards";
import { hrefFor, parseRoute } from "../lib/router";

function openAt(hash: string, client = new FixtureClient()) {
  window.location.hash = hash;
  const view = render(<App client={client} />);
  return { client, ...view };
}

async function lane(name: string): Promise<HTMLElement> {
  return screen.findByRole("region", { name: new RegExp(`^${name}, `) });
}

function ids(region: HTMLElement): string[] {
  return within(region)
    .queryAllByTestId(/^issue-/)
    .map((a) => a.getAttribute("data-testid")?.slice("issue-".length) ?? "");
}

describe("the Boards route", () => {
  it("reads and writes the board and the selected issue", () => {
    expect(parseRoute("#/p/tab/boards")).toEqual({ screen: "boards", project: "tab", board: null, issue: null });
    expect(parseRoute("#/p/tab/boards?board=issues&issue=0007")).toEqual({
      screen: "boards",
      project: "tab",
      board: "issues",
      issue: "0007",
    });
    expect(parseRoute("#/p/tab/boards/extra").screen).toBe("missing");
    expect(hrefFor({ screen: "boards", project: "tab", board: "issues", issue: "0007" })).toBe(
      "#/p/tab/boards?board=issues&issue=0007",
    );
    expect(hrefFor({ screen: "boards", project: "tab", board: null, issue: null })).toBe("#/p/tab/boards");
  });

  it("is a section of the project menu, no longer a later one", async () => {
    openAt("#/p/tab/boards");
    const menu = await screen.findByRole("navigation", { name: "Project menu" });
    const link = within(menu).getByRole("link", { name: "Boards" });
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.textContent).not.toContain("later");
  });
});

describe("a board", () => {
  it("shows the columns in flow order, each in the board's priority order", async () => {
    openAt("#/p/tab/boards");
    const lanes = await screen.findAllByRole("region");
    expect(lanes.map((l) => l.getAttribute("aria-label"))).toEqual(["backlog, 0 issues", "todo, 4 issues", "doing, 2 issues", "done, 0 issues", "unplaced, 1 issue"]);
    expect(ids(await lane("todo"))).toEqual(["0006", "0002", "0005", "0003"]);
  });

  it("hides archived issues until asked", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/boards");
    const done = await lane("done");
    expect(ids(done)).toEqual([]);
    expect(within(done).getByText("1 archived issue hidden")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Archived (1)" }));
    const shown = await lane("done");
    expect(ids(shown)).toEqual(["0008"]);
    expect(within(screen.getByTestId("issue-0008")).getByText("archived")).toBeTruthy();
  });

  it("flags a card that is not what it claims, and keeps one with no column in sight", async () => {
    openAt("#/p/tab/boards");
    const second = await screen.findByTestId("issue-0002");
    expect(within(second).getByText("broken card").getAttribute("title")).toBe("Not a TabKanbanCard: field `opened`: it is missing.");
    const unplaced = await lane("unplaced");
    expect(ids(unplaced)).toEqual(["0004"]);
    expect(within(unplaced).getByText("no such column")).toBeTruthy();
  });

  it("filters by text and by a related record, writing nothing", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/boards");
    await lane("todo");
    await user.type(screen.getByRole("searchbox", { name: "Filter issues" }), "supabase");
    expect(screen.queryAllByTestId(/^issue-/).map((a) => a.getAttribute("data-testid"))).toEqual(["issue-0007"]);
    await user.clear(screen.getByRole("searchbox", { name: "Filter issues" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Related" }), "TAB-0001");
    expect(ids(await lane("todo"))).toEqual(["0002", "0005"]);
    expect(ids(await lane("doing"))).toEqual(["0001"]);
  });

  it("opens an issue beside the board, with its card, and closes it with Escape", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/boards");
    await user.click(await screen.findByTestId("issue-0007"));
    const panel = await screen.findByRole("complementary", { name: "Issue 0007" });
    expect(await within(panel).findByRole("heading", { name: "0007 — Start TabHub on a local Supabase stack" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Open the card in Knowledge" }).getAttribute("href")).toBe(
      "#/p/tab/knowledge/issues/0007-start-tabhub.hmd",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByRole("complementary", { name: "Board" })).toBeTruthy();
  });

  it("explains each check of the selected issue", async () => {
    openAt("#/p/tab/boards?issue=0002");
    const panel = await screen.findByRole("complementary", { name: "Issue 0002" });
    expect(within(panel).getByRole("note").textContent).toContain("Not a TabKanbanCard: field `opened`: it is missing.");
  });

  it("says so when the issue in the address is not on the board", async () => {
    openAt("#/p/tab/boards?issue=0999");
    expect(await screen.findByText("No issue 0999 on issues.")).toBeTruthy();
  });

  it("says where a board would be when the project has none", async () => {
    openAt("#/p/atlas/boards");
    expect(await screen.findByText(/no card of its vault is typed as an issue/)).toBeTruthy();
  });
});

/** Drags an issue onto a lane, or onto a card in it; jsdom lays nothing out, so a card is met in its lower half. */
function drag(id: string, onto: HTMLElement) {
  const dataTransfer = { setData: () => undefined, effectAllowed: "", dropEffect: "" };
  const card = screen.getByTestId(`issue-${id}`);
  fireEvent.dragStart(card, { dataTransfer });
  fireEvent.dragOver(onto, { dataTransfer });
  fireEvent.drop(onto, { dataTransfer });
  fireEvent.dragEnd(card, { dataTransfer });
}

describe("moving an issue", () => {
  it("drags it to another column, in its card", async () => {
    const { client } = openAt("#/p/tab/boards");
    drag("0006", await lane("doing"));
    await waitFor(async () => expect(ids(await lane("doing"))).toEqual(["0007", "0001", "0006"]));
    expect(ids(await lane("todo"))).toEqual(["0002", "0005", "0003"]);
    expect((await client.card("tab", "issues/0006-prototype-the-ui-shell.hmd")).source).toContain("column: doing\npriority: 3\n");
  });

  it("drags it to a place in a column", async () => {
    openAt("#/p/tab/boards");
    await lane("todo");
    drag("0006", screen.getByTestId("issue-0002"));
    await waitFor(async () => expect(ids(await lane("todo"))).toEqual(["0002", "0006", "0005", "0003"]));
    drag("0003", screen.getByTestId("issue-0007"));
    await waitFor(async () => expect(ids(await lane("doing"))).toEqual(["0007", "0003", "0001"]));
  });

  it("writes nothing when it is dropped where it was, or cannot move", async () => {
    const { client } = openAt("#/p/tab/boards");
    const move = vi.spyOn(client, "moveIssue");
    await lane("todo");
    drag("0003", await lane("todo"));
    drag("0006", await lane("unplaced"));
    expect(move).not.toHaveBeenCalled();
  });

  it("moves it from its panel, without dragging", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/boards?issue=0002");
    const panel = await screen.findByRole("complementary", { name: "Issue 0002" });
    await user.click(within(panel).getByRole("button", { name: "Raise priority" }));
    await waitFor(async () => expect(ids(await lane("todo"))).toEqual(["0002", "0006", "0005", "0003"]));
    await user.click(within(panel).getByRole("button", { name: "Lower priority" }));
    await waitFor(async () => expect(ids(await lane("todo"))).toEqual(["0006", "0002", "0005", "0003"]));
    await user.selectOptions(within(panel).getByRole("combobox", { name: "Column" }), "backlog");
    await waitFor(async () => expect(ids(await lane("backlog"))).toEqual(["0002"]));
  });

  it("places an issue that had no column", async () => {
    openAt("#/p/tab/boards");
    await lane("todo");
    drag("0004", await lane("backlog"));
    await waitFor(async () => expect(ids(await lane("backlog"))).toEqual(["0004"]));
    expect(screen.queryByRole("region", { name: /^unplaced/ })).toBeNull();
  });

  it("says why a move was refused", async () => {
    const { client } = openAt("#/p/tab/boards");
    await lane("todo");
    await client.moveIssue("tab", { board: "issues", issue: "0006", from: "todo", to: "done", before: null });
    drag("0006", await lane("doing"));
    expect((await screen.findByRole("alert")).textContent).toContain("Issue 0006 was not moved: issue 0006 is in done now");
    await waitFor(async () => expect(ids(await lane("done"))).toEqual(["0006"]));
  });
});

describe("a session from the board", () => {
  it("starts empty from the board, and filled in from an issue", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/boards");
    await user.click(await screen.findByRole("button", { name: "New session" }));
    expect((screen.getByRole("textbox", { name: "Slug" }) as HTMLInputElement).value).toBe("");
    await user.click(screen.getByTestId("issue-0007"));
    await user.click(await screen.findByRole("button", { name: "Start a session on this issue" }));
    const form = screen.getByRole("form", { name: "New session" });
    expect((within(form).getByRole("textbox", { name: "Goal" }) as HTMLTextAreaElement).value).toContain("Work on issue 0007, Start TabHub");
    await user.click(within(form).getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Start TabHub on a local Supabase stack" })).toBeTruthy();
    expect(window.location.hash).toBe("#/p/tab/sessions/2026-11-30-0007-start-tabhub-on-a-local-supabase-stack-01");
  });

  it("can be started in a project with no board", async () => {
    openAt("#/p/atlas/boards");
    expect(await screen.findByRole("button", { name: "New session" })).toBeTruthy();
  });

  it("keeps the slug within what the server takes", async () => {
    const [board] = await new FixtureClient().boards("tab");
    const issue = board?.columns.flatMap((c) => c.issues)[0];
    if (issue === undefined) throw new Error("no issue");
    const { slug = "" } = sessionDraft({ ...issue, title: `${"word ".repeat(30)}` });
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("the project menu", () => {
  it("starts with Boards, then Knowledge, and a project opens on its boards", async () => {
    openAt("#/p/tab");
    const menu = await screen.findByRole("navigation", { name: "Project menu" });
    const names = within(menu).getAllByRole("link").map((a) => a.querySelector("span")?.textContent);
    const sections = ["Boards", "Knowledge", "Code", "Sessions", "Inbox", "Status", "Genome", ...(HIVE_ENABLED ? ["Hive"] : [])];
    expect(names.slice(0, sections.length)).toEqual(sections);
    expect(within(menu).getByRole("link", { name: "Boards" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("the board fixtures", () => {
  it("name only cards the fixture vault has", async () => {
    const client = new FixtureClient();
    const named = fixtureBoards()["tab"]?.flatMap((b) => b.columns.flatMap((c) => c.issues.map((i) => i.card))) ?? [];
    expect(named.length).toBeGreaterThan(0);
    await waitFor(async () => {
      for (const path of named) await expect(client.card("tab", path)).resolves.toMatchObject({ path });
    });
  });
});
