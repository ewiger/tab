// The same checks for the workbench, which has a screen of its own.  node check-workbench.mjs [hmd,ts,search,diff,disk,rust]
import { chromium } from "playwright-core";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
const parts = (process.argv[2] ?? "keys,hmd,ts,search,review,disk,rust").split(","), base = process.env.BASE ?? "http://127.0.0.1:7410", root = resolve(import.meta.dirname, "../..");
const exe = join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe }); const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) console.log("  console:", m.text().slice(0, 200)); });
const t = () => performance.now();
async function until(what, fn, limit = 60000) { const from = t(); for (;;) { const v = await fn().catch((e) => (process.env.DEBUG && console.log(String(e)), null)); if (v) { console.log(`${what}: ${Math.round(t() - from)} ms; ${typeof v === "string" ? v.replace(/\s+/g, " ").slice(0, 240) : ""}`); return v; } if (t() - from > limit) { console.log(`${what}: NOTHING after ${limit} ms`); return null; } await page.waitForTimeout(50); } }
const texts = async (sel) => { const a = await page.locator(sel).filter({ visible: true }).allInnerTexts(); return a.length ? `${a.length}: ${a.slice(0, 4).join(" | ")}` : null; };
const place = (path, needle, plus = 1) => { const all = readFileSync(join(root, path), "utf8").split("\n"), i = all.findIndex((l) => l.includes(needle)); return [i, all[i].indexOf(needle) + plus]; };
const go = (path, line, ch) => page.evaluate(async ([p, l, c]) => { const v = window.vscode, e = await v.window.showTextDocument(v.Uri.file(p), { preview: false }); const at = new v.Position(l, c); e.selection = new v.Selection(at, at); e.revealRange(new v.Range(at, at), v.TextEditorRevealType.InCenter); }, [join(root, path), line, ch]);
const text = (path) => page.evaluate((p) => window.vscode.workspace.textDocuments.find((d) => d.uri.path === p)?.getText() ?? "", join(root, path));
const active = () => page.evaluate(() => window.vscode.window.activeTextEditor?.document.uri.path ?? "");
const problems = (path) => page.evaluate((p) => window.vscode.languages.getDiagnostics(window.vscode.Uri.file(p)).map((d) => d.message).join(" | "), join(root, path));
const definition = async (path, needle, limit) => { await go(path, ...place(path, needle)); await page.waitForTimeout(300); await until("definition", async () => { await page.keyboard.press("F12"); await page.waitForTimeout(300); const a = await active(); return a.endsWith(path) ? null : a.replace(root, ""); }, limit); };
const hover = async (path, needle) => { await go(path, ...place(path, needle)); await page.waitForTimeout(300); await until("hover", async () => { await page.evaluate(() => window.vscode.commands.executeCommand("editor.action.showHover")); await page.waitForTimeout(250); return texts(".monaco-hover .hover-row"); }, 15000); await page.keyboard.press("Escape"); };
const list = ".suggest-widget.visible .monaco-list-row";

const begin = t(); await page.goto(`${base}/${process.env.PAGE ?? "workbench"}/?file=doc/proposals/TAB-0012/index.hmd`); await page.waitForSelector(".view-line span span"); console.log("first file shown", Math.round(t() - begin), "ms");
const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable");
const memory = async (when) => { await cdp.send("HeapProfiler.collectGarbage"); const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])); console.log(`heap ${when}: ${(m.JSHeapUsedSize / 1e6).toFixed(1)} MB, ${m.Nodes} nodes`); };
await page.waitForFunction(() => window.vscode); await page.waitForTimeout(2000); await memory("with one card");
if (parts.includes("keys")) {
  console.log("-- keys, from a field in Tab's header and from the editor");
  await page.evaluate(() => { const i = document.createElement("input"); i.id = "chat"; document.getElementById("tab").append(i); window.taken = false; addEventListener("keydown", (e) => setTimeout(() => (window.taken = e.defaultPrevented)), true); });
  for (const from of ["header", "editor"]) for (const k of ["Meta+P", "F1", "Meta+B", "Meta+F", "Meta+Shift+F", "Meta+W"]) {
    if (from === "header") await page.locator("#chat").focus(); else await page.locator(".view-lines").first().click();
    await page.keyboard.press(k); await page.waitForTimeout(300); console.log(`${from} ${k}: ${await page.evaluate(() => window.taken) ? "taken by the workbench" : "left alone"}`); await page.keyboard.press("Escape");
    if (from === "editor" && k === "Meta+B") await page.keyboard.press("Meta+B");
  }
  await go("doc/stack.hmd", 0, 0); await page.evaluate(() => window.vscode.commands.executeCommand("workbench.view.explorer"));
}
if (parts.includes("hmd")) {
  console.log("-- hmd-lsp"); const card = "doc/issues/0004-what-agent-relay-provides.hmd", [line] = place(card, "[[/proposals/TAB-0001");
  await hover(card, "[[/proposals/TAB-0001"); await definition(card, "[[/proposals/TAB-0001", 10000);
  await go(card, line + 1, 0); await page.keyboard.press("End"); await page.keyboard.press("Enter"); await page.keyboard.type("[[", { delay: 60 }); await until("list after [[", () => texts(list), 5000);
  await page.keyboard.type("TAB-0009", { delay: 60 }); await page.waitForTimeout(400); await page.keyboard.press("Enter"); await page.waitForTimeout(300); console.log("inserted:", (await text(card)).split("\n").filter((l) => l.includes("0009")).join(" / "));
  await page.keyboard.press("End"); await page.keyboard.type(" [[no-such-card]]", { delay: 30 }); await until("unresolved reference marked", () => problems(card), 8000);
}
if (parts.includes("ts")) {
  console.log("-- TypeScript"); const f = "ui/src/App.tsx"; await hover(f, "projectProblem(p.status"); await definition(f, "projectProblem(p.status", 10000);
  await go(f, 22, 0); await page.keyboard.press("Enter"); await page.keyboard.press("ArrowUp"); await page.keyboard.type("const s: number = shortSess", { delay: 80 }); await until("list for a name not imported", () => texts(list), 8000); await page.waitForTimeout(800); await page.keyboard.press("Enter"); await page.waitForTimeout(1000);
  console.log("lines:", (await text(f)).split("\n").filter((l) => l.includes("shortSession")).join(" / ")); await until("diagnostics", () => problems(f), 10000);
}
if (parts.includes("search")) {
  console.log("-- search"); await page.keyboard.press("Meta+P"); await page.waitForTimeout(500); await page.keyboard.type("server.rs", { delay: 50 }); await until("go to file", () => texts(".quick-input-list .monaco-list-row"), 8000); await page.keyboard.press("Escape");
  await page.evaluate(() => window.vscode.commands.executeCommand("workbench.action.findInFiles", { query: "EventIndex", triggerSearch: true })); await until("search in files", () => texts(".search-view .filematch, .search-view .linematch"), 20000); await page.screenshot({ path: ".tools/workbench-search.png" });
  await page.evaluate(() => window.vscode.commands.executeCommand("workbench.view.explorer"));
}
const toasts = () => texts(".notification-toast"), press = (label) => page.locator(".notification-toast").getByRole("button", { name: label }).first().click();
const scratch = (n) => { mkdirSync(join(root, "trial/editor/scratch"), { recursive: true }); return [`trial/editor/scratch/${n}`, join(root, "trial/editor/scratch", n)]; };
if (parts.includes("review")) {
  console.log("-- review"); const [f, full] = scratch("review.md"); writeFileSync(full, "# Sample\n\none\ntwo\nthree\n"); await page.waitForTimeout(700); await go(f, 0, 0);
  await page.evaluate(([p]) => window.review(p, "# Sample\n\none\ntwo\nthree\n", "# Sample\n\none, better\ntwo\nthree\nfour\n"), [f]);
  await until("Accept and Reject above the changes", () => texts(".codelens-decoration a"), 8000); await page.screenshot({ path: ".tools/workbench-review.png" });
  await page.locator(".codelens-decoration a", { hasText: "Accept" }).first().click(); await page.waitForTimeout(1200); console.log("left:", await texts(".codelens-decoration a"));
  await page.locator(".codelens-decoration a", { hasText: "Reject" }).first().click(); await page.waitForTimeout(1200); console.log("result:", JSON.stringify(await text(f)), "| disk still:", JSON.stringify(readFileSync(full, "utf8")));
}
if (parts.includes("disk")) {
  console.log("-- disk"); const [f, full] = scratch("disk.md"); const put = async (s) => { writeFileSync(full, s); await page.waitForTimeout(1200); };
  await put("one\ntwo\nthree\n"); await go(f, 1, 1); await page.waitForTimeout(500); await put("zero\none\ntwo\nthree\n"); console.log("clean file reloaded:", (await text(f)).includes("zero"));
  await page.keyboard.type("X"); console.log("caret kept its place:", (await text(f)).includes("tXwo"));
  await put("zero\none\ntwo\nTHREE\n"); console.log("told before saving:", await toasts());
  await page.evaluate(() => window.vscode.commands.executeCommand("workbench.action.findInFiles", { query: "THREE", triggerSearch: true })); await page.waitForTimeout(1500); // a search reads the file
  await go(f, 0, 0); await page.keyboard.press("Meta+S"); await page.waitForTimeout(1500);
  console.log("save refused with `Unavailable`: disk untouched:", !readFileSync(full, "utf8").includes("X"), "| still edited:", await page.evaluate((p) => window.vscode.workspace.textDocuments.find((d) => d.uri.path === p).isDirty, full), "|", await toasts()); await page.screenshot({ path: ".tools/workbench-refused.png" });
  await press("Compare"); await page.waitForTimeout(1500); console.log("compare shows both:", await page.locator(".monaco-diff-editor").filter({ visible: true }).count() > 0); await page.screenshot({ path: ".tools/workbench-compare.png" });
  await page.evaluate(() => window.vscode.commands.executeCommand("notifications.clearAll")); await go(f, 0, 0);
  await put("zero\none\ntwo\nthree, and more\n"); console.log("told again:", await toasts()); await press("Keep mine"); await page.waitForTimeout(500); await page.keyboard.press("Meta+S"); await page.waitForTimeout(1500);
  console.log("after Keep mine and save:", JSON.stringify(readFileSync(full, "utf8")), "|", await toasts());
  if (!readFileSync(full, "utf8").includes("X")) { await press("Overwrite"); await page.waitForTimeout(1500); console.log("after VS Code's own Overwrite:", JSON.stringify(readFileSync(full, "utf8"))); }
}
if (parts.includes("rust")) {
  console.log("-- rust-analyzer"); const f = "crates/tab/src/server.rs"; await definition(f, "EventIndex;", 240000); await hover(f, "EventIndex;");
  await go(f, place(f, "/// The address the server binds", 0)[0] - 1, 0); await page.keyboard.press("Enter"); await page.keyboard.type("fn other() -> u32 { HashMa", { delay: 80 }); await until("list for a name not imported", () => texts(list), 10000); await page.waitForTimeout(1000); await page.keyboard.press("Enter"); await page.waitForTimeout(1500);
  console.log("lines:", (await text(f)).split("\n").filter((l) => l.includes("HashMap")).join(" / ")); await until("diagnostics", () => problems(f), 20000); await page.screenshot({ path: ".tools/workbench-rust.png" });
}
await memory("at the end"); await browser.close(); rmSync(join(root, "trial/editor/scratch"), { recursive: true, force: true });
