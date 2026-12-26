import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { pathInRoot } from "../code/CodeCard";
import { isTyping } from "../lib/keys";
import { hrefFor, parseRoute } from "../lib/router";
import { App } from "../App";
import { FixtureClient } from "../api/fixture";

function renderApp(hash: string) {
  window.location.hash = hash;
  render(<App client={new FixtureClient()} />);
}

afterEach(() => window.localStorage.clear());

describe("the Code route", () => {
  it("names the open file, with its folders", () => {
    const route = { screen: "code", project: "tab", path: "src/a b.rs" } as const;
    expect(hrefFor(route)).toBe("#/p/tab/code/src/a%20b.rs");
    expect(parseRoute(hrefFor(route))).toEqual(route);
    expect(parseRoute("#/p/tab/code")).toEqual({ screen: "code", project: "tab", path: null });
  });

  it("knows a card's path only inside the editor's folder", () => {
    expect(pathInRoot("/w/tab", "/w/tab/doc", "wiki/a.hmd")).toBe("doc/wiki/a.hmd");
    expect(pathInRoot("/w/tab", "/w/tab-two/doc", "wiki/a.hmd")).toBeNull();
  });
});

describe("typing", () => {
  it("counts the code editor, which is no field", () => {
    document.body.innerHTML = '<div data-editor><div id="in"></div></div><div id="out"></div>';
    expect(isTyping(document.getElementById("in"))).toBe(true);
    expect(isTyping(document.getElementById("out"))).toBe(false);
  });
});

describe("the room", () => {
  const menu = () => screen.getByRole("navigation", { name: "Project menu" });
  const folded = () => within(menu()).getByRole("button", { expanded: false });

  it("folds the menu by hand, and keeps it folded", async () => {
    const user = userEvent.setup();
    renderApp("#/p/tab/knowledge");
    await user.click(await screen.findByRole("button", { name: /Fold/ }));
    expect(folded()).toBeTruthy();
    await user.keyboard("{Meta>}b{/Meta}");
    expect(within(menu()).getByRole("button", { expanded: true })).toBeTruthy();
  });

  it("folds the menu and the chat on the Code screen, and gives both back", async () => {
    const user = userEvent.setup();
    renderApp("#/p/tab/knowledge");
    await screen.findByRole("button", { name: /Fold/ });
    await user.keyboard("{Meta>}{Alt>}b{/Alt}{/Meta}");
    await waitFor(() => expect(document.querySelector(".project-frame--chat")).not.toBeNull());
    await user.click(within(menu()).getByRole("link", { name: "Code" }));
    await waitFor(() => expect(document.querySelector(".project-frame--chat")).toBeNull());
    expect(folded()).toBeTruthy();
    await user.click(within(menu()).getByRole("link", { name: "Knowledge" }));
    await waitFor(() => expect(document.querySelector(".project-frame--chat")).not.toBeNull());
    expect(within(menu()).getByRole("button", { expanded: true })).toBeTruthy();
  });
});
