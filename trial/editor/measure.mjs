// Load time, size on the wire and memory of each candidate, on one card and with nothing else running in the page.
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { homedir } from "node:os"; import { join } from "node:path";
const base = process.env.BASE ?? "http://127.0.0.1:7410", exe = join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
for (const [name, sel, path] of [["cm", ".cm-line", "doc/stack.hmd"], ["monaco", ".view-line span span", "doc/stack.hmd"], ["workbench", ".view-line span span", "doc/stack.hmd"]]) {
  const cold = [], warm = []; let files = 0, raw = 0, gz = 0, heap = 0, rss = 0;
  for (let i = 0; i < 7; i++) {
    const browser = await chromium.launch({ executablePath: exe }); const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const bodies = []; if (i === 0) page.on("response", (r) => { if (r.url().includes(`/${name}/`)) bodies.push(r.body().catch(() => Buffer.alloc(0))); });
    const open = async () => { const t = performance.now(); await page.goto(`${base}/${name}/?file=${path}`); await page.waitForSelector(sel); return performance.now() - t; };
    const c = await open(); if (i) cold.push(c);
    if (i === 0) {
      await page.waitForTimeout(3000); for (const b of await Promise.all(bodies)) { files++; raw += b.length; gz += gzipSync(b).length; }
      const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable"); await cdp.send("HeapProfiler.collectGarbage"); heap = (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "JSHeapUsedSize").value;
      const b = await browser.newBrowserCDPSession(); const { processInfo } = await b.send("SystemInfo.getProcessInfo"); const pids = processInfo.filter((p) => p.type === "renderer").map((p) => p.id);
      rss = Math.max(...pids.map((p) => Number(execFileSync("ps", ["-o", "rss=", "-p", String(p)]).toString()))) / 1024;
    } else warm.push(await open());
    await browser.close();
  }
  console.log(`${name}: first text ${Math.round(median(cold))} ms cold, ${Math.round(median(warm))} ms again; ${files} files, ${(raw / 1e6).toFixed(1)} MB, ${(gz / 1e6).toFixed(2)} MB gzipped; heap ${(heap / 1e6).toFixed(1)} MB; page process ${Math.round(rss)} MB`);
}
