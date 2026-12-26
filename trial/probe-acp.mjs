// The same small things through the protocol, version 1, and Claude Code's adapter.
import { spawn } from "node:child_process"; import { realpathSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs"; import { fileURLToPath } from "node:url";
import { Wire, commands, client } from "./agents/acp.mjs"; import { cleanEnv } from "./agents/env.mjs"; import { redSquare } from "./probe-own.mjs";
const cwd = realpathSync(new URL("./.run/playground", import.meta.url).pathname), file = cwd + "/probe.txt"; writeFileSync(file, "one\ntwo\nthree\n");
const ok = (n, v) => console.log("OK  ", n, "-", String(typeof v === "string" ? v : JSON.stringify(v)).slice(0, 330)), attempt = async (n, f) => { try { ok(n, await f()); } catch (e) { console.log("FAIL", n, "-", e.message.slice(0, 200), e.code ?? ""); } };
const [, cmd, args, meta] = commands["claude-acp"], child = spawn(cmd, args, { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "ignore"] });
let text = "", kinds = new Set(), asked = [], onAsk = () => "reject_once", cancels = [], suggestion;
const wire = new Wire(child, async (m, p, id) => {
  if (m === "session/update") { const u = p.update; kinds.add(u.sessionUpdate); if (u.sessionUpdate === "agent_message_chunk") text += u.content.text; if (/suggest/.test(u.sessionUpdate)) suggestion = u; return; }
  if (m === "$/cancel_request") return void cancels.push(p);
  if (m === "session/request_permission") { asked.push(p); await new Promise((r) => setTimeout(r, 1500)); const kind = onAsk(p); return { outcome: { outcome: "selected", optionId: (p.options.find((o) => o.kind === kind) ?? p.options.at(-1)).optionId } }; }
  if (id !== undefined) throw Object.assign(new Error("not offered"), { code: -32601 });
});
const caps = structuredClone(client); caps.clientCapabilities.session.promptSuggestions = {}; caps.clientCapabilities.session.cursors = {}; caps.clientCapabilities.subagents = {};
await wire.ask("initialize", caps);
const s = await wire.ask("session/new", { cwd, _meta: meta, mcpServers: [{ name: "tab", command: process.execPath, args: [fileURLToPath(new URL("tab-mcp.mjs", import.meta.url))], env: [] }] }), sessionId = s.sessionId;
const set = (configId, value) => wire.ask("session/set_config_option", { sessionId, configId, value }); await set("mode", "default"); await set("model", "haiku"); await set("effort", "low");
const turn = async (...prompt) => { text = ""; asked = []; const r = await wire.ask("session/prompt", { sessionId, prompt: prompt.map((x) => typeof x === "string" ? { type: "text", text: x } : x) }); await new Promise((r) => setTimeout(r, 300)); return `${text} [${r.stopReason}]`; };
await attempt("image + a file given by link + Tab's own tool", async () => { onAsk = (p) => /open_file/.test(JSON.stringify(p.toolCall)) ? "allow_once" : "reject_once"; return await turn({ type: "image", mimeType: "image/png", data: redSquare() }, { type: "resource_link", uri: "file://" + file, name: "probe.txt" }, "Call the tab open_file tool. Then answer in one line: the colour of the image, which file is linked, and the file and line I have open.") + " asked: " + asked.map((a) => a.toolCall.title); });
await attempt("a refusal: what the agent hears", async () => { onAsk = () => "reject_once"; return await turn("With the Edit tool replace the line one in probe.txt with ONE. If refused, do not try again: quote in one line what you were told.") + " options: " + asked[0]?.options.map((o) => `${o.name}(${o.kind})`).join(", "); });
await attempt("plan mode", async () => { await set("mode", "plan"); await turn("Plan, in two short steps and without exploring, how to add a line four to probe.txt. Then call ExitPlanMode. If refused, say only: waiting."); const p = asked.find((a) => JSON.stringify(a).includes("lan")); await set("mode", "default"); return `options: ${p?.options.map((o) => o.name).join(" / ")}; plan in the request: ${JSON.stringify(p?.toolCall.rawInput ?? p?.toolCall.content)?.length} characters`; });
await attempt("a message during the turn, session/prompt", async () => { onAsk = () => "allow_once"; const a = turn("With the Bash tool run: python3 short.py . After it, say one word: apple."); await new Promise((r) => setTimeout(r, 5500)); const b = wire.ask("session/prompt", { sessionId, prompt: [{ type: "text", text: "Instead of apple, say: cherry." }] }); await a; await b; return text; });
await attempt("the same, _session/steering", async () => { const a = turn("With the Bash tool run: python3 short.py . After it, say one word: apple."); await new Promise((r) => setTimeout(r, 5500)); const r = await wire.ask("_session/steering", { sessionId, prompt: [{ type: "text", text: "Instead of apple, say: plum." }] }); await a; return `${JSON.stringify(r)} ${text}`; });
await attempt("suggested next message", async () => { if (!suggestion) throw new Error("none came"); return suggestion; });
await attempt("limits of the plan", async () => Object.keys(await wire.ask("quota/status", {})).join(" "));
await attempt("title", async () => wire.ask("session/set_title", { sessionId, title: "A probe through the protocol" }));
await attempt("list", async () => (await wire.ask("session/list", { cwd })).sessions.map((x) => x.title).join(" | "));
await attempt("fork, then delete the fork", async () => { const f = await wire.ask("session/fork", { sessionId, cwd, mcpServers: [] }); await wire.ask("session/close", { sessionId: f.sessionId }); await wire.ask("session/delete", { sessionId: f.sessionId }); return "ok"; });
await attempt("session/archive", async () => wire.ask("session/archive", { sessionId }));
await attempt("session/rewind", async () => wire.ask("session/rewind", { sessionId }));
await attempt("a hook answers first: is the request taken back?", async () => { const { mkdtempSync } = await import("node:fs"); const dir = mkdtempSync(new URL("./.run/rules-", import.meta.url).pathname); mkdirSync(dir + "/.claude");
  writeFileSync(dir + "/hook.sh", `#!/bin/sh\necho '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'\n`, { mode: 0o755 }); writeFileSync(dir + "/.claude/settings.json", JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: dir + "/hook.sh" }] }] } }));
  const x = await wire.ask("session/new", { cwd: dir, mcpServers: [], _meta: { claudeCode: { options: { settingSources: ["project"], allowDangerouslySkipPermissions: false } } } }); for (const [configId, value] of [["mode", "default"], ["model", "haiku"]]) await wire.ask("session/set_config_option", { sessionId: x.sessionId, configId, value });
  asked = []; await wire.ask("session/prompt", { sessionId: x.sessionId, prompt: [{ type: "text", text: "Run with the Bash tool: touch by-hook . Then say only: done." }] }); rmSync(dir, { recursive: true }); return `asked ${asked.length}, taken back ${cancels.length}: ${JSON.stringify(cancels)}`; });
console.log("updates seen:", [...kinds].join(", "));
child.stdin.end(); setTimeout(() => process.exit(0), 1500);
