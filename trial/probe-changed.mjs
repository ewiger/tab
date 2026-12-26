// The own interface: is the agent told that the person changed its edit? And do
// the files come back, from the message before the edit? With the installed copy.
import { query } from "@anthropic-ai/claude-agent-sdk"; import { cleanEnv, claude } from "./agents/env.mjs"; import { readFileSync, writeFileSync, realpathSync } from "node:fs";
const cwd = realpathSync(new URL("./.run/playground", import.meta.url).pathname), f = cwd + "/probe.txt", id = crypto.randomUUID(); writeFileSync(f, "one\ntwo\nthree\n");
let go; const show = (w) => console.log(w, JSON.stringify(readFileSync(f, "utf8")));
const q = query({ prompt: (async function* () { yield { type: "user", uuid: id, message: { role: "user", content: "Read probe.txt, then with the Edit tool replace the line two with TWO. Then say in one line, without reading again, what that line says now." }, parent_tool_use_id: null }; await new Promise((r) => (go = r)); })(),
  options: { cwd, env: cleanEnv(), pathToClaudeCodeExecutable: claude, model: "haiku", permissionMode: "default", settingSources: [], enableFileCheckpointing: true, canUseTool: async (n, input) => n === "Edit" ? { behavior: "allow", updatedInput: { ...input, new_string: input.new_string.replace("TWO", "ZWEI") } } : { behavior: "deny", message: "no" } } });
for await (const m of q) {
  if (m.type === "system" && m.subtype === "init") console.log("Claude Code", m.claude_code_version, "from", claude);
  if (m.type === "user" && Array.isArray(m.message.content) && m.message.content[0].type === "tool_result") console.log("tool result to the agent:", JSON.stringify(m.message.content[0].content).slice(0, 300));
  if (m.type === "result") { console.log("agent says:", m.result); show("after the edit:"); console.log("dry run:", JSON.stringify(await q.rewindFiles(id, { dryRun: true }))); await q.rewindFiles(id); show("after the rewind:"); go(); q.close(); process.exit(0); }
}
