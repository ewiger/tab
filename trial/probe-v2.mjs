// Version 2 of the protocol, in Preview, with Claude Code's adapter: one short
// session with a background program, a cancel of that one program, a subagent
// and a rewind. It answers a request only when it is for the command it sent.
import { spawn } from "node:child_process"; import { realpathSync } from "node:fs";
import { Wire, commands } from "./agents/acp.mjs"; import { cleanEnv } from "./agents/env.mjs";
const cwd = realpathSync(new URL("./.run/playground", import.meta.url).pathname), run = "python3 slow.py";
const [, cmd, args, meta] = commands["claude-acp"];
const child = spawn(cmd, args, { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "ignore"] });
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(2), ...a), t0 = Date.now();
let state, wake = [], terminals = new Set(), cursor, sid;
const until = (f, ms = 40000) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error("timed out")), ms), look = () => f() ? (clearTimeout(t), ok()) : wake.push(look); look(); });
const wire = new Wire(child, (m, p) => {
  if (m === "session/update") {
    const u = p.update, kind = u.sessionUpdate, where = p.sessionId === sid ? "" : "(child) ";
    if (kind === "state_update") { if (p.sessionId === sid) state = u; log(where + "state", u.state, u.stopReason ?? "", "background:", JSON.stringify(u.background)); }
    else if (kind === "terminal_update") { if (u.capabilities?.cancel) terminals.add(u.terminalId); log("terminal", u.terminalId, "cancel:", !!u.capabilities?.cancel, JSON.stringify(u.exitStatus ?? null)); }
    else if (kind === "cursor_update") cursor = u.rewind ?? u._meta?.rewind ? u : cursor;
    else if (!/usage|command|config|chunk/.test(kind)) log(where + kind, u.title ?? "", u.status ?? "");
    wake.splice(0).forEach((f) => f());
  }
  if (m === "session/request_permission") {
    const input = JSON.stringify(p.subject), ours = input.includes(run);
    log("asks:", p.title, "|", p.description ?? "", "|", p.options.map((o) => o.name).join(" / "), ours ? "" : "-> refused");
    return { outcome: { outcome: "selected", optionId: p.options.find((o) => o.kind === (ours ? "allow_once" : "reject_once")).optionId } };
  }
}, () => {});
const say = (text) => wire.ask("session/prompt", { sessionId: sid, prompt: [{ type: "text", text }] });
try {
  const about = await wire.ask("initialize", { protocolVersion: 2, info: { name: "tab-trial", version: "0" }, clientInfo: { name: "tab-trial", version: "0" }, capabilities: { session: { rewind: {}, cursors: {} } } });
  log("version", about.protocolVersion, JSON.stringify(about.capabilities ?? about).slice(0, 900));
  const s = await wire.ask("session/new", { cwd, mcpServers: [], _meta: meta }); sid = s.sessionId;
  for (const [configId, value] of [["mode", "default"], ["model", "haiku"]]) await wire.ask("session/set_config_option", { sessionId: sid, configId, type: "id", value });
  const idle = () => state?.state === "idle";
  await say(`With the Bash tool and run_in_background true, run exactly: ${run} . Then say only: started.`); state = undefined;
  await until(() => idle() && state.background?.length); log("-- cancel the one program");
  const t = state.background.find((b) => b.type === "terminal")?.terminalId;
  if (t && terminals.has(t)) log("terminal/cancel ->", JSON.stringify(await wire.ask("terminal/cancel", { sessionId: sid, terminalId: t })));
  await new Promise((r) => setTimeout(r, 6000));
  log("-- a subagent"); state = undefined;
  await say("Use the Agent tool once, in the foreground, with a general-purpose subagent whose task is: read greet.py and report its first line. Then say only: done."); await until(idle, 90000);
  log("cursor", JSON.stringify(cursor)?.slice(0, 200));
} catch (e) { log("error", e.message, JSON.stringify(e.data ?? null)); }
child.stdin.end(); setTimeout(() => { child.exitCode ?? child.kill(); process.exit(0); }, 2500);
