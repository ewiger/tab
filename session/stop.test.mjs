// Stopping, on stand-in agents with real programs. No real agent, no port.
import "./test-home.mjs";
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { Session } from "./agents/session.mjs";
import { StandIn } from "./agents/standin.mjs";
import { table, end, same, using } from "./agents/procs.mjs";

let tmux; try { tmux = execFileSync("/bin/sh", ["-c", "command -v tmux"], { encoding: "utf8" }).trim(); } catch {}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(30)) if (await f()) return true; return false; };
const open = [], helper = using.helper;
const agent = async (how, Kind = StandIn) => { const s = new Session({ x: Kind }, { agent: "x", cwd: "/private/tmp" }, () => {}); open.push(s); if (how !== "later") await s.start(); return s; };
const running = async (s) => (await s.programs()).map((p) => p.command);
let decoys;
before(async () => { decoys = [["/bin/sleep", ["71000"]], ["/bin/sleep", ["72000"]], ["/bin/sh", ["-c", "trap '' TERM; while :; do sleep 0.75; done"]]].map(([c, a]) => spawn(c, a, { stdio: "ignore", detached: true })); await pause(100); decoys = decoys.map((d) => ({ d, pid: d.pid })); const all = await table(); for (const d of decoys) d.start = all.get(d.pid).start; });
afterEach(async () => { using.helper = helper; using.ps = "/bin/ps"; using.without = ""; for (const s of open.splice(0)) { await s.end(); if (s.detached.length) await s.endDetached(s.detached); }
  const all = await table(); for (const d of decoys) assert(same(all, d), "a program outside the agent was ended"); });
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
test("programs that detach fully are named and left, and ended when the person confirms these", async () => {
  const s = await agent(); s.say("escape; bare; child");
  assert(await until(async () => { const l = await s.programs(); return l.length === 5 && l.filter((p) => p.ppid === 1).length === 2; }));
  const r = await s.stop();
  assert(r.ok); assert.deepEqual(r.detached.map((p) => p.command).sort(), ["/bin/sleep 73", "/bin/sleep 74"]);
  assert.deepEqual((await running(s)).sort(), ["/bin/sleep 73", "/bin/sleep 74"]);
  await assert.rejects(s.endDetached([{ pid: decoys[0].pid, start: decoys[0].start }]), /not the programs that were shown/);
  await assert.rejects(s.endDetached([{ ...r.detached[0], start: "1" }]), /not the programs that were shown/);
  const one = await s.endDetached([r.detached[0]]); assert(one.ok); assert.equal((await running(s)).length, 1); assert.equal(s.detached.length, 1);
  await s.endDetached(s.detached); assert.equal((await running(s)).length, 0);
  console.log("  detached:", r.ms, "ms");
});
test("a terminal server the agent started, with a window of somebody else in it", { skip: !tmux }, async () => {
  const s = await agent(); s.say("tmux"); const at = async (n) => [...(await table()).values()].filter((p) => p.command === `sleep ${n}`);
  assert(await until(async () => (await at(78)).length)); execFileSync(tmux, ["-L", "tab-trial", "new-window", "-d", "sleep 79"]); assert(await until(async () => (await at(79)).length));
  const r = await s.stop({ endProcess: true }); assert(r.ok); assert.equal(r.how, "ended"); assert.equal((await at(79)).length, 1, "the person's window goes on"); assert(r.detached.some((p) => /tmux/.test(p.command)));
  execFileSync(tmux, ["-L", "tab-trial", "kill-server"]);
});
test("with the helper broken, an agent that ignores the request is still ended, and that is checked", async () => {
  const s = await agent(); s.say("ignore; child"); assert(await until(async () => (await running(s)).length >= 3));
  using.helper = "/nonexistent"; const pid = s.driver.pid, r = await s.stop();
  assert.equal(r.how, "ended"); assert(r.ok && r.checked && r.blind); assert.equal(r.programs.length, 3); assert.throws(() => process.kill(pid, 0));
  using.helper = helper; assert.equal((await running(s)).length, 0);
});
test("with no list at all, a stop never says that it worked", async () => {
  const s = await agent(); s.say("ignore; child"); assert(await until(async () => (await running(s)).length >= 3));
  using.helper = using.ps = "/nonexistent"; const r = await s.stop(); using.helper = helper; using.ps = "/bin/ps";
  assert.equal(r.ok, false); assert.equal(r.checked, false); assert.match(r.troubles.join(), /could not check/);
  assert(await until(() => s.state === "ended"), "the agent's own process is ended by the last resort"); const again = await s.stop(); assert(again.checked); assert.equal(again.detached.length + again.programs.length, 3, "the next stop finds the rest");
});
for (const [what, how] of [["the call for the coalition", { without: "coalition" }], ["the call for an id's version", { without: "version" }], ["the helper", { helper: "/nonexistent" }]])
  test(`an agent started and stopped without ${what}`, async () => {
    Object.assign(using, how); const s = await agent(); s.say("child"); assert(await until(async () => (await running(s)).length >= 3)); const r = await s.stop();
    assert(r.ok); assert.equal(r.how, "interrupted"); assert.equal(r.blind, how.without !== "version"); assert.equal(s.since().some((e) => /cannot see programs that detach/.test(e.text ?? "")), r.blind);
    s.say("ignore; child"); await until(async () => (await running(s)).length >= 3); const q = await s.stop(); assert(q.ok); assert.equal(q.how, "ended"); assert.equal((await running(s)).length, 0);
  });
test("an agent that crashed, and left a program", async () => {
  const s = await agent(); s.say("escape; child"); assert(await until(async () => (await running(s)).length === 4)); process.kill(s.driver.pid, "SIGKILL");
  assert(await until(() => s.since().some((e) => /ended by itself, and 4 program/.test(e.text ?? "")))); assert(s.known);
  const r = await s.stop(); assert(r.ok); assert(r.detached.length >= 1); assert.equal(r.how, "not running");
});
test("a stop while the history of a resumed session is read", async () => {
  let go; class Slow extends StandIn { static history() { return new Promise((r) => (go = r)); } }
  const s = await agent("later", Slow); s.native = "old"; const start = s.start(); await until(() => go); assert(s.known); const stop = s.stop(); go(); await start; const r = await stop;
  assert.equal(s.state, "ended"); assert.equal(s.stopped, true); assert.equal(s.driver, undefined); assert(r.ok);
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
test("a stop while the agent starts", async () => {
  const s = await agent("later"); s.queue.push({ id: "q", text: "echo no", from: "person" }); const go = s.start(); const r = await s.stop(); await go;
  assert.equal(s.state, "ended"); assert.equal(r.how, "ended"); assert(!s.lastText());
});
test("two stops at once, one frozen agent, and all at once", async () => {
  const a = await agent(), b = await agent(), c = await agent();
  for (const s of [a, b, c]) s.say("child"); await until(async () => (await Promise.all([a, b, c].map(running))).every((l) => l.length >= 3));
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
  const d = decoys[0]; await end((all) => [{ ...all.get(d.pid), start: "1" }].filter(() => !end.done && (end.done = true)));
  assert(same(await table(), d));
});
test("NOT solved: a program handed to launchd", { skip: process.platform !== "darwin" }, async () => {
  const s = await agent(); s.say("outside"); const at = async () => [...(await table()).values()].filter((p) => p.command === "/bin/sleep 77");
  await until(async () => (await at()).length); await s.stop(); const l = await at();
  execFileSync("/bin/launchctl", ["remove", "local.tab-trial-guide.outside"]);
  assert.equal(l.length, 1, "it goes on, and Tab cannot tell whose it is");
});
