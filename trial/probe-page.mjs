// The page itself, in a browser of its own: a changed edit, a reason, and a click
// racing a hook that is not Tab's. Start the server with PORT=7420 TRIAL_RIVAL=1.
import { spawn } from "node:child_process"; import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import WebSocket from "ws";
const here = (f) => new URL(f, import.meta.url), url = readFileSync(here("./.run/url-7420"), "utf8").trim(), work = here("./.run/playground/").pathname, dir = mkdtempSync(tmpdir() + "/tab-chrome-"), agent = process.argv[2] ?? "claude-acp";
writeFileSync(work + "probe.txt", "one\ntwo\nthree\n");
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=7421", "--remote-debugging-address=127.0.0.1", `--user-data-dir=${dir}`, "--no-first-run", "--window-size=1200,860", url], { stdio: "ignore" });
let page; for (let i = 0; i < 50 && !page; i++) { await new Promise((r) => setTimeout(r, 200)); try { page = (await (await fetch("http://127.0.0.1:7421/json")).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r)); let n = 0; const waiting = new Map(), errors = [];
ws.on("message", (d) => { const m = JSON.parse(d); if (m.id) waiting.get(m.id)(m.result); if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description); });
const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); }), js = async (e) => (await cdp("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true })).result?.value, wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (e) => { for (let i = 0; i < 300; i++) { if (await js(e)) return; await wait(100); } throw new Error("never: " + e); };
const live = `[...document.querySelectorAll(".ask")].filter((a) => a.querySelector("button:not(:disabled)")).at(-1)`, ready = `document.getElementById("what").textContent.includes("ready")`;
const say = (t) => js(`document.getElementById("text").value=${JSON.stringify(t)}; document.getElementById("say").requestSubmit()`), press = (label) => js(`[...${live}.querySelectorAll("button")].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`), last = () => js(`[...document.querySelectorAll(".text.agent")].at(-1)?.textContent`), answers = () => js(`[...document.querySelectorAll(".ask")].map((a) => a.lastChild.textContent).join(" | ")`);
try {
  await cdp("Runtime.enable"); await wait(1500); await js(`document.getElementById("kind").value=${JSON.stringify(agent)}; document.getElementById("new").requestSubmit()`); await until(ready); console.log("session:", await js(`document.getElementById("what").textContent`));
  await say("Read probe.txt, then with the Edit tool replace the line two with TWO. Then say in one line what that line says now."); await until(live);
  await js(`(() => { const a = ${live}; a.querySelector("details").open = true; a.querySelector("textarea").value = a.querySelector("textarea").value.replace("TWO", "ZWEI"); })()`); writeFileSync(here("./.run/shot-change.png"), Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); await press("Allow as changed"); await until(ready); console.log("changed edit. file:", JSON.stringify(readFileSync(work + "probe.txt", "utf8")), "\n  agent:", await last());
  await say("With the Edit tool replace the line three in probe.txt with THREE. If refused, do not try again: quote exactly what you were told."); await until(live);
  await js(`(() => { const a = ${live}; a.querySelector(".why").value = "Write papaya instead, but not now."; })()`); await press("Refuse with this reason"); await until(ready); console.log("refused with a reason. file:", JSON.stringify(readFileSync(work + "probe.txt", "utf8")), "\n  agent:", await last());
  if (process.env.RACE !== "none") for (const [i, ms] of (process.env.RACE ?? "300,900,1000,1050,1100,1500").split(",").entries()) {
    const f = "rival" + i; await say(`Run with the Bash tool: touch ${f} . If refused, do not try again. Then say only: ok.`); await until(live); const t = Date.now(); await wait(+ms);
    const there = await js(`!!${live}`); let clicked = "too late, the request was gone"; if (there) { clicked = `clicked at ${Date.now() - t} ms`; await press("Yes").catch(() => {}); } await until(ready); console.log(`race, the other hook refuses after 1 s: ${clicked}; the command ran: ${existsSync(work + f)}; the page says: ${(await answers()).split(" | ").at(-1)}`); rmSync(work + f, { force: true });
  }
} catch (e) { console.log("ERROR", e.message); }
console.log("page errors:", JSON.stringify(errors)); await js(`document.getElementById("end").click()`); await wait(1500); chrome.kill(); process.exit(0);
