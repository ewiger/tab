import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { hrefFor, parseRoute } from "../lib/router";

function openAt(hash: string, client = new FixtureClient()) {
  window.location.hash = hash;
  render(<App client={client} />);
}

describe("the Genome section", () => {
  it("has an address of its own", () => {
    expect(parseRoute("#/p/tab/genome")).toEqual({ screen: "genome", project: "tab" });
    expect(parseRoute("#/p/tab/genome/x").screen).toBe("missing");
    expect(hrefFor({ screen: "genome", project: "tab" })).toBe("#/p/tab/genome");
  });

  it("is in the project menu after Status, and shows the product genome", async () => {
    openAt("#/p/tab/genome");
    const menu = await screen.findByRole("navigation", { name: "Project menu" });
    const names = within(menu).getAllByRole("link").map((a) => a.textContent);
    expect(names.indexOf("Genome")).toBe(names.indexOf("Status") + 1);
    expect(within(menu).getByRole("link", { name: "Genome" }).getAttribute("aria-current")).toBe("page");
    expect(await screen.findByRole("article", { name: "Genome tab" })).toBeTruthy();
  });

  it("opens with g g", async () => {
    const user = userEvent.setup();
    openAt("#/p/tab/inbox");
    await screen.findByRole("navigation", { name: "Project menu" });
    await user.keyboard("gg");
    expect(window.location.hash).toBe("#/p/tab/genome");
  });

  it("says when the vault has no genome, and when it cannot be read", async () => {
    openAt("#/p/atlas/genome");
    expect(await screen.findByText(/No genome cards/)).toBeTruthy();
    const client = new FixtureClient();
    vi.spyOn(client, "hive").mockRejectedValue(new ApiError(500, "the genomes cannot be read"));
    openAt("#/p/tab/genome", client);
    expect((await screen.findByRole("alert")).textContent).toContain("the genomes cannot be read");
  });
});
