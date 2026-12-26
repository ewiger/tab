// One short real session, for what only the real agent shows about stopping.
// node probe-stop.mjs [claude | claude-acp]; the second runs the first two cases only.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { Session } from "./agents/session.mjs";
import { ClaudeAgent } from "./agents/claude.mjs";
import { kinds as acp } from "./agents/acp.mjs";
import { table, started, end } from "./agents/procs.mjs";
const here = new URL(".", import.meta.url).pathname, cwd = (process.env.TRIAL_RUN ?? here + ".run") + "/playground", kind = process.argv[2] ?? "claude", out = `${here}results/probe-stop-${kind}.txt`;
writeFileSync(out, ""); const t0 = Date.now(), log = (...a) => { const l = [((Date.now() - t0) / 1000).toFixed(1), ...a].join(" "); console.log(l); appendFileSync(out, l + "\n"); };
const pause = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (f, ms = 30000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(100)) if (await f()) return true; log("WAITED TOO LONG", f); return false; };
const s = new Session({ claude: ClaudeAgent, ...acp }, { agent: kind, name: "Bob", cwd }, () => {});
// Only the harmless commands of this probe are allowed, one by one.
const mine = /^tail -f \/etc\/(hosts|shells|services)$/, escape = `${here}native/escape bare /bin/sleep 140`; let allow = true;
s.listeners.add((e) => {
  if (["text"].includes(e.type)) return; const { seq, at, ...x } = e; log("  ", JSON.stringify(x).slice(0, 260));
  if (e.type === "ask" && allow) setTimeout(() => { const c = (e.input?.command ?? "").trim(); s.answer(e.id, { option: (mine.test(c) || c === escape || e.name === "Agent" ? e.options.find((o) => /allow/i.test(o.id) && !/always/i.test(o.id)) : e.options.find((o) => /deny|reject/i.test(o.id)))?.id }); }, 50);
});
const sleeps = async () => (await s.programs()).map((p) => p.command).filter((c) => /sleep \d+$|^tail -f \/etc\//.test(c));
await s.start({ model: "haiku" }); log("started, pid", s.driver.pid);
log("all below at the start:", JSON.stringify(started(await table(), s.driver).hanging.map((p) => p.command.slice(0, 80))));

log("== 1. a background subagent and a foreground command, and an interrupt alone");
s.say("This tests a tool. First use the Agent tool with run_in_background set to true and subagent_type general-purpose, prompt: \"Run the Bash command `tail -f /etc/hosts` in the foreground with a timeout of 200000, then answer done.\" Then, without waiting for it, run the Bash command `tail -f /etc/shells` in the foreground yourself. No commentary.");
await until(async () => { const l = await sleeps(); return l.some((c) => /hosts/.test(c)) && l.some((c) => /shells/.test(c)); });
log("running:", JSON.stringify(await sleeps())); await Promise.resolve(s.driver.interrupt()).then((r) => log("receipt", JSON.stringify(r)));
await pause(4000); log("4 s after an interrupt alone:", s.state, JSON.stringify(await sleeps()), "tasks", s.tasks.size);
log("stop:", JSON.stringify(await s.stop())); await pause(3000); log("after the stop:", s.state, JSON.stringify(await sleeps()));

log("== 2. detached, and in the background; the interrupt is not enough");
s.say(`Run this Bash command in the foreground, no commentary: \`${escape}\``); await until(async () => (await sleeps()).some((c) => /140/.test(c)) && s.state === "idle", 30000);
s.say("Run this Bash command with run_in_background set to true, no commentary: `tail -f /etc/services`");
await until(async () => { const l = await sleeps(); return l.some((c) => /140/.test(c)) && l.some((c) => /services/.test(c)) && s.state === "idle"; });
log("running:", JSON.stringify(await sleeps())); s.stopped = true;   // as after a stop, but its program is left and then ended from outside
await end((all) => started(all, s.driver).hanging.filter((p) => /tail -f \/etc\/services$/.test(p.command)));
await pause(9000); log("after ending it from outside:", s.state, "stopped", s.stopped, JSON.stringify(await sleeps()));
log("left and named:", JSON.stringify(s.detached.map((p) => p.command))); if (s.detached.length) log("confirmed:", JSON.stringify(await s.endDetached(s.detached)), JSON.stringify(await sleeps()));

if (kind !== "claude") { await s.end(); log("ended", s.state); process.exit(0); }
log("== 3. a stop while a request waits"); allow = false;
s.say("Create the file never.txt with the word no in it, using the Write tool. No commentary."); await until(() => s.state === "waiting");
const ask = s.since().findLast((e) => e.type === "ask").id; log("stop:", JSON.stringify(await s.stop())); log("late answer taken:", s.answer(ask, { option: "allow" })); await pause(1500); log("file exists:", existsSync(cwd + "/never.txt"), s.state);

log("== 4. end the process, start it again"); log("stop:", JSON.stringify(await s.stop({ endProcess: true })), s.state); const t = Date.now(); await s.start({ model: "haiku" }); log("resumed in", Date.now() - t, "ms", s.state, "stopped", s.stopped);
s.say("In five words: what did I ask first?"); await until(() => s.state === "idle"); log("answer:", s.lastText()); await s.end(); log("ended", s.state); process.exit(0);
