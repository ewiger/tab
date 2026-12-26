// The server with a stand-in agent: who may call it, one session at a time,
// and a stop that ends real programs. No real agent, and nobody's allowance.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(40)) { const v = await f(); if (v) return v; } throw new Error("it did not come"); };
const page = "http://127.0.0.1:1", run = mkdtempSync(join(tmpdir(), "tab-session-"));
let at, token, server, id;
const get = (path, headers) => fetch(at + path, { headers });
const post = async (path, body = {}) => { const r = await fetch(`${at}/api/${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, origin: page }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const state = async () => (await (await get("/api/sessions", { authorization: `Bearer ${token}` })).json())[0];
const events = async () => (await get(`/api/sessions/${id}/events`, { authorization: `Bearer ${token}` })).json();
const programs = async () => { const r = await fetch(`${at}/api/sessions/${id}/programs`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }); return r.json(); };

before(async () => {
  const port = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
  at = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [fileURLToPath(new URL("server.mjs", import.meta.url))], { env: { ...process.env, PORT: port, TRIAL_RUN: run, TAB_PAGE: page, TAB_AGENT_KIND: "stand-in-acp" }, stdio: "inherit" });
  await until(() => get("/token").then(() => true, () => false));
});
after(async () => { server.kill(); await new Promise((r) => server.on("exit", r)); rmSync(run, { recursive: true }); });

test("gives its token to its own page only", async () => {
  assert.equal((await get("/token")).status, 403);
  for (const site of ["cross-site", "same-site", "none"]) assert.equal((await get("/token", { "sec-fetch-site": site })).status, 403, site);
  assert.equal((await get("/token", { "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:5173" })).status, 403);
  const r = await get("/token", { "sec-fetch-site": "same-origin" });
  token = (await r.json()).token;
  assert.equal(r.status, 200); assert.equal((await get("/api/sessions")).status, 401);
});
test("runs one at a time, and passes on what was said", async () => {
  assert.equal((await post("hear", { text: "hello" })).to, null);
  id = (await post("start")).id;
  assert.match((await post("start")).error, /already runs/);
  assert.equal((await post("hear", { text: "echo Good day." })).to, "Orchestrator");
  await until(async () => (await events()).some((e) => e.type === "text" && e.delta === "Good day."));
});
test("the tools it gets are the two that change nothing", async () => {
  await post("hear", { text: 'tools; call show {"route":"/boards"}; call show {"route":"/../etc"}' });
  const said = await until(async () => { const t = (await events()).filter((e) => e.type === "text").map((e) => e.delta).join("\n"); return t.includes("refused") && t; });
  assert.match(said, /tools: show say\n/); assert.match(said, /Sent to the screen: \/boards/); assert.match(said, /not a screen/);
});
test("a request waits for its answer, and words are not one", async () => {
  await post("hear", { text: "ask rm x" });
  const ask = await until(async () => (await events()).find((e) => e.type === "ask"));
  assert.deepEqual(ask.options.map((o) => o.label), ["Allow once", "Refuse"]);
  assert.equal((await post("hear", { text: "yes" })).waits, true);
  assert.equal((await state()).asks, 1);
  await post(`sessions/${id}/answer`, { ask: ask.id, option: ask.options[1].id });
  await until(async () => (await state()).state === "idle");
  assert(!(await events()).some((e) => String(e.delta).includes("ALLOWED")));
});
test("the person's page switches what it may do unasked, and nothing allows everything", async () => {
  assert.equal((await state()).mode, "default");
  assert.deepEqual((await state()).modes, ["default", "acceptEdits", "auto"]);
  assert.equal((await post(`sessions/${id}/mode`, { mode: "auto" })).mode, "auto");
  assert.equal((await state()).mode, "auto");
  for (const mode of ["bypassPermissions", "plan"]) assert.match((await post(`sessions/${id}/mode`, { mode })).error, /no such permission mode/);
  assert.equal((await post(`sessions/${id}/mode`, { mode: "default" })).mode, "default");
});
test("words close to the phrase ask; the phrase ends the programs, and a new message starts it again", async () => {
  await post("hear", { text: "child" });
  await until(async () => (await programs()).length >= 3);
  assert.equal((await post("hear", { text: "emergency stop" })).kind, "unsure");
  assert.equal((await state()).state, "working");
  const r = await post("hear", { text: "Emergency shut down!" });
  assert.equal(r.kind, "stop-all"); assert.deepEqual(r.stopped.Orchestrator.left, []);
  assert.equal((await programs()).length, 0); assert.equal((await state()).stopped, true);
  await post("hear", { text: "echo Back." });
  await until(async () => (await events()).some((e) => e.delta === "Back."));
});
test("the button does the same, and says when nothing runs", async () => {
  await post("hear", { text: "child" });
  await until(async () => (await programs()).length >= 3);
  assert.equal((await post("stop-all")).Orchestrator.how, "interrupted");
  await post(`sessions/${id}/end`);
  await until(async () => (await state()).state === "ended");
  const { status, ...none } = await post("stop-all");
  assert.deepEqual([status, none], [200, {}]);
});
test("a program that detached is named and left, and ends when that is confirmed", async () => {
  id = (await post("start")).id;
  await post("hear", { text: "escape" });
  await until(async () => (await state()).state === "idle");
  await pause(300);
  const { detached, ok } = (await post("stop-all")).Orchestrator;
  assert.equal(ok, true); assert.equal(detached.length, 1);
  assert.match((await post(`sessions/${id}/end-detached`, { programs: [{ ...detached[0], pid: 1 }] })).error, /not the programs/);
  assert.equal((await post(`sessions/${id}/end-detached`, { programs: detached })).ok, true);
});
