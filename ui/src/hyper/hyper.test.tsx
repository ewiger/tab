import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { FixtureClient } from "../api/fixture";

/** Opens the last of `cards` in Knowledge, with all of them in the vault. */
async function show(cards: Record<string, string>, at = "") {
  const client = new FixtureClient();
  for (const [path, source] of Object.entries(cards)) await client.saveCard("tab", path, source);
  window.location.hash = `#/p/tab/knowledge/${Object.keys(cards).at(-1) ?? ""}${at}`;
  const { container } = render(<App client={client} />);
  const body = await waitFor(() => {
    const el = container.querySelector<HTMLElement>(".hyper");
    if (el === null) throw new Error("not rendered yet");
    return el;
  });
  return { client, body };
}

const cell = (hash: string, code = "from cards select title") =>
  `\`\`\`hql#eval\n${code}\n\`\`\`\n\n<!-- hql:output hash=${hash} status=ok -->\n\n| title |\n| --- |\n| One |\n\n<!-- /hql:output -->\n`;

describe("a card as HyperMarkDown", () => {
  it("shows an embedded section under a link to its card, with the links of that card", async () => {
    const { body } = await show({
      "deep/two.hmd": "# Two\n",
      "deep/one.hmd": "# One\n\nNot this.\n\n## Part\n\nThis, and [[two]] and [a file](./two.hmd).\n",
      "it/host.hmd": "# Host\n\n![[deep/one#Part]]\n",
    });
    const embed = within(body).getByRole("region", { name: "From deep/one#Part" });
    expect(within(embed).getByRole("link", { name: "deep/one#Part" }).getAttribute("href")).toBe("#/p/tab/knowledge/deep/one.hmd?at=Part");
    expect(embed.textContent).toContain("This, and");
    expect(embed.textContent).not.toContain("Not this.");
    for (const name of ["two", "a file"]) {
      expect(within(embed).getByRole("link", { name }).getAttribute("href")).toBe("#/p/tab/knowledge/deep/two.hmd");
    }
    await userEvent.click(within(embed).getByRole("button", { name: "Fold" }));
    expect(embed.textContent).not.toContain("This, and");
  });

  it("says why an embed or a link leads nowhere", async () => {
    const { body } = await show({ "x.hmd": "# X\n\n![[nowhere-at-all]]\n\n[[nor-this]] and [this](gone.hmd)\n" });
    expect(within(body).getByText(/does not resolve to a page/)).toBeTruthy();
    expect(within(body).getByText("nor-this").title).toBe("No card is named nor-this");
    expect(within(body).getByText("this").getAttribute("href")).toBeNull();
  });

  it("does not run for ever on cards that embed each other", async () => {
    const { body } = await show({ "a1.hmd": "# A\n\n![[b1]]\n", "b1.hmd": "# B\n\n![[a1]]\n" });
    expect(within(body).getByText(/embed cycle/)).toBeTruthy();
  });

  it("shows maths, callouts and footnotes", async () => {
    const { body } = await show({ "m.hmd": '# M\n\nSo $x^2$.[^1]\n\n!!! warning "Mind this"\n    The body.\n\n[^1]: The note.\n' });
    expect(body.querySelector(".katex")).not.toBeNull();
    expect(body.querySelector(".admonition.warning")?.textContent).toContain("The body.");
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const before = window.location.hash;
    await userEvent.click(within(body).getByRole("link", { name: "[1]" }));
    expect((scroll.mock.contexts[0] as Element).id).toBe("fn1");
    expect(window.location.hash).toBe(before);
  });

  it("renders no HTML, script or image that a card holds", async () => {
    const { body } = await show({
      "bad.hmd":
        '# Bad <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n<b onclick="x()">b</b>\n\n![pic](https://example.com/p.png) ![[<img src=x>]] [[x|<img src=x>]]\n\n[j](javascript:alert(1)) $\\href{javascript:alert(1)}{x}$ $\\includegraphics{https://example.com/q.png}$\n\n!!! note "<img src=x>"\n    <iframe src=x></iframe>\n',
    });
    expect(body.querySelector("img, script, iframe, b, [onclick], [onerror]")).toBeNull();
    for (const a of body.querySelectorAll("a[href]")) expect(a.getAttribute("href")).toMatch(/^(#|https:\/\/example\.com)/);
    expect(within(body).getByRole("link", { name: "Image: pic" }).getAttribute("target")).toBe("_blank");
  });

  it("shows a cell's saved output first, marks a stale one, and leaves a hidden cell out", async () => {
    const { body } = await show({ "c.hmd": `# C\n\n\`\`\`hql#eval hidden\nlet secret = 1\n\`\`\`\n\n${cell("0000")}` });
    expect(body.textContent).not.toContain("secret");
    const shown = within(body).getByRole("region", { name: /HQL cell/ });
    expect(within(shown).getByRole("cell", { name: "One" })).toBeTruthy();
    expect(shown.textContent).toContain("stale");
    expect(shown.textContent).not.toContain("select title");
    expect(body.textContent).not.toContain("hql:output");
    await userEvent.click(within(shown).getByRole("button", { name: "Code" }));
    expect(shown.textContent).toContain("select title");
  });

  it("runs a cell when asked, and saves its output and nothing else", async () => {
    const source = `# C\n\nBefore.\n\n${cell("0000")}\nAfter.\n`;
    const { client, body } = await show({ "r.hmd": source });
    const { scanCells, sha256 } = await import("./core");
    const hash = scanCells(source).cells[0]?.hash ?? "";
    const ran = vi.fn(async () => ({ cells: [{ index: 0, id: null, hash, status: "ok", markdown: "| title |\n| --- |\n| Two |" }] }));
    client.runCells = ran;
    const save = vi.spyOn(client, "saveCard");
    expect(ran).not.toHaveBeenCalled();
    await userEvent.click(within(body).getByRole("button", { name: "Run" }));
    expect(await within(body).findByRole("cell", { name: "Two" })).toBeTruthy();
    expect(within(body).queryByText(/stale/)).toBeNull();
    expect((save.mock.calls[0] as unknown[])[3]).toBe(sha256(source));
    const now = (await client.card("tab", "r.hmd")).source;
    expect(now).toContain("Before.");
    expect(now.endsWith("<!-- /hql:output -->\n\nAfter.\n")).toBe(true);
    expect(now).not.toContain("| One |");
  });

  it("says why a cell failed, and leaves the card as it was", async () => {
    const source = `# C\n\n${cell("0000")}`;
    const { client, body } = await show({ "r.hmd": source });
    const { scanCells } = await import("./core");
    const hash = scanCells(source).cells[0]?.hash ?? "";
    client.runCells = async () => ({ cells: [{ index: 0, id: null, hash, status: "error", markdown: "", diagnostics: [{ message: "no such name" }] }] });
    await userEvent.click(within(body).getByRole("button", { name: "Run" }));
    expect((await within(body).findByRole("alert")).textContent).toBe("no such name");
    client.runCells = async () => ({ cells: [{ index: 0, id: null, hash: "another", status: "ok", markdown: "x" }] });
    await userEvent.click(within(body).getByRole("button", { name: "Run" }));
    expect(await within(body).findByText(/nothing was written/)).toBeTruthy();
    expect((await client.card("tab", "r.hmd")).source).toBe(source);
  });

  it("draws a diagram as an image, and shows its source when it does not draw", async () => {
    const draw = vi.spyOn(FixtureClient.prototype, "draw").mockImplementation((async (engine: string) =>
      engine === "mermaid" ? { svg: '<svg viewBox="0 0 120 40"><script>alert(1)</script></svg>' } : { failure: "d2 is not installed" }) as never);
    const { body } = await show({ "d.hmd": "# D\n\n```mermaid#show\nflowchart LR\nA-->B\n```\n\n```d2#show\na -> b\n```\n" });
    const image = await within(body).findByRole("img", { name: "Mermaid diagram" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(image.getAttribute("width")).toBe("120");
    expect(body.querySelector("script, svg")).toBeNull();
    expect(await within(body).findByText("d2 is not installed")).toBeTruthy();
    expect(body.textContent).toContain("a -> b");
    expect(body.textContent).not.toContain("flowchart LR");
    draw.mockRestore();
  });

  it("goes to the heading or the block that a link names", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await show({ "p.hmd": "# P\n\nOne.\n\n## The part\n\nTwo.\n\nThree. ^here\n" }, "?at=The%20part");
    await waitFor(() => expect((scroll.mock.contexts[0] as Element).textContent).toBe("The part"));
    window.location.hash = "#/p/tab/knowledge/p.hmd?at=%5Ehere";
    await waitFor(() => expect((scroll.mock.contexts[1] as Element).textContent).toBe("Three."));
  });

  it("falls back to plain Markdown when the vault's texts cannot be read", async () => {
    const client = new FixtureClient();
    client.sources = () => Promise.reject(new Error("no such route"));
    window.location.hash = "#/p/tab/knowledge/stack.hmd";
    const { container } = render(<App client={client} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Stack" })).toBeTruthy();
    expect(container.querySelector(".hyper")).toBeNull();
  });
});
