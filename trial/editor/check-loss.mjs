// Tries to lose an edit in each way we know, on throwaway files in scratch/.  node check-loss.mjs [cm,monaco,third,parts,workbench,server,stress]
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os"; import { join } from "node:path";
const parts = (process.argv[2] ?? "server,stress,cm,monaco,third,parts,workbench").split(","), port = Number(process.env.PORT ?? 7410), base = `http://127.0.0.1:${port}`;
const dir = join(import.meta.dirname, "scratch"); mkdirSync(dir, { recursive: true });
const rel = (n) => `trial/editor/scratch/${n}`, url = (n) => `${base}/api/file?path=${encodeURIComponent(rel(n))}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (n) => readFileSync(join(dir, n), "utf8"), write = (n, s) => writeFileSync(join(dir, n), s);

if (parts.includes("server")) {
  write("slow.md", "first\n"); const { revision } = await (await fetch(url("slow.md"))).json();
  const body = JSON.stringify({ text: "mine\n", base: revision }), half = body.length >> 1;
  const status = await new Promise((ok) => { const r = request(url("slow.md"), { method: "PUT", headers: { origin: base, "content-length": body.length } }, (res) => { res.resume(); ok(res.statusCode); });
    r.write(body.slice(0, half)); setTimeout(() => { write("slow.md", "the agent's\n"); setTimeout(() => r.end(body.slice(half)), 100); }, 200); });
  console.log(`server: an agent writes while a save arrives: ${status}, disk holds ${JSON.stringify(read("slow.md"))} -> ${read("slow.md") === "mine\n" ? "AGENT'S TEXT LOST" : "kept"}`);
}
if (parts.includes("stress")) {
  // The agent writes in place, as fast as it can, and looks before each write whether its last text was seen by the save that replaced it.
  write("stress.txt", "agent 0\n");
  const agent = spawn(process.execPath, ["-e", `const fs=require("fs"),f=${JSON.stringify(join(dir, "stress.txt"))};let n=0,lost=0,seen=0;const end=Date.now()+15000;while(Date.now()<end){const t=fs.readFileSync(f,"utf8");const m=/^saved over (\\d+)/.exec(t);if(m){seen++;if(Number(m[1])<n)lost++;}n++;fs.writeFileSync(f,"agent "+n+"\\n");const w=Date.now()+Math.random()*4;while(Date.now()<w);}console.log(JSON.stringify({writes:n,saves:seen,lost}));`], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "", done = false, ok = 0, refused = 0; agent.stdout.on("data", (d) => (out += d)); agent.on("exit", () => (done = true));
  while (!done) { const f = await (await fetch(url("stress.txt"))).json(); const n = /(\d+)/.exec(f.text)?.[1]; if (!n) continue; const r = await fetch(url("stress.txt"), { method: "PUT", headers: { origin: base }, body: JSON.stringify({ text: `saved over ${n}\n`, base: f.revision }) }); r.status === 200 ? ok++ : refused++; await r.arrayBuffer(); }
  console.log(`stress, 15 s: saves taken ${ok}, refused ${refused}; as the agent saw it ${out.trim()}`);
}
const pages = parts.filter((p) => ["cm", "monaco", "third", "parts", "workbench"].includes(p));
if (pages.length) {
  const browser = await chromium.launch({ executablePath: join(homedir(), "Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing") });
  for (const which of pages) for (const [name, during] of [["typed while a save was under way", false], ["the same, and the agent wrote meanwhile", true]]) {
    const n = `${which}.md`; write(n, "one\ntwo\n"); await sleep(1200);
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    await page.route("**/api/file*", async (r) => { if (r.request().method() === "PUT") await sleep(1500); await r.continue(); });
    await page.goto(`${base}/${which}/?file=${rel(n)}`);
    const text = () => page.evaluate((p) => window.vscode && !window.trial ? window.vscode.workspace.textDocuments.find((d) => d.uri.path.endsWith(p))?.getText() : window.trial?.editor.text(p), rel(n));
    await page.waitForSelector(".cm-line, .view-line span span"); await sleep(1500);
    await page.locator(".cm-content, .view-lines").first().click(); await page.keyboard.press("Meta+ArrowDown"); await page.keyboard.type("BEFORE ");
    await page.keyboard.press("Meta+S"); await sleep(300); await page.keyboard.type("DURING");
    if (during) write(n, "one\nTWO\n"); // the same size, on purpose
    await sleep(2500);
    const saved = read(n); write(n, `agent\n${saved}`); await sleep(1800);
    const now = (await text()) ?? ""; const warned = await page.locator("button.warn, .notification-toast").count();
    console.log(`${which}: ${name}: DURING ${now.includes("DURING") ? "kept" : "LOST"}; person told of the agent's change: ${warned > 0}${during ? `; the agent's TWO ${saved.includes("TWO") ? "kept on disk" : "LOST"}` : ""}`);
    await page.close();
  }
  await browser.close();
}
rmSync(dir, { recursive: true, force: true });
