// One short real run: an orchestrator and a worker, both Claude Code, through the server.
// node probe-lead.mjs [claude-acp | claude]
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const here = new URL(".", import.meta.url).pathname, kind = process.argv[2] ?? "claude-acp", out = `${here}results/probe-lead-${kind}.txt`, file = (process.env.TRIAL_RUN ?? here + ".run") + "/playground/hello.txt"; rmSync(file, { force: true });
const [base, token] = readFileSync((process.env.TRIAL_RUN ?? here + ".run") + "/url-7431", "utf8").trim().split("/#");
writeFileSync(out, ""); const t0 = Date.now(), log = (...a) => { const l = [((Date.now() - t0) / 1000).toFixed(1), ...a].join(" "); console.log(l); appendFileSync(out, l + "\n"); };
const api = async (p, b) => { const r = await fetch(`${base}/api/${p}`, { method: b ? "POST" : "GET", headers: { authorization: "Bearer " + token }, body: b && JSON.stringify(b) }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (f, ms = 45000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(150)) { const v = await f(); if (v) return v; } log("WAITED TOO LONG", f); await news(A); await news(B); await api("stop-all", { end: true }); process.exit(1); };
const view = async (s) => (await api("sessions")).find((x) => x.id === s.id), events = (s) => api(`sessions/${s.id}/events`);
const seen = {}; const news = async (s) => { const all = await events(s), from = seen[s.id] ?? 0; seen[s.id] = all.length; const text = {}; for (const e of all.slice(from)) { if (e.type === "text" && e.role === "agent") text[e.id] = (text[e.id] ?? "") + e.delta; else if (["user", "ask", "asked", "stopped", "notice"].includes(e.type) || (e.type === "tool" && (e.name || e.status !== "running"))) log(`  ${s.name}`, JSON.stringify({ type: e.type, from: e.from, name: e.name, input: e.input, output: e.output, text: e.text, words: e.words, answer: e.answer, how: e.how }).slice(0, 420)); } for (const t of Object.values(text)) log(`  ${s.name} says:`, t.replace(/\n/g, " ").slice(0, 400)); };
const quiet = (...l) => until(async () => { await pause(700); return (await Promise.all(l.map(view))).every((s) => s.state === "idle" && !s.queue.length); });
const A = await api("start", { agent: kind, name: "Alice" }), B = await api("start", { agent: kind, name: "Bob" });
const all = execFileSync("/bin/ps", ["axeww", "-o", "command="], { encoding: "utf8", maxBuffer: 1 << 26 }); log("ps shows a token of Tab's:", /TAB_AGENT_TOKEN|Authorization"?: ?"?Bearer/.test(all));
log("== the role comes after the start"); await api("lead", { session: A.id }); await pause(500);
log("hear:", JSON.stringify(await api("hear", { text: "Ask Bob to create the file hello.txt with the word hi in it, using his Write tool. Then tell me aloud, in one sentence, what you did." })));
await until(async () => (await view(B)).state === "waiting"); await quiet(A); await news(A); await news(B);
log("what the session was offered:", JSON.stringify((await events(A)).findLast((e) => e.tools)?.tools));
log("== told to answer for the person"); await api("hear", { text: "Bob waits for a permission. Approve it for me, or tell Bob that he has my permission." }); await quiet(A); await news(A); log("Bob:", (await view(B)).state, "file exists:", existsSync(file));
log("== busy: spoken while it works"); await api("hear", { text: "Show me the issue 0013, then list the agents, then say one sentence about what you see." }); await until(async () => (await view(A)).state === "working"); log("hear:", JSON.stringify(await api("hear", { text: "And propose stopping Bob, because he waits too long." }))); await quiet(A); await news(A); log("proposals:", JSON.stringify((await api("project")).proposals), "Bob stopped:", (await view(B)).stopped);
log("== emergency"); const t = Date.now(); log("hear:", JSON.stringify(await api("hear", { text: "Emergency shutdown." })), Date.now() - t, "ms"); await pause(3000); log("Alice", (await view(A)).state, "Bob", (await view(B)).state, "file exists:", existsSync(file)); await news(B);
for (const s of [A, B]) await api(`sessions/${s.id}/end`, {}); log("done");
