import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { fixtureBoards } from "../fixtures/boards";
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
    expect(parseRoute("#/p/tab/boards?board=issues%2Fkanban.yaml&issue=0007")).toEqual({
      screen: "boards",
      project: "tab",
      board: "issues/kanban.yaml",
      issue: "0007",
    });
    expect(parseRoute("#/p/tab/boards/extra").screen).toBe("missing");
    expect(hrefFor({ screen: "boards", project: "tab", board: "issues/kanban.yaml", issue: "0007" })).toBe(
      "#/p/tab/boards?board=issues%2Fkanban.yaml&issue=0007",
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
    expect(lanes.map((l) => l.getAttribute("aria-label"))).toEqual(["backlog, 1 issue", "todo, 4 issues", "doing, 2 issues", "done, 0 issues"]);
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

  it("flags where the board and a card disagree, instead of choosing a side", async () => {
    openAt("#/p/tab/boards");
    const second = await screen.findByTestId("issue-0002");
    const flag = within(second).getByText("card says backlog");
    expect(flag.getAttribute("title")).toContain("issues/kanban.yaml has it in todo");
    expect(within(screen.getByTestId("issue-0004")).getByText("no card")).toBeTruthy();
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
    expect(within(panel).getByRole("note").textContent).toContain("The card's **Column** line says backlog");
  });

  it("says so when the issue in the address is not on the board", async () => {
    openAt("#/p/tab/boards?issue=0999");
    expect(await screen.findByText("No issue 0999 on issues/kanban.yaml.")).toBeTruthy();
  });

  it("says where a board would be when the project has none", async () => {
    openAt("#/p/atlas/boards");
    expect(await screen.findByText(/its vault holds no/)).toBeTruthy();
  });
});

describe("the board fixtures", () => {
  it("name only cards the fixture vault has", async () => {
    const client = new FixtureClient();
    const cards = fixtureBoards()["tab"]?.flatMap((b) => b.columns.flatMap((c) => c.issues.map((i) => i.card))) ?? [];
    const named = cards.filter((c): c is string => c !== null);
    expect(named.length).toBeGreaterThan(0);
    await waitFor(async () => {
      for (const path of named) await expect(client.card("tab", path)).resolves.toMatchObject({ path });
    });
  });
});
