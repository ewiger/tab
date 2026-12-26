// Load time, size and memory of each page on one card, language server for cards running, nothing saved.  node measure.mjs > results/measure.txt
// Medians of 7 fresh browsers. The order is turned each round, so that a busy machine does not hit one candidate alone.
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { homedir, loadavg } from "node:os"; import { join } from "node:path";
const base = process.env.BASE ?? "http://127.0.0.1:7410", exe = join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const pages = {
  shell: ["textarea.plain", "React, Tab's small shell, a plain text field; no editor, no language client"],
  cm: [".cm-line", "the shell + CodeMirror, its language client, its diff"],
  monaco: [".view-line span span", "the shell + Monaco with 5 languages, its language client and the mends, its diff"],
  third: [".view-line span span", "the shell + Monaco from VS Code's library, VS Code's extension host and language client, 3 grammars, themes"],
  parts: [".view-line span span", "a React layout of ours + VS Code's tree, search, source control, editor with tabs, problems and terminal panel; no title, status or icon bars"],
  workbench: [".view-line span span", "no React, no shell of ours; all of VS Code's screen: tree, tabs, search, source control, terminal panel, problems, settings"],
};
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1], names = Object.keys(pages), all = Object.fromEntries(names.map((n) => [n, { cold: [], warm: [], heap: [], rss: [] }]));
console.log(`${new Date().toISOString()}  Chrome for Testing, headless, load average ${loadavg().map((x) => x.toFixed(1)).join(" ")}`);
let failed = 0;
for (let i = 0; i < 7; i++) for (const name of [...names.slice(i % names.length), ...names.slice(0, i % names.length)]) {
  const [sel] = pages[name], r = all[name], browser = await chromium.launch({ executablePath: exe }), page = await browser.newPage({ viewport: { width: 1500, height: 900 } }), bodies = [];
  if (i === 0) page.on("response", (x) => { if (x.url().includes(`/${name}/`)) bodies.push(x.body().catch(() => Buffer.alloc(0))); });
  const open = async () => { const t = performance.now(); await page.goto(`${base}/${name}/?file=doc/stack.hmd`); await page.waitForSelector(sel, { timeout: 15000 }); await page.waitForFunction((s) => { const e = document.querySelector(s); return (e.value ?? e.textContent).length > 0; }, sel); return performance.now() - t; };
  try {
    r.cold.push(await open()); r.warm.push(await open()); await page.waitForTimeout(3000);
    if (i === 0) { const b = await Promise.all(bodies.splice(0)); r.raw = b.reduce((n, x) => n + x.length, 0) / 2; r.gz = b.reduce((n, x) => n + (x.length ? gzipSync(x).length : 0), 0) / 2; r.files = b.length / 2; }
    const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable"); await cdp.send("HeapProfiler.collectGarbage"); r.heap.push((await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "JSHeapUsedSize").value / 1e6);
    const { processInfo } = await (await browser.newBrowserCDPSession()).send("SystemInfo.getProcessInfo"); r.rss.push(Math.max(...processInfo.filter((p) => p.type === "renderer").map((p) => Number(execFileSync("ps", ["-o", "rss=", "-p", String(p.id)]).toString()) / 1024)));
  } catch (e) { failed++; console.log(`  round ${i}, ${name}: ${String(e).split("\n")[0]}`); }
  await browser.close();
}
console.log(`loads that failed: ${failed}`);
for (const n of names) { const r = all[n]; console.log(`${n}: first text ${Math.round(median(r.cold))} ms cold, ${Math.round(median(r.warm))} ms again; ${r.files} files, ${(r.raw / 1e6).toFixed(2)} MB, ${(r.gz / 1e6).toFixed(2)} MB gzipped; heap ${median(r.heap).toFixed(1)} MB; page process ${Math.round(median(r.rss))} MB\n    includes: ${pages[n][1]}`); }
console.log("Not in any figure: the language servers, which are the same for all, and Chrome's other processes. Workers run in the page's process, and are not in the heap.");
