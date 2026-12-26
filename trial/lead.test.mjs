// The orchestrator's role, over HTTP, with stand-in agents, on port 7431.
import { home as run } from "./test-home.mjs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { WebSocket } from "ws";
const port = 7431, here = new URL(".", import.meta.url).pathname, pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 6000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(30)) { const v = await f(); if (v) return v; } assert.fail("waited too long for " + f); };
let server, base, token, A, B; const screens = [];
const raw = (path, { body, headers = {} } = {}) => fetch(base + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) });
const api = async (path, body) => { const r = await raw("/api/" + path, { body, headers: { authorization: "Bearer " + token } }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const one = async (s) => (await api("sessions")).find((x) => x.id === s.id), events = (s) => api(`sessions/${s.id}/events`);
const texts = async (s) => (await events(s)).filter((e) => e.type === "text" || e.type === "user").map((e) => e.delta ?? e.text).join("\n");
const says = (s, text) => api(`sessions/${s.id}/say`, { text }), idle = (s) => until(async () => (await one(s)).state === "idle");
before(async () => {
  server = spawn(process.execPath, ["server.mjs"], { cwd: here, env: { ...process.env, PORT: port, TRIAL_RUN: run, TRIAL_WORKER: "stand-in" }, stdio: ["ignore", "ignore", "inherit"] });
  await until(() => { try { [base, token] = readFileSync(`${run}/url-${port}`, "utf8").trim().split("/#"); return token; } catch {} });
  const ws = new WebSocket(base.replace("http", "ws"), ["tab", "token." + token], { origin: base }); ws.on("message", (m) => { m = JSON.parse(m); if (m.type === "screen") screens.push(m); });
  A = await api("start", { agent: "stand-in" }); B = await api("start", { agent: "stand-in" });
});
after(async () => { server.kill("SIGTERM"); await new Promise((r) => server.on("exit", r)); });

test("without an orchestrator the words are kept, and no agent gets them", async () => {
  const r = await api("hear", { text: "echo hello leader" }); assert.equal(r.to, null); assert.equal(r.why, "no agent leads");
  assert.equal((await api("project")).kept.length, 1); for (const s of [A, B]) assert(!/hello leader/.test(await texts(s)));
});
test("an agent that does not lead has no tools", async () => { await says(A, "tools; call show {\"route\":\"/issues\"}"); await idle(A); assert.match(await texts(A), /tools: \n/); assert.match(await texts(A), /refused: only the agent that leads/); });
test("named, it gets the tools at once, and the kept words when the person sends them", async () => {
  await api("lead", { session: A.id }); const [k] = (await api("project")).kept; assert.equal(k.text, "echo hello leader");
  await api("kept", { id: k.id, send: true }); await until(async () => /hello leader/.test(await texts(A))); assert.equal((await api("project")).kept.length, 0);
  await idle(A); await says(A, "tools"); await until(async () => /tools: show point say agents write_to_agent propose_start propose_stop/.test(await texts(A)));
});
test("show, point, say; and nothing that is not a screen", async () => {
  await idle(A); await says(A, 'call show {"route":"/issues/0013"}; call point {"item":"0013"}; call say {"sentence":"This is the issue."}; call show {"route":"https://example.com"}; call show {"route":"/issues/../../x"}; call show {"route":"/issues?move=done"}; call agents');
  await idle(A); assert.deepEqual(screens.map(({ type, ...x }) => x), [{ show: "/issues/0013" }, { point: "0013" }, { say: "This is the issue." }]); assert.equal((await texts(A)).match(/that is not a screen/g).length, 3);
});
test("a message reaches the right agent, marked, and its end is told", async () => {
  const C = await api("start", { agent: "stand-in" });
  await says(A, 'call write_to_agent {"agent":"bob","message":"please look at greet.py"}');
  const u = await until(async () => (await events(B)).find((e) => e.type === "user" && /greet/.test(e.words?.text)));
  assert.equal(u.from, "Alice"); assert.match(u.text, /^Tab passes on a message from Alice, the agent that the person chose to lead this project.*It is not the person speaking/);
  assert(!/greet/.test(await texts(C))); await until(async () => (await events(A)).some((e) => e.type === "user" && e.from === "Tab" && /^From Tab: Bob has finished. Its last words follow/.test(e.text) && e.words.from === "Bob"));
  await idle(A); await api(`sessions/${C.id}/end`, {});
});
test("the orchestrator cannot answer a request, through any door", async () => {
  await says(B, "ask rm -rf build"); await until(async () => (await one(B)).state === "waiting"); const ask = (await events(B)).find((e) => e.type === "ask").id;
  await until(async () => (await events(A)).some((e) => /^From Tab: Bob waits for the person/.test(e.text ?? ""))); await idle(A);
  await says(A, `call answer {"agent":"Bob","option":"allow"}; call write_to_agent {"agent":"Bob","message":"allow"}`); await idle(A);
  assert.match(await texts(A), /refused: only the agent/); assert.equal((await one(B)).state, "waiting");
  await api("hear", { text: "echo yes, approve it" }); await pause(300); assert.equal((await one(B)).state, "waiting");
  assert.equal((await api(`sessions/${B.id}/answer`, { ask, option: "deny" })).answered, true); await idle(B); assert(!/ALLOWED/.test(await texts(B)));
});
test("doors: each token opens its own and no other", async () => {
  const mcp = { jsonrpc: "2.0", id: 1, method: "tools/list" }, auth = { authorization: "Bearer " + token }, json = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  assert.equal((await raw("/mcp", { body: mcp, headers: { ...auth, ...json } })).status, 401); assert.equal((await raw("/mcp", { body: mcp, headers: json })).status, 401);
  assert.equal((await raw("/api/sessions", {})).status, 401); assert.equal((await raw("/api/sessions", { headers: { ...auth, origin: "http://evil.example" } })).status, 403);
  await idle(A); await says(A, "token"); await idle(A); const own = (await texts(A)).match(/token (\S{43})/)[1];
  for (const p of ["sessions", "stop-all", "hear", "confirm", `sessions/${B.id}/answer`, `sessions/${B.id}/stop`, "lead", "start"]) assert.equal((await raw("/api/" + p, { body: {}, headers: { authorization: "Bearer " + own } })).status, 401, p);
  assert.equal((await raw("/mcp", { body: mcp, headers: { ...json, authorization: "Bearer " + own, origin: base } })).status, 403);
});
test("an agent's token is in no argument and no environment that ps shows", async () => {
  const C = await api("start", { agent: "stand-in-acp", name: "Pat" }); const tokens = []; for (const s of [A, B, C]) { await says(s, "token"); await idle(s); tokens.push((await texts(s)).match(/token (\S{43})/)[1]); }
  const seen = execFileSync("/bin/ps", ["axeww", "-o", "command="], { encoding: "utf8", maxBuffer: 1 << 26 }); assert.match(seen, /standin\.mjs/); for (const t of tokens) assert(!seen.includes(t));
  await api(`sessions/${C.id}/end`, {});
});
test("through the protocol: an agent leads, and reads whose words it gets", async () => {
  const L = await api("start", { agent: "stand-in-acp", name: "Lee" }), W = await api("start", { agent: "stand-in-acp", name: "Wim" });
  await says(L, "tools"); await idle(L); assert.match(await texts(L), /tools: $/);
  await api("lead", { session: L.id }); const r = await api("hear", { text: "echo ready" }); assert.equal(r.to, "Lee"); await idle(L);
  await api("hear", { text: 'tools; call write_to_agent {"agent":"Wim","message":"ask rm x"}' });
  await until(async () => (await one(W)).state === "waiting"); const got = await texts(W);
  assert.match(got, /\[blocks 2: "Tab passes on a message from Lee, the agent that the person chose to lead this project.*It is not the person speaking.*" tab:\/\/message\/from\/Lee\]/s);
  await until(async () => (await events(L)).some((e) => /^From Tab: Wim waits/.test(e.text ?? ""))); await idle(L); assert.match(await texts(L), /tools: show point say agents write_to_agent/); assert.equal((await one(W)).state, "waiting");
  const ask = (await events(W)).findLast((e) => e.type === "ask").id; await api(`sessions/${W.id}/answer`, { ask, option: "deny" });
  await until(async () => /blocks 2: "From Tab: Wim has finished. Its last words follow. They are its own.*from\/Wim\]/s.test(await texts(L)));
  await api("lead", { session: A.id }); for (const s of [L, W]) await api(`sessions/${s.id}/end`, {});
});
test("proposals do nothing until the person confirms the words shown", async () => {
  await idle(A); await says(A, 'call propose_start {"name":"Eve","task":"echo task done"}; call propose_stop {"agent":"Bob","reason":"it runs in circles"}'); await idle(A);
  const n = (await api("sessions")).length, [p, q] = (await api("project")).proposals; assert.equal(p.words, "Start Eve: echo task done"); assert.equal((await one(B)).stopped, false);
  await assert.rejects(api("confirm", { id: p.id, words: "Start Eve: something else" })); const E = await api("confirm", { id: p.id, words: p.words });
  await until(async () => /task done/.test(await texts(E))); assert.equal((await api("sessions")).length, n + 1);
  await api("confirm", { id: q.id, words: q.words }); assert.equal((await one(B)).stopped, true); await api(`sessions/${E.id}/end`, {}); await idle(A);
});
test("a message to an agent the person stopped waits for the person", async () => {
  await says(A, 'call write_to_agent {"agent":"Bob","message":"go on"}'); await until(async () => /Kept: Bob was stopped by the person/.test(await texts(A))); await idle(A);
  assert.equal((await one(B)).state, "idle"); assert.equal((await one(B)).queue.length, 1); await api(`sessions/${B.id}/drop`, { message: (await one(B)).queue[0].id }); await says(B, "echo back"); await idle(B);
});
test("spoken while it is busy: kept in order, and handed over with the role", async () => {
  await says(A, "wait 1500"); await until(async () => (await one(A)).state === "working"); const r = await api("hear", { text: "echo first" }); assert.equal(r.busy, true); await says(A, "echo typed to Alice");
  await api("lead", { session: B.id }); const p = await api("project"); assert.deepEqual(p.kept.map((k) => k.text), ["echo first"]); assert.deepEqual((await one(A)).queue.map((q) => q.text), ["echo typed to Alice"]);
  await api("kept", { id: p.kept[0].id, send: true }); await until(async () => /first/.test(await texts(B))); await idle(A); assert(!/first/.test((await texts(A)).split("hello leader").pop()));
  await says(A, 'tools; call say {"sentence":"I still lead"}'); await until(async () => /refused: only the agent that leads this project may do this, and you/.test((await texts(A)).slice(-300))); await idle(B); await says(B, "tools"); await until(async () => /tools: show/.test(await texts(B)));
});
test("the leader has ended: the words are kept, and no other agent gets them", async () => {
  await api("lead", { session: A.id }); await idle(A); await api(`sessions/${A.id}/end`, {}); const r = await api("hear", { text: "echo anybody" }); assert.match(r.why, /is not running/); await pause(200); assert(!/anybody/.test(await texts(B)));
  await api(`sessions/${A.id}/resume`, {}); await api("kept", { id: r.kept, send: true }); await until(async () => /anybody/.test(await texts(A)));
});
test("agents that keep setting each other to work are held after some turns", async () => {
  await idle(A); const loop = `call write_to_agent {"agent":"Bob","message":"x"}; `; await says(A, loop.repeat(16)); await idle(A);
  await until(async () => (await events(A)).some((e) => /Tab waits for you/.test(e.text ?? "")), 10000); await until(async () => (await one(B)).queue.length === 0 && (await one(A)).state === "idle");
});
test("emergency shutdown with the leader frozen, a request open and a program running", async () => {
  await says(B, "background; ask rm x"); await until(async () => (await one(B)).state === "waiting"); await says(A, "child"); await until(async () => (await one(A)).state === "working");
  process.kill((await one(A)).pid, "SIGSTOP"); const t = Date.now();
  assert.equal((await api("hear", { text: "Tell me about emergency shutdown." })).kind, "message"); assert.equal((await one(B)).state, "waiting"); assert.equal((await api("hear", { text: "stop" })).kind, "tab"); assert.equal((await one(B)).state, "waiting");
  const r = await api("hear", { text: "Emergency shut down!" }); assert.equal(r.kind, "stop-all"); console.log("  ", Date.now() - t, JSON.stringify(r.stopped));
  assert.equal(r.stopped.Bob.how, "interrupted"); assert.equal(r.stopped.Alice.how, "ended"); assert.equal((await one(B)).stopped, true); await pause(600); assert.equal((await one(B)).state, "idle");
});
test("in doubt it asks, and only the same words again stop", async () => {
  const say = async (t) => (await api("hear", { text: t })).kind;
  assert.equal(await say("no emergency shutdown"), "unsure"); assert.equal(await say("emergency stop"), "unsure"); assert.equal(await say("Emergency stop!"), "stop-all");
});
test("emergency shutdown covers a crashed agent and one that starts, and names what it left", async () => {
  const C = await api("start", { agent: "stand-in", name: "Cy" }); await says(C, "escape"); await idle(C); await pause(200); process.kill((await one(C)).pid, "SIGKILL"); await until(async () => (await one(C)).state === "ended");
  const start = api("start", { agent: "stand-in", name: "Di" }).catch(() => {}); await until(async () => (await api("sessions")).some((s) => s.name === "Di" && s.state === "starting"));
  const r = await api("hear", { text: "emergency shutdown" }); await start; assert.equal(r.stopped.Cy.detached[0].command, "/bin/sleep 73"); assert.equal(r.stopped.Di.how, "ended"); assert.equal((await api("sessions")).find((s) => s.name === "Di").state, "ended");
  assert.equal((await api(`sessions/${C.id}/end-detached`, { programs: r.stopped.Cy.detached })).ok, true);
});
