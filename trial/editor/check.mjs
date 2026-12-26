// Drives a candidate in Chrome as a person would, and prints what came of it.
//   node check.mjs monaco|cm|third [hmd,ts,review,disk,rust]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const which = process.argv[2], parts = (process.argv[3] ?? "load,hmd,ts,review,disk,rust").split(",");
const base = process.env.BASE ?? "http://127.0.0.1:7410", root = resolve(import.meta.dirname, "../..");
const exe = join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 200)));
page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && !/find message for key|404/.test(m.text())) console.log("  console:", m.text().slice(0, 200)); });
const S = which !== "cm"
  ? { lines: "#root .view-line", lint: ".squiggly-error, .squiggly-warning", list: ".suggest-widget.visible .monaco-list-row", hover: ".monaco-hover:not(.hidden) .hover-row, .monaco-resizable-hover .hover-row" }
  : { lines: ".cm-line", lint: ".cm-lintRange-error, .cm-lintRange-warning", list: ".cm-tooltip-autocomplete li", hover: ".cm-tooltip-hover" };
const t = () => performance.now();
async function until(what, fn, limit = 60000) {
  const from = t();
  for (;;) { const v = await fn().catch(() => null); if (v) { console.log(`${what}: ${Math.round(t() - from)} ms; ${typeof v === "string" ? v.replace(/\s+/g, " ").slice(0, 220) : ""}`); return v; }
    if (t() - from > limit) { console.log(`${what}: NOTHING after ${limit} ms`); return null; } await page.waitForTimeout(50); }
}
const go = (path, line, character) => page.evaluate(([p, l, c]) => window.trial.open(p, { line: l, character: c }), [path, line, character]);
const texts = async (sel) => { const all = await page.locator(sel).filter({ visible: true }).allInnerTexts(); return all.length ? `${all.length}: ${all.slice(0, 4).join(" | ")}` : null; };
const place = (path, needle, plus = 1) => { const all = readFileSync(join(root, path), "utf8").split("\n"); const i = all.findIndex((l) => l.includes(needle)); return [i, all[i].indexOf(needle) + plus]; };
const text = (path) => page.evaluate((p) => window.trial.editor.text(p), path);
const active = () => page.locator("nav button.on").innerText();
async function hover(what, path, needle) {
  await go(path, ...place(path, needle)); await page.waitForTimeout(300);
  // The word under the pointer, found from the caret.
  const box = await page.evaluate(() => { const c = document.querySelector(".cm-editor:not([style*='none']) .cm-cursor-primary, .monaco-editor .cursors-layer .cursor"); const r = [...document.querySelectorAll(".cm-cursor-primary, .monaco-editor .cursors-layer .cursor")].map((x) => x.getBoundingClientRect()).find((x) => x.height > 0) ?? c?.getBoundingClientRect(); return r && { x: r.x, y: r.y + r.height / 2 }; });
  if (!box) { console.log(what, "no caret"); return; }
  await page.mouse.move(box.x + 40, box.y + 200); await page.mouse.move(box.x + 4, box.y, { steps: 5 });
  await until(what, () => texts(S.hover), 15000); await page.mouse.move(5, 5); await page.waitForTimeout(400);
}
async function definition(what, path, needle, limit) {
  await go(path, ...place(path, needle)); await page.waitForTimeout(300);
  await until(what, async () => { await page.keyboard.press("F12"); await page.waitForTimeout(250); const now = await active(); return path.endsWith(now.replace(" •", "")) ? null : now; }, limit);
}
async function complete(what, path, needle, plus, typed) {
  await go(path, ...place(path, needle, plus)); await page.waitForTimeout(300);
  await page.keyboard.type(typed, { delay: 60 });
  return until(what, () => texts(S.list), 20000);
}

const begin = t();
await page.goto(`${base}/${which}/?file=doc/proposals/TAB-0012/index.hmd`);
await until("first file shown, from navigation", () => texts(S.lines)); console.log("  total", Math.round(t() - begin), "ms");
const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable");
const memory = async (when) => { await cdp.send("HeapProfiler.collectGarbage"); const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])); console.log(`heap ${when}: ${(m.JSHeapUsedSize / 1e6).toFixed(1)} MB, ${m.Nodes} nodes`); };
await page.waitForTimeout(1500); await memory("with one card");

if (parts.includes("hmd")) {
  console.log("-- hmd-lsp");
  const card = "doc/issues/0004-what-agent-relay-provides.hmd";
  await hover("hover", card, "[[/proposals/TAB-0001"); await definition("definition", card, "[[/proposals/TAB-0001");
  const [line] = place(card, "[[/proposals/TAB-0001");
  await go(card, line + 1, 0); await page.keyboard.press("End"); await page.keyboard.press("Enter");
  await page.keyboard.type("[[", { delay: 60 }); await until("list after [[", () => texts(S.list), 5000);
  await page.keyboard.type("TAB-0009", { delay: 60 }); await page.waitForTimeout(400); await page.keyboard.press("Enter"); await page.waitForTimeout(300);
  console.log("inserted:", (await text(card)).split("\n").filter((l) => l.includes("0009")).join(" / "));
  await page.keyboard.press("End"); await page.keyboard.type(" [[no-such-card]]", { delay: 30 });
  await until("unresolved reference marked", () => texts(S.lint), 8000);
  await page.screenshot({ path: `.tools/${which}-hmd.png` });
  writeFileSync(join(root, "doc/no-such-card.hmd"), "# Now there is\n"); await until("mark gone once an agent wrote the card", async () => ((await page.locator(S.lint).filter({ visible: true }).count()) === 0 ? "yes" : null), 8000); rmSync(join(root, "doc/no-such-card.hmd"));
}
if (parts.includes("ts")) {
  console.log("-- TypeScript");
  await hover("hover", "ui/src/App.tsx", "projectProblem(p.status"); await definition("definition", "ui/src/App.tsx", "projectProblem(p.status");
  await go("ui/src/App.tsx", ...place("ui/src/App.tsx", "projectProblem(p.status", "projectProblem(p.".length)); await page.keyboard.press("Control+Space"); await until("completion on request", () => texts(S.list), 10000); await page.keyboard.press("Escape");
  await go("ui/src/App.tsx", 21, 0); await page.keyboard.type("const wrong: number = 'a';", { delay: 20 }); await until("diagnostics", () => texts(S.lint), 10000);
  // An import the file has not got: accepted from the list, does the import line come too?
  await go("ui/src/App.tsx", 22, 0); await page.keyboard.press("Enter"); await page.keyboard.press("ArrowUp"); await page.keyboard.type("const s = shortSess", { delay: 80 }); await until("list for a name not imported", () => texts(S.list), 8000);
  await page.waitForTimeout(800); await page.keyboard.press("Enter"); await page.waitForTimeout(1500);
  console.log("lines with shortSession:", (await text("ui/src/App.tsx")).split("\n").filter((l) => l.includes("shortSession")).join(" / "));
  await page.screenshot({ path: `.tools/${which}-ts.png` });
}
if (parts.includes("review")) {
  console.log("-- review");
  await go("doc/stack.hmd", 0, 0); await page.waitForTimeout(300); const before = await text("doc/stack.hmd");
  await page.getByText("Show a proposed change").click(); await page.waitForTimeout(1200); await page.screenshot({ path: `.tools/${which}-review.png` });
  const accept = page.getByRole("button", { name: "Accept" }), reject = page.getByRole("button", { name: "Reject" });
  console.log("accept buttons", await accept.count(), "reject buttons", await reject.count());
  await accept.first().click(); await page.waitForTimeout(700); await reject.first().click({ timeout: 5000 }).catch((e) => console.log("reject failed", String(e).slice(0, 100))); await page.waitForTimeout(700);
  const after = await text("doc/stack.hmd"); console.log("first taken:", after.includes("proposed one"), "second refused:", !after.includes("proposed two"), "otherwise unchanged:", after.replace("<!-- proposed one -->\n", "") === before);
}
if (parts.includes("disk")) {
  console.log("-- disk");
  const file = "trial/editor/scratch/sample.md", full = join(root, file); mkdirSync(join(root, "trial/editor/scratch"), { recursive: true }); writeFileSync(full, "# Sample\n\none\ntwo\nthree\n");
  await page.waitForTimeout(500); await go(file, 3, 1); await page.waitForTimeout(400);
  writeFileSync(full, "# Sample\n\nzero\none\ntwo\nthree\n"); await until("clean file reloaded", async () => ((await text(file)).includes("zero") ? "yes" : null), 8000);
  await page.keyboard.type("X"); console.log("caret kept its place:", (await text(file)).includes("tXwo"));
  writeFileSync(full, "# Sample\n\nzero\none\ntwo\nTHREE\n"); await until("edited file: warned", () => texts("button.warn"), 8000);
  console.log("my text still there:", (await text(file)).includes("tXwo")); await page.getByText("Save", { exact: true }).click(); await page.waitForTimeout(400);
  console.log("save refused:", await page.locator("#note").innerText(), "| disk untouched:", !readFileSync(full, "utf8").includes("X"));
  await page.locator("button.warn").click(); await page.waitForTimeout(1000); await page.screenshot({ path: `.tools/${which}-conflict.png` });
}
if (parts.includes("rust")) {
  console.log("-- rust-analyzer");
  const file = "crates/tab/src/server.rs";
  await go(file, 0, 0); await definition("definition across files", file, "EventIndex;", 240000); await hover("hover", file, "EventIndex;");
  await go(file, ...place(file, "/// The address the server binds", 0)); await page.keyboard.type("fn wrong(p: PathBuf) -> u32 { p. }", { delay: 40 }); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("Control+Space");
  await until("completion", () => texts(S.list), 20000); await page.keyboard.type("to_str", { delay: 60 }); await page.waitForTimeout(700); await page.keyboard.press("Enter"); await until("diagnostics", () => texts(S.lint), 30000); await page.screenshot({ path: `.tools/${which}-rust1.png` });
  await go(file, place(file, "/// The address the server binds", 0)[0] - 1, 0); await page.keyboard.press("Enter"); await page.keyboard.type("fn other() { let _ = HashMa", { delay: 80 }); await until("list for a name not imported", () => texts(S.list), 10000); await page.waitForTimeout(1000); await page.keyboard.press("Enter"); await page.waitForTimeout(2000);
  console.log("import added:", (await text(file)).split("\n").filter((l) => l.includes("HashMap")).join(" / "));
  await page.screenshot({ path: `.tools/${which}-rust.png` });
}
await page.waitForTimeout(500); await memory("at the end");
await browser.close(); rmSync(join(root, "trial/editor/scratch"), { recursive: true, force: true });
