// The same checks for the workbench, which has a screen of its own.  node check-workbench.mjs [hmd,ts,search,diff,disk,rust]
import { chromium } from "playwright-core";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const parts = (process.argv[2] ?? "hmd,ts,search,diff,disk,rust").split(","), base = process.env.BASE ?? "http://127.0.0.1:7410", root = resolve(import.meta.dirname, "../..");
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

const begin = t(); await page.goto(`${base}/workbench/?file=doc/proposals/TAB-0012/index.hmd`); await page.waitForSelector(".view-line span span"); console.log("first file shown", Math.round(t() - begin), "ms");
const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable");
const memory = async (when) => { await cdp.send("HeapProfiler.collectGarbage"); const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])); console.log(`heap ${when}: ${(m.JSHeapUsedSize / 1e6).toFixed(1)} MB, ${m.Nodes} nodes`); };
await page.waitForFunction(() => window.vscode); await page.waitForTimeout(2000); await memory("with one card");
if (parts.includes("hmd")) {
  console.log("-- hmd-lsp"); const card = "doc/issues/0004-what-agent-relay-provides.hmd", [line] = place(card, "[[/proposals/TAB-0001");
  await hover(card, "[[/proposals/TAB-0001"); await definition(card, "[[/proposals/TAB-0001", 10000);
  await go(card, line + 1, 0); await page.keyboard.press("End"); await page.keyboard.press("Enter"); await page.keyboard.type("[[", { delay: 60 }); await until("list after [[", () => texts(list), 5000);
  await page.keyboard.type("0009", { delay: 60 }); await page.waitForTimeout(400); await page.keyboard.press("Enter"); await page.waitForTimeout(300); console.log("inserted:", (await text(card)).split("\n").filter((l) => l.includes("0009")).join(" / "));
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
if (parts.includes("diff")) {
  console.log("-- diff");
  await page.evaluate(async (p) => { const v = window.vscode, head = await (await fetch("/api/head?path=doc/stack.hmd")).json(); v.workspace.registerTextDocumentContentProvider("head", { provideTextDocumentContent: () => head.text.replace("# Stack", "# Old stack") }); await v.commands.executeCommand("vscode.diff", v.Uri.parse("head:/doc/stack.hmd"), v.Uri.file(p), "stack.hmd: proposed"); }, join(root, "doc/stack.hmd"));
  await page.waitForTimeout(1500); console.log("diff shown", await texts(".monaco-diff-editor .line-insert"), "| buttons for each change:", await page.locator(".monaco-diff-editor .gutterItem, .arrow-revert-change").count()); await page.screenshot({ path: ".tools/workbench-diff.png" });
}
if (parts.includes("disk")) {
  console.log("-- disk"); const f = "trial/editor/sample.md", full = join(root, f); writeFileSync(full, "# Sample\n\none\ntwo\nthree\n"); await page.waitForTimeout(700); await go(f, 3, 1); await page.waitForTimeout(500);
  writeFileSync(full, "# Sample\n\nzero\none\ntwo\nthree\n"); await until("clean file reloaded", async () => ((await text(f)).includes("zero") ? "yes" : null), 8000);
  await page.keyboard.type("X"); console.log("caret kept its place:", (await text(f)).includes("tXwo"));
  await page.waitForTimeout(300); writeFileSync(full, "# Sample\n\nzero\none\ntwo\nTHREE\n"); await page.waitForTimeout(1500); await page.screenshot({ path: ".tools/workbench-disk.png" }); console.log("my text still there:", (await text(f)).includes("tXwo"), "| told before saving:", await texts(".notification-toast"));
  await page.keyboard.press("Meta+S"); await until("save refused", () => texts(".notification-toast"), 8000); console.log("disk untouched:", !readFileSync(full, "utf8").includes("X")); await page.screenshot({ path: ".tools/workbench-conflict.png" });
}
if (parts.includes("rust")) {
  console.log("-- rust-analyzer"); const f = "crates/tab/src/server.rs"; await definition(f, "EventIndex;", 240000); await hover(f, "EventIndex;");
  await go(f, place(f, "/// The address the server binds", 0)[0] - 1, 0); await page.keyboard.press("Enter"); await page.keyboard.type("fn other() -> u32 { HashMa", { delay: 80 }); await until("list for a name not imported", () => texts(list), 10000); await page.waitForTimeout(1000); await page.keyboard.press("Enter"); await page.waitForTimeout(1500);
  console.log("lines:", (await text(f)).split("\n").filter((l) => l.includes("HashMap")).join(" / ")); await until("diagnostics", () => problems(f), 20000); await page.screenshot({ path: ".tools/workbench-rust.png" });
}
await memory("at the end"); await browser.close(); rmSync(join(root, "trial/editor/sample.md"), { force: true });
