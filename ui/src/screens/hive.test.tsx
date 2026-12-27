import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { fixtureHives } from "../fixtures/hive";
import { HIVE_ENABLED } from "../lib/features";
import { lineage } from "../lib/hive";
import { parseRoute, hrefFor } from "../lib/router";

function openAt(hash: string, client = new FixtureClient()) {
  window.location.hash = hash;
  const view = render(<App client={client} />);
  return { client, ...view };
}

async function hiveTabs(): Promise<string[]> {
  const nav = await screen.findByRole("navigation", { name: "Hive views" });
  return within(nav)
    .getAllByRole("link")
    .map((a) => a.textContent ?? "");
}

describe("the Hive route", () => {
  it("reads and writes the hive's tabs", () => {
    expect(parseRoute("#/p/hive/hive")).toEqual({ screen: "hive", project: "hive", tab: null });
    expect(parseRoute("#/p/hive/hive/seeds")).toEqual({ screen: "hive", project: "hive", tab: "seeds" });
    expect(parseRoute("#/p/hive/hive/nope").screen).toBe("missing");
    expect(hrefFor({ screen: "hive", project: "hive", tab: "interactions" })).toBe("#/p/hive/hive/interactions");
  });

  it.skipIf(!HIVE_ENABLED)("is in the project menu after Genome", async () => {
    openAt("#/p/hive/hive");
    const menu = await screen.findByRole("navigation", { name: "Project menu" });
    const labels = within(menu)
      .getAllByRole("link")
      .map((a) => a.textContent);
    expect(labels.slice(0, 8)).toEqual(["Boards", "Knowledge", "Code", "Sessions", "Inbox", "Status", "Genome", "Hive"]);
    expect(within(menu).getByRole("link", { name: "Hive" }).getAttribute("aria-current")).toBe("page");
  });

  it.skipIf(!HIVE_ENABLED)("opens with g v", async () => {
    const user = userEvent.setup();
    openAt("#/p/hive/inbox");
    await screen.findByRole("navigation", { name: "Project menu" });
    await user.keyboard("gv");
    expect(window.location.hash).toBe("#/p/hive/hive");
    expect(await screen.findByRole("heading", { level: 1, name: "Hive" })).toBeTruthy();
  });
});

describe.skipIf(!HIVE_ENABLED)("a hive", () => {
  it("has five tabs and opens on Population", async () => {
    openAt("#/p/hive/hive");
    expect(await hiveTabs()).toEqual(["Population", "Genomes", "Interactions", "Leaps and decisions", "Seeds"]);
    expect(screen.getByRole("link", { name: "Population" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText(/3 organisms and 8 genomes, under the Sovereign jo/)).toBeTruthy();
  });

  it("shows the population: generations in order with their seals, and the lineage", async () => {
    openAt("#/p/hive/hive/population");
    const ada = await screen.findByRole("listitem", { name: "Organism ada" });
    const generations = within(ada).getAllByRole("listitem");
    expect(generations.map((g) => g.querySelector(".generation__number")?.textContent)).toEqual(["g0", "g1"]);
    expect(generations[0]?.querySelector(".seal")?.textContent).toBe("intact");
    expect(generations[1]?.querySelector(".seal")?.textContent).toBe("open");
    expect(within(screen.getByRole("listitem", { name: "Organism bea" })).getByText("broken")).toBeTruthy();

    const tree = screen.getByRole("list", { name: "Lineage" });
    const roots = [...tree.children];
    expect(roots).toHaveLength(1);
    expect(roots[0]?.querySelector(".lineage__node strong")?.textContent).toBe("genesis g0");
    const node = (label: string) => within(tree).getByText(label).closest("li");
    expect(node("proto g0")?.querySelector(".tag")?.textContent).toBe("by leap");
    expect(node("protoagent")?.querySelector(".tag")?.textContent).toBe("leap design");
    expect(node("bea g0")?.querySelector(".tag")?.textContent).toBe("fork");
    expect(node("ada g1")?.querySelector(".tag")?.textContent).toBe("next generation");
    // proto descends from the leap design, which descends from Genesis.
    expect(node("protoagent")?.contains(node("proto g0") ?? null)).toBe(true);
  });

  it("shows every genome, marks open work, and filters by kind", async () => {
    const user = userEvent.setup();
    openAt("#/p/hive/hive/genomes");
    const tab = await screen.findByRole("article", { name: "Genome tab" });
    expect(within(tab).getByText("product")).toBeTruthy();
    expect(within(tab).getByText("8 open work")).toBeTruthy();
    const ci = within(tab).getByRole("rowheader", { name: /Continuous integration/ });
    expect(within(ci).getByText("open work")).toBeTruthy();
    expect(within(within(tab).getByRole("rowheader", { name: "Identity" })).queryByText("open work")).toBeNull();
    expect(within(within(tab).getByRole("rowheader", { name: "Agent Relay" })).queryByText("open work")).toBeNull();

    const proto = screen.getByRole("article", { name: "Genome proto g0" });
    expect(within(within(proto).getByRole("list", { name: "Gives rise to" })).getByText("software developer agent")).toBeTruthy();
    for (const gene of ["Founding idea", "Leap", "Read the work", "Change the code", "Verify", "Report", "Ask"]) {
      expect(within(proto).getByRole("rowheader", { name: gene })).toBeTruthy();
    }

    await user.selectOptions(screen.getByRole("combobox", { name: "Genome kind" }), "product");
    expect(screen.getAllByRole("article")).toHaveLength(1);
    await user.selectOptions(screen.getByRole("combobox", { name: "Genome kind" }), "organism");
    expect(screen.getAllByRole("article")).toHaveLength(7);
    expect(screen.queryByRole("article", { name: "Genome tab" })).toBeNull();
  });

  it("shows interactions as generations against product genes", async () => {
    openAt("#/p/hive/hive/interactions");
    const matrix = await screen.findByRole("table", { name: "Interactions" });
    const columns = within(matrix)
      .getAllByRole("columnheader")
      .map((c) => c.textContent);
    expect(columns).toEqual(["Product gene", "ada g0", "ada g1", "bea g0", "proto g0"]);
    const cells = (gene: string) =>
      within(within(matrix).getByRole("rowheader", { name: new RegExp(`^${gene}`) }).closest("tr") as HTMLElement)
        .getAllByRole("cell")
        .map((c) => c.textContent);
    expect(cells("Continuous integration")).toEqual(["expressed", "·", "·", "·"]);
    expect(cells("Incremental reading")).toEqual(["partial", "expressed", "·", "·"]);
    expect(cells("Event index")).toEqual(["·", "·", "·", "failed"]);
    expect(screen.getByText("Training issue: find the open work")).toBeTruthy();
  });

  it("shows the leaps, authorised or not, and the Sovereign's operations in order", async () => {
    openAt("#/p/hive/hive/leaps");
    const protoagent = await screen.findByRole("listitem", { name: "Leap protoagent" });
    expect(within(protoagent).getByText("authorised")).toBeTruthy();
    expect(within(protoagent).getByText("software developer agent")).toBeTruthy();
    expect(within(protoagent).getByText("Reached by proto g0")).toBeTruthy();
    expect(within(screen.getByRole("listitem", { name: "Leap reviewer" })).getByText("not authorised")).toBeTruthy();

    const ops = within(screen.getByRole("list", { name: "Operations" })).getAllByRole("listitem");
    expect(ops.map((o) => o.querySelector(".kind")?.textContent)).toEqual(["genesis", "decision", "leap", "selection"]);
  });

  it("shows the seeds and assembles a new one through the client", async () => {
    const user = userEvent.setup();
    const client = new FixtureClient();
    const create = vi.spyOn(client, "createSeed");
    openAt("#/p/hive/hive/seeds", client);
    const seeds = await screen.findByRole("list", { name: "Seeds" });
    expect(within(seeds).getByText("ci-and-reading")).toBeTruthy();
    expect(within(seeds).getByText("ada g0")).toBeTruthy();

    const form = screen.getByRole("form", { name: "Assemble a seed" });
    await user.type(within(form).getByRole("textbox", { name: /Name/ }), "proto-and-tab");
    await user.click(within(form).getByRole("checkbox", { name: /proto g0/ }));
    await user.click(within(form).getByRole("checkbox", { name: /^tab/ }));
    await user.type(within(form).getByRole("textbox", { name: "Note" }), "The leap meets the product.");
    await user.click(within(form).getByRole("button", { name: "Assemble" }));

    await waitFor(() => expect(within(screen.getByRole("list", { name: "Seeds" })).getByText("proto-and-tab")).toBeTruthy());
    expect(create).toHaveBeenCalledWith("hive", {
      name: "proto-and-tab",
      genomes: ["organisms/proto/g0/genome.hmd", "genome/tab.hmd"],
      note: "The leap meets the product.",
    });
    expect(screen.getByRole("status").textContent).toContain("seeds/proto-and-tab.hmd");
  });

  it("shows the server's refusal of a seed that already exists", async () => {
    const user = userEvent.setup();
    const client = new FixtureClient();
    const create = vi.spyOn(client, "createSeed");
    openAt("#/p/hive/hive/seeds", client);
    const form = await screen.findByRole("form", { name: "Assemble a seed" });
    await user.type(within(form).getByRole("textbox", { name: /Name/ }), "ci-and-reading");
    await user.click(within(form).getByRole("checkbox", { name: /ada g0/ }));
    await user.click(within(form).getByRole("button", { name: "Assemble" }));

    const alert = await within(form).findByRole("alert");
    expect(alert.textContent).toContain("already exists");
    const refusal: unknown = await create.mock.results[0]?.value?.catch((e: unknown) => e);
    expect(refusal instanceof ApiError && refusal.status).toBe(409);
    expect(within(screen.getByRole("list", { name: "Seeds" })).getAllByRole("heading")).toHaveLength(1);
    expect(within(form).getByRole("textbox", { name: /Name/ })).toHaveProperty("value", "ci-and-reading");
  });

  it("shows a bad name's refusal from the API", async () => {
    const user = userEvent.setup();
    openAt("#/p/hive/hive/seeds");
    const form = await screen.findByRole("form", { name: "Assemble a seed" });
    await user.type(within(form).getByRole("textbox", { name: /Name/ }), "Not A Slug");
    await user.click(within(form).getByRole("checkbox", { name: /ada g0/ }));
    await user.click(within(form).getByRole("button", { name: "Assemble" }));
    expect((await within(form).findByRole("alert")).textContent).toContain("is not a seed name");
  });
});

describe.skipIf(!HIVE_ENABLED)("a project that is not a hive", () => {
  it("shows Genomes only, with its product genome and a one-line explanation", async () => {
    openAt("#/p/tab/hive");
    expect(await hiveTabs()).toEqual(["Genomes"]);
    expect(screen.getByRole("note").textContent).toMatch(/not a hive/);
    expect(screen.getByRole("article", { name: "Genome tab" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Lineage" })).toBeNull();
  });

  it("falls back to Genomes from another tab's address", async () => {
    openAt("#/p/tab/hive/seeds");
    expect(await hiveTabs()).toEqual(["Genomes"]);
    expect(screen.queryByRole("form", { name: "Assemble a seed" })).toBeNull();
    expect(screen.getByRole("article", { name: "Genome tab" })).toBeTruthy();
  });

  it("says there is nothing to show without genome cards", async () => {
    openAt("#/p/atlas/hive");
    expect(await screen.findByText(/no card's frontmatter has a genome: mapping/)).toBeTruthy();
  });
});

describe.skipIf(!HIVE_ENABLED)("the Hive's states", () => {
  it("shows the server's error", async () => {
    const client = new FixtureClient();
    vi.spyOn(client, "hive").mockRejectedValue(new ApiError(500, "the hive cannot be read"));
    openAt("#/p/hive/hive", client);
    expect((await screen.findByRole("alert")).textContent).toContain("the hive cannot be read");
  });

  it("shows loading until the answer comes", async () => {
    const client = new FixtureClient();
    vi.spyOn(client, "hive").mockReturnValue(new Promise(() => undefined));
    openAt("#/p/hive/hive", client);
    expect(await screen.findByText("Loading…")).toBeTruthy();
  });
});

describe("the fixture hive", () => {
  it("draws one lineage from Genesis", () => {
    const hive = fixtureHives().hive;
    if (hive === undefined) throw new Error("no fixture hive");
    const roots = lineage(hive);
    expect(roots.map((r) => r.genome.name)).toEqual(["genesis"]);
    expect(roots[0]?.children.map((c) => c.genome.path)).toEqual(["organisms/ada/g0/genome.hmd", "leaps/protoagent.hmd"]);
  });
});

describe.skipIf(HIVE_ENABLED)("while Hive is paused", () => {
  it("is not in the project menu", async () => {
    openAt("#/p/hive/inbox");
    const menu = await screen.findByRole("navigation", { name: "Project menu" });
    expect(within(menu).queryByRole("link", { name: "Hive" })).toBeNull();
  });

  it("does not open with g v", async () => {
    const user = userEvent.setup();
    openAt("#/p/hive/inbox");
    await screen.findByRole("navigation", { name: "Project menu" });
    await user.keyboard("gv");
    expect(window.location.hash).toBe("#/p/hive/inbox");
  });

  it("says so at its address, and points to Boards", async () => {
    openAt("#/p/hive/hive");
    expect(await screen.findByRole("heading", { level: 1, name: "Hive is paused" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Boards" }).getAttribute("href")).toBe("#/p/hive/boards");
  });
});
