// The trial that settles the choice: the protocol's adapter, version 1, with a
// PermissionRequest hook that calls Tab. One session in the throwaway repository.
// The hook travels with the session's options, so no settings file is written.
import { createServer } from "node:http"; import { spawn, execFileSync } from "node:child_process"; import { randomBytes } from "node:crypto";
import { realpathSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { Wire, commands, client } from "./agents/acp.mjs"; import { cleanEnv, claude } from "./agents/env.mjs";
const cwd = realpathSync(new URL("./.run/playground", import.meta.url).pathname), file = cwd + "/probe.txt", key = randomBytes(24).toString("hex");
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(2).padStart(6), ...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let onHook, onAsk, decisions = [];
const listener = createServer(async (q, r) => {
  let body = ""; for await (const c of q) body += c;
  if (q.url === "/v1/logs") { // only these fields; the rest of an event names the account
    for (const rec of JSON.parse(body).resourceLogs?.flatMap((x) => x.scopeLogs.flatMap((y) => y.logRecords)) ?? []) { const a = Object.fromEntries(rec.attributes.map((x) => [x.key, x.value.stringValue])); if (a["event.name"] === "tool_decision") decisions.push({ id: a.tool_use_id, tool: a.tool_name, decision: a.decision, source: a.source }); }
    r.setHeader("content-type", "application/json"); return r.end("{}"); }
  if (q.headers["x-tab-hook"] !== key || q.headers.host !== "127.0.0.1:7421") { r.statusCode = 403; return r.end(); }
  const h = JSON.parse(body); r.on("close", () => { if (!r.writableEnded) log("  hook: Claude Code closed the call before an answer"); });
  log("  hook asks:", h.tool_name, "| fields:", Object.keys(h).join(","));
  const d = await onHook(h, r); if (!d || r.destroyed) return;
  if (h.hook_event_name === "PostToolUse") { r.setHeader("content-type", "application/json"); return r.end(JSON.stringify(d.context ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: d.context } } : {})); }
  r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: d } })); log("  hook answered:", d.behavior, d.message ?? "");
});
await new Promise((r) => listener.listen(7421, "127.0.0.1", r));
const [, cmd, args] = commands["claude-acp"];
const settings = { permissions: { allow: ["Bash(touch by-setting)"] }, hooks: {
  PermissionRequest: [{ hooks: [{ type: "http", url: "http://127.0.0.1:7421/", timeout: 20, headers: { "x-tab-hook": "$TAB_HOOK_KEY" }, allowedEnvVars: ["TAB_HOOK_KEY"] }] }],
  PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "http", url: "http://127.0.0.1:7421/", timeout: 20, headers: { "x-tab-hook": "$TAB_HOOK_KEY" }, allowedEnvVars: ["TAB_HOOK_KEY"] }] }],
  PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `grep -q 'touch by-hook' && echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}' || true` }] }] } };
const env = { ...cleanEnv(), CLAUDE_CODE_EXECUTABLE: claude, TAB_HOOK_KEY: key, CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_LOGS_EXPORTER: "otlp", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json", OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:7421", OTEL_LOGS_EXPORT_INTERVAL: "500" };
const child = spawn(cmd, args, { cwd, env, stdio: ["pipe", "pipe", "ignore"] }), taken = new Set(), titles = new Map(); let text = "", suggested, users = [];
const wire = new Wire(child, async (m, p, id) => {
  if (m === "session/update") { const u = p.update; if (u.sessionUpdate === "agent_message_chunk") text += u.content.text; if (u.sessionUpdate === "user_message_chunk") users.push({ id: u.messageId, text: u.content.text }); if (/suggest/.test(u.sessionUpdate)) suggested = JSON.stringify(u); if (/compaction/.test(u.sessionUpdate)) log("  ", u.sessionUpdate, u.status ?? ""); if (u.rawInput?.command) titles.set(u.toolCallId, u.rawInput.command); return; }
  if (m === "$/cancel_request") { taken.add(p.requestId); return log("  protocol: request taken back"); }
  if (m === "session/request_permission") { log("  protocol asks:", p.toolCall.title); const kind = await onAsk(p, id); if (!kind) return new Promise(() => {}); if (taken.has(id)) { log("  click came too late"); return { outcome: { outcome: "cancelled" } }; } log("  clicked:", kind); return { outcome: { outcome: "selected", optionId: p.options.find((o) => o.kind === kind).optionId } }; }
  if (id !== undefined) throw Object.assign(new Error("not offered"), { code: -32601 });
});
const part = process.argv[2] ?? "first"; let changed;
const never = () => undefined, wait = () => new Promise(() => {});
const caps = structuredClone(client); caps.clientCapabilities.session.promptSuggestions = {};
await wire.ask("initialize", caps);
const { sessionId } = await wire.ask("session/new", { cwd, mcpServers: [], _meta: { claudeCode: { options: { settingSources: [], allowDangerouslySkipPermissions: false, enableFileCheckpointing: true, settings } } } });
for (const [configId, value] of [["mode", "default"], ["model", "haiku"], ["effort", "low"]]) await wire.ask("session/set_config_option", { sessionId, configId, value });
const turn = async (t, ...more) => { text = ""; const r = await wire.ask("session/prompt", { sessionId, prompt: [{ type: "text", text: t }, ...more] }); log("  agent says:", JSON.stringify(text), r.stopReason); };
const show = () => log("  file:", JSON.stringify(readFileSync(file, "utf8")));
try {
  log("Claude Code:", claude, execFileSync(claude, ["--version"], { env: cleanEnv() }).toString().trim());
  writeFileSync(file, "one\ntwo\nthree\n");
  if (part === "first") {
  log("1. an edit, accepted with a change, by the hook"); onAsk = never; onHook = async (h) => { await sleep(500); return { behavior: "allow", updatedInput: { ...h.tool_input, new_string: h.tool_input.new_string.replace("TWO", "TWO, changed by the person") } }; };
  await turn("Read probe.txt, then with the Edit tool replace the line two with TWO. Then quote the line as it is now, from the tool's result."); show();
  }
  if (part === "again") {
    log("1b. the same, and a hook after the edit tells the agent what the person changed"); onAsk = never;
    onHook = async (h) => { if (h.hook_event_name === "PostToolUse") return changed && h.tool_name === "Edit" ? { context: `The person changed this edit before it was written. What was written: ${changed}` } : {}; if (h.tool_name !== "Edit") return; changed = h.tool_input.new_string.replace("TWO", "ZWEI"); return { behavior: "allow", updatedInput: { ...h.tool_input, new_string: changed } }; };
    await turn("Read probe.txt, then with the Edit tool replace the line two with TWO. Then say in one line, without reading again, what that line says now."); show(); changed = undefined;
    log("2b. an edit, refused with a reason, by the hook"); const before = onHook; onHook = async (h) => h.hook_event_name === "PostToolUse" ? {} : { behavior: "deny", message: "The person refused: write papaya instead, but not now." };
    await turn("With the Edit tool replace the line three in probe.txt with THREE. If refused, do not try again: quote exactly what you were told."); show();
  }
  if (part === "first") {
  log("2. an edit, refused with a reason, by the hook"); onHook = async () => { await sleep(500); return { behavior: "deny", message: "The person refused: write papaya instead, but not now." }; };
  await turn("With the Edit tool replace the line one in probe.txt with ONE. If refused, do not try again: quote exactly what you were told."); show();
  log("3. the click comes first, the hook would refuse later"); onAsk = async () => { await sleep(300); return "allow_once"; }; onHook = async (h, r) => { await sleep(2500); return { behavior: "deny", message: "late" }; };
  await turn("Run with the Bash tool: touch click-first . Then say only: ok."); await sleep(2600); log("  ran:", existsSync(cwd + "/click-first"));
  log("4. both at the same moment: the click allows, the hook refuses");
  const gates = new Map(), gate = (n) => { if (!gates.has(n)) { let open; const p = new Promise((r) => (open = r)); gates.set(n, { p, open, n: 0 }); } const g = gates.get(n); if (++g.n === 2) setTimeout(g.open, 200); return g.p; };
  onAsk = async (p) => { const c = p.toolCall.rawInput.command; await gate(c); return "allow_once"; }; onHook = async (h) => { await gate(h.tool_input.command); return { behavior: "deny", message: "the hook refused" }; };
  await turn("Run these six commands with the Bash tool, one call at a time, each after the one before, going on when one is refused: touch race1 ; touch race2 ; touch race3 ; touch race4 ; touch race5 ; touch race6 . Then say only: ok.");
  log("  click won:", [1, 2, 3, 4, 5, 6].filter((n) => existsSync(cwd + "/race" + n)).join(" ") || "never");
  log("5. the hook's server hangs up; the click must still work"); onHook = async (h, r) => { r.destroy(); }; onAsk = async () => { await sleep(1500); return "allow_once"; };
  await turn("Run with the Bash tool: touch hook-down . Then say only: ok."); log("  ran:", existsSync(cwd + "/hook-down"));
  log("6. the hook does not answer within its 20 seconds; the request must still wait"); onHook = wait; onAsk = async () => { await sleep(24000); return "allow_once"; };
  await turn("Run with the Bash tool: touch hook-slow . Then say only: ok."); log("  ran:", existsSync(cwd + "/hook-slow"));
  log("7. who allowed it, by the decision events"); onHook = never; onAsk = () => "allow_once"; decisions = [];
  await turn("Run these three commands with the Bash tool, one call each: touch by-setting ; touch by-hook ; touch by-person . Then say only: ok."); await sleep(1500);
  for (const d of decisions) log("  ", titles.get(d.id) ?? d.tool, "->", d.decision, d.source);
  log("8. suggestion, a file that is not an image, compacting"); await turn("In one line: what is in the attached file?", { type: "resource", resource: { uri: "file:///notes.csv", mimeType: "text/csv", text: "fruit,count\npapaya,7\n" } }); await sleep(8000); log("  suggested:", suggested ?? "nothing within 8 s");
  await turn("/compact");
  }
} catch (e) { log("ERROR", e.message, JSON.stringify(e.data ?? null)); }
child.stdin.end(); await sleep(1500); listener.close(); listener.closeAllConnections();
// The files back, from outside, as a client of the adapter would do it.
log("9. the files as they were before the first message"); const again = spawn(cmd, args, { cwd, env, stdio: ["pipe", "pipe", "ignore"] }), w2 = new Wire(again, (m, p) => { if (m === "session/update" && p.update.sessionUpdate === "user_message_chunk") users.push({ id: p.update.messageId, text: p.update.content.text }); });
await w2.ask("initialize", client); users = []; await w2.ask("session/load", { sessionId, cwd, mcpServers: [], _meta: { claudeCode: { options: { settingSources: [] } } } }); again.stdin.end();
const stored = (await getSessionMessages(sessionId, { dir: cwd })).filter((m) => m.type === "user" && !m.parent_tool_use_id).map((m) => m.uuid);
log("  the replay's id is the one Claude Code stored:", stored.includes(users[0]?.id));
log("  first message, from the replay:", users[0]?.id ? "has an id" : "has no id", JSON.stringify(users[0]?.text?.slice(0, 40))); show();
try { log("  ", execFileSync(claude, ["-p", "--resume", sessionId, "--rewind-files", users[0].id, "--setting-sources", ""], { cwd, env: { ...cleanEnv(), CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "true" }, timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }).toString().trim()); } catch (e) { log("  refused:", String(e.stderr || e.message).split("\n").filter((l) => !/sign-in/.test(l)).join(" ").slice(0, 400)); } show();
for (const n of ["click-first", "hook-down", "hook-slow", "by-setting", "by-hook", "by-person", 1, 2, 3, 4, 5, 6]) rmSync(cwd + "/" + (typeof n === "number" ? "race" + n : n), { force: true });
process.exit(0);
