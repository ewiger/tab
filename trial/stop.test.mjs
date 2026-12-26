// Stopping, on stand-in agents with real programs. No real agent, no port.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { Session } from "./agents/session.mjs";
import { StandIn } from "./agents/standin.mjs";
import { table, under, end, same } from "./agents/procs.mjs";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(30)) if (await f()) return true; return false; };
const open = [];
const agent = async (how) => { const s = new Session({ x: StandIn }, { agent: "x", cwd: "/private/tmp" }, () => {}); open.push(s); if (how !== "later") await s.start(); return s; };
const running = async (s) => (await s.programs()).map((p) => p.command);
let decoys;
before(async () => { decoys = [["/bin/sleep", ["71"]], ["/bin/sleep", ["72"]], ["/bin/sh", ["-c", "trap '' TERM; while :; do sleep 0.75; done"]]].map(([c, a]) => spawn(c, a, { stdio: "ignore", detached: true })); await pause(100); decoys = decoys.map((d) => ({ d, pid: d.pid })); const all = await table(); for (const d of decoys) d.start = all.get(d.pid).start; });
afterEach(async () => { const all = await table(); for (const d of decoys) assert(same(all, d), "a program outside the agent was ended"); for (const s of open.splice(0)) await s.end(); });
after(async () => { for (const d of decoys) d.d.kill("SIGKILL"); });

test("a shell with a child", async () => {
  const s = await agent(); s.say("child");
  assert(await until(async () => (await running(s)).length >= 3));
  const r = await s.stop();
  assert.equal(r.how, "interrupted"); assert.equal((await running(s)).length, 0); assert.equal(s.state, "idle");
  console.log("  child:", r.ms, "ms");
});
test("an agent that ignores the request, and SIGTERM", async () => {
  const s = await agent(); s.say("ignore; child");
  assert(await until(async () => (await running(s)).length >= 3));
  const r = await s.stop();
  assert.equal(r.how, "ended"); assert(r.ms >= 5000 && r.ms < 7500); assert.equal(s.state, "ended"); assert.equal((await running(s)).length, 0);
  console.log("  ignores:", r.ms, "ms");
});
test("programs that detach fully, one with an empty environment", async () => {
  const s = await agent(); s.say("escape; bare");
  assert(await until(async () => (await running(s)).length === 2));
  const all = await table();
  for (const p of await s.programs()) assert.equal(p.ppid, 1);
  const r = await s.stop();
  assert.equal(r.programs.length, 2); assert.equal((await running(s)).length, 0);
  console.log("  detached:", r.ms, "ms");
});
test("programs that ignore SIGTERM, or start another when asked to end", async () => {
  const s = await agent(); s.say("stubborn; respawn");
  assert(await until(async () => (await running(s)).length >= 4));
  const r = await s.stop();
  assert.deepEqual(r.left, []); assert.equal((await running(s)).length, 0);
  await pause(500); assert.equal((await running(s)).length, 0);
  console.log("  stubborn:", r.ms, "ms,", r.programs.length, "ended");
});
test("a background program: stopped through the agent, it wakes nobody", async () => {
  const s = await agent(); s.say("background");
  assert(await until(async () => s.tasks.size && s.state === "idle"));
  const r = await s.stop(); await pause(800);
  assert.equal((await running(s)).length, 0); assert.equal(s.state, "idle");
  assert(!s.since().some((e) => e.type === "notice"));
});
test("a background program ended from outside after the stop: the turn it causes is stopped", async () => {
  const s = await agent(); s.say("child"); await until(async () => (await running(s)).length >= 3); await s.stop();
  s.driver.send("wake 100"); await until(() => s.since().some((e) => /by itself/.test(e.text ?? "")));
  assert(await until(async () => s.state === "idle" && !(await running(s)).length));
});
test("an agent that goes on by itself later than ten seconds, and again and again", async () => {
  const s = await agent(); s.say("wake 11000; wake 12500; wake 14000"); await until(() => s.state === "idle"); await s.stop();
  await pause(11800); assert(s.since().some((e) => /by itself/.test(e.text ?? ""))); assert.equal(s.state, "idle");
  assert(await until(() => s.state === "ended", 5000), "the third time ends its process");
});
test("queued messages stay, also those typed during the stop and those of others after it", async () => {
  const s = await agent(); s.say("child"); s.say("echo queued"); await until(async () => (await running(s)).length >= 3);
  const stop = s.stop(); s.say("echo typed during"); await stop; s.say("echo from a worker", { from: "Alice" });
  await pause(500); assert.equal(s.state, "idle"); assert.equal(s.queue.length, 3); assert(s.queue.every((q) => q.held));
  s.say("echo new words"); await until(() => s.lastText() === "new words");
  assert.equal(s.queue.length, 3, "the held ones wait on"); s.release(); assert(await until(() => !s.queue.length));
});
test("a message typed during a stop with an empty queue", async () => {
  const s = await agent(); s.say("child"); await until(async () => (await running(s)).length >= 3);
  const stop = s.stop(); s.say("echo late"); await stop; await pause(500);
  assert.equal(s.queue.length, 1); assert(!/late/.test(s.lastText()));
});
test("a stop while a request waits, and an answer that comes too late", async () => {
  const s = await agent(); s.say("ask rm -rf x"); await until(() => s.state === "waiting");
  const id = s.since().find((e) => e.type === "ask").id, stop = s.stop();
  assert.equal(s.answer(id, { option: "allow" }), false); await stop;
  assert.equal(s.answer(id, { option: "allow" }), false); assert(!/ALLOWED/.test(s.lastText()));
});
test("the list of programs cannot be read: the agent is interrupted all the same", async () => {
  const s = await agent(); s.say("wait 60000"); await until(() => s.state === "working");
  const { chmodSync } = await import("node:fs"), tool = new URL("./native/tabproc", import.meta.url);
  chmodSync(tool, 0o600); let r; try { r = await s.stop(); } finally { chmodSync(tool, 0o755); }
  assert.equal(s.state, "idle"); assert.match(r.troubles[0], /could not be listed/);
});
test("a stop while the agent starts", async () => {
  const s = await agent("later"); s.queue.push({ id: "q", text: "echo no", from: "person" }); const go = s.start(); const r = await s.stop(); await go;
  assert.equal(s.state, "ended"); assert.equal(r.how, "ended"); assert(!s.lastText());
});
test("two stops at once, one frozen agent, and all at once", async () => {
  const a = await agent(), b = await agent(), c = await agent();
  for (const s of [a, b, c]) s.say("child; escape"); await until(async () => (await Promise.all([a, b, c].map(running))).every((l) => l.length >= 3));
  process.kill(b.driver.pid, "SIGSTOP");
  const from = Date.now(), quick = [];
  const all = [a, b, c].map((s) => s.stop().then((r) => (quick.push([r.how, Date.now() - from]), r))); assert.equal(a.stop(), a.stop());
  await Promise.all(all); console.log("  all:", JSON.stringify(quick));
  assert.equal(b.state, "ended"); assert.equal(a.state, "idle"); for (const s of [a, b, c]) assert.equal((await running(s)).length, 0);
});
test("stopping one leaves another's programs alone", async () => {
  const a = await agent(), b = await agent(); for (const s of [a, b]) s.say("escape; child"); await until(async () => (await running(a)).length >= 4 && (await running(b)).length >= 4);
  const before = (await running(b)).length; await a.stop(); assert.equal((await running(b)).length, before); assert.equal(b.state, "working");
});
test("a reused process id is not hit", async () => {
  const d = decoys[0], r = await end((all) => [{ ...all.get(d.pid), start: "1" }].filter(() => !end.done && (end.done = true)));
  assert(same(await table(), d));
});
test("NOT solved: a program handed to launchd", { skip: process.platform !== "darwin" }, async () => {
  const s = await agent(); s.say("outside"); const at = async () => [...(await table()).values()].filter((p) => p.command === "/bin/sleep 77");
  await until(async () => (await at()).length); await s.stop(); const l = await at();
  execFileSync("/bin/launchctl", ["remove", "local.tab-trial.outside"]);
  assert.equal(l.length, 1, "it goes on, and Tab cannot tell whose it is");
});
