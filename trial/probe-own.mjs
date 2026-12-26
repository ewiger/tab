// What Claude Code's own interface does, one small thing after another, in one
// short session. Prints outcomes, and nothing about the account.
import { realpathSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { query, listSessions, renameSession, tagSession, archiveSession, unarchiveSession, forkSession, deleteSession, getSessionInfo, createSdkMcpServer, tool, listSubagents } from "@anthropic-ai/claude-agent-sdk";
import { cleanEnv } from "./agents/env.mjs";
const cwd = realpathSync(new URL("./.run/playground", import.meta.url).pathname), file = cwd + "/probe.txt";
export function redSquare() { // a PNG, so that the image is one nobody else made
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(4), c = Buffer.alloc(4); o.writeUInt32BE(d.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([o, b, c]); };
  const h = Buffer.alloc(13); h.writeUInt32BE(32, 0); h.writeUInt32BE(32, 4); h.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(32).fill(Buffer.from([255, 0, 0])))]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", h), chunk("IDAT", deflateSync(Buffer.concat(Array(32).fill(row)))), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  writeFileSync(file, "one\ntwo\nthree\n");
  const ok = (n, v) => console.log("OK  ", n, v === undefined ? "" : "- " + String(typeof v === "string" ? v : JSON.stringify(v)).slice(0, 260)), bad = (n, e) => console.log("FAIL", n, "-", String(e?.message ?? e).slice(0, 200));
  const attempt = async (n, f) => { try { ok(n, await f()); } catch (e) { bad(n, e); } };
  const inbox = []; let wake, asked = [], text = "", idle = 0, extra = [], sid, onAsk, users = [];
  const tab = createSdkMcpServer({ name: "tab", version: "0", tools: [tool("open_file", "Tells which file the person has open in Tab", {}, async () => ({ content: [{ type: "text", text: "probe.txt, line 2 selected" }] }), { annotations: { readOnlyHint: true } })] });
  const q = query({ prompt: (async function* () { for (;;) { while (inbox.length) { const m = inbox.shift(); if (!m) return; yield m; } await new Promise((r) => (wake = r)); } })(),
    options: { cwd, env: cleanEnv(), model: "haiku", permissionMode: "default", settingSources: [], includePartialMessages: true, enableFileCheckpointing: true, promptSuggestions: true, extraArgs: { "replay-user-messages": null },
      mcpServers: { tab }, canUseTool: async (name, input) => { asked.push({ name, input }); return onAsk(name, input); } } });
  (async () => { for await (const m of q) { sid = m.session_id ?? sid;
    if (m.type === "stream_event" && m.event.delta?.type === "text_delta") text += m.event.delta.text;
    if (m.type === "user" && !m.parent_tool_use_id && typeof m.uuid === "string" && !Array.isArray(m.message.content)) users.push(m.uuid);
    if (m.type === "user" && Array.isArray(m.message.content) && m.message.content[0]?.type === "text") users.push(m.uuid);
    if (m.type === "result") idle++; if (m.type === "prompt_suggestion") extra.push(m.suggestion); } })().catch((e) => bad("stream", e));
  const say = (content, more = {}) => { inbox.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, ...more }); wake?.(); };
  const turn = async (content) => { const n = idle; text = ""; say(content); const t = Date.now(); while (idle === n) { if (Date.now() - t > 60000) throw new Error("no answer in 60 s"); await new Promise((r) => setTimeout(r, 100)); } return text; };
  const deny = { behavior: "deny", message: "no" };

  await attempt("models", async () => (await q.supportedModels()).map((m) => m.value + ":" + (m.supportedEffortLevels ?? []).join("/")).join(" "));
  await attempt("commands", async () => (await q.supportedCommands()).length);
  await attempt("agents", async () => (await q.supportedAgents()).map((a) => a.name).join(" "));
  await attempt("mcp status", async () => (await q.mcpServerStatus()).map((s) => `${s.name}:${s.status}`).join(" "));
  await attempt("effort", async () => { await q.applyFlagSettings({ effortLevel: "low" }); });
  await attempt("plan usage", async () => Object.keys(await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })).join(" "));
  await attempt("image + Tab's own tool", async () => { onAsk = (n) => n === "mcp__tab__open_file" ? { behavior: "allow" } : deny; asked = [];
    return await turn([{ type: "image", source: { type: "base64", media_type: "image/png", data: redSquare() } }, { type: "text", text: "Call the tab open_file tool. Then answer in one line: the colour of the image, and the file and line I have open." }]) + ` (asked for: ${asked.map((a) => a.name)})`; });
  await attempt("an edit changed by the person", async () => { onAsk = (n, i) => n === "Edit" ? { behavior: "allow", updatedInput: { ...i, new_string: i.new_string.replace("TWO", "TWO (changed by the person)") } } : deny;
    await turn("Read probe.txt, then with the Edit tool replace the line two with TWO. Answer only: ok."); return readFileSync(file, "utf8"); });
  await attempt("a refusal with a reason", async () => { onAsk = () => ({ behavior: "deny", message: "The person refused, and says: use the word papaya instead." });
    return (await turn("With the Edit tool replace the line one in probe.txt with ONE. If refused, do not try again: say in one line why.")); });
  await attempt("rewind, dry run", async () => q.rewindFiles(users[1], { dryRun: true }));
  await attempt("rewind", async () => { const r = await q.rewindFiles(users[1]); return JSON.stringify(r) + " file: " + JSON.stringify(readFileSync(file, "utf8")); });
  await attempt("plan mode", async () => { await q.setPermissionMode("plan"); asked = []; onAsk = (n) => n === "ExitPlanMode" ? { behavior: "deny", message: "Keep planning; stop here and say only: waiting." } : deny;
    await turn("Plan, in two short steps and without exploring, how to add a line four to probe.txt. Then call ExitPlanMode."); const p = asked.find((a) => a.name === "ExitPlanMode"); await q.setPermissionMode("default"); return p ? "plan of " + p.input.plan?.length + " characters shown before approval" : "asked: " + asked.map((a) => a.name); });
  await attempt("a message during the turn", async () => { onAsk = () => ({ behavior: "allow" }); const n = idle; text = ""; say("With the Bash tool run: python3 short.py . After it, say one word: apple."); await new Promise((r) => setTimeout(r, 4500)); say("Instead of apple, say: cherry.", { priority: "next" }); while (idle === n) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 2500)); return `${text} (turns: ${idle - n})`; });
  await attempt("move a running command to the background", async () => { const n = idle; text = ""; say("With the Bash tool, in the foreground, run: python3 short.py . Then say only: went on."); await new Promise((r) => setTimeout(r, 3500)); const r = await q.backgroundTasks(); while (idle === n) await new Promise((r) => setTimeout(r, 100)); return `${r}; ${text}`; });
  await attempt("context", async () => { const c = await q.getContextUsage(); return `${c.totalTokens} of ${c.maxTokens}, by ${c.categories?.map((x) => x.name).join(", ")}`; });
  await attempt("suggested next message", async () => { if (!extra.length) throw new Error("none came"); return extra.join(" | "); });
  await attempt("/usage as a message", async () => { const n = idle; say("/usage"); await new Promise((r) => setTimeout(r, 4000)); return `turns: ${idle - n}`; });
  await attempt("rename, tag, archive, unarchive", async () => { await renameSession(sid, "A probe", { dir: cwd }); await tagSession(sid, "tab", { dir: cwd }); await archiveSession(sid, { dir: cwd }); await unarchiveSession(sid, { dir: cwd }); const i = await getSessionInfo(sid, { dir: cwd }); return `${i.customTitle} ${i.tag}`; });
  await attempt("fork, then delete the fork", async () => { const f = await forkSession(sid, { dir: cwd }); await deleteSession(f.sessionId, { dir: cwd }); return "ok"; });
  await attempt("list", async () => (await listSessions({ dir: cwd })).length + " sessions of this folder");
  q.close(); setTimeout(() => process.exit(0), 1500);
}
