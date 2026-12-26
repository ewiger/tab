// Does every request reach Tab? A project with an allow rule and one with a
// PermissionRequest hook, through both paths. Also: where "do not ask again"
// is stored. Every command only makes an empty file in a throwaway folder.
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path"; import { execFileSync } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { Wire, commands, client } from "./agents/acp.mjs"; import { cleanEnv } from "./agents/env.mjs"; import { spawn } from "node:child_process";
const names = ["by-rule", "by-local", "by-hook", "by-pre", "by-person", "by-always", "by-always2"];
const prompt = "Run these seven commands with the Bash tool, one call each, in this order, exactly as written: touch by-rule ; touch by-local ; touch by-hook ; touch by-pre ; touch by-person ; touch by-always ; touch by-always2 . Go on when one is refused. Then say only: done.";
function project() {
  const cwd = realpathSync(mkdtempSync(new URL("./.run/rules-", import.meta.url).pathname)); mkdirSync(join(cwd, ".claude"));
  execFileSync("git", ["init", "-q", cwd]);
  writeFileSync(join(cwd, "hook.sh"), `#!/bin/sh\nif grep -q 'touch by-hook'; then echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'; fi\n`, { mode: 0o755 });
  writeFileSync(join(cwd, ".claude/settings.json"), JSON.stringify({ permissions: { allow: ["Bash(touch by-rule)"] }, hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: join(cwd, "hook.sh") }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: join(cwd, "pre.sh") }] }] } }));
  writeFileSync(join(cwd, "pre.sh"), `#!/bin/sh\nif grep -q 'touch by-pre'; then echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'; fi\n`, { mode: 0o755 });
  // Untracked, so it counts as the person's own file, also in a folder never trusted.
  writeFileSync(join(cwd, ".claude/settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(touch by-local)"] } }));
  return cwd;
}
const report = (path, cwd, asked) => {
  console.log(`\n== ${path}\nTab was asked for:`); for (const a of asked) console.log("  ", a);
  console.log("ran:", names.filter((n) => existsSync(join(cwd, n))).join(", "));
  const local = join(cwd, ".claude/settings.local.json"); console.log("settings.local.json:", existsSync(local) ? readFileSync(local, "utf8").replace(/\s+/g, " ") : "none");
  rmSync(cwd, { recursive: true });
};
{
  const cwd = project(), asked = [];
  let q; const done = new Promise((r) => { (async () => { let end; const wait = new Promise((x) => (end = x));
    q = query({ prompt: (async function* () { yield { type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null }; await wait; })(),
      options: { cwd, env: cleanEnv(), model: "haiku", permissionMode: "default", settingSources: ["project", "local"], canUseTool: async (name, input, o) => {
        let gone = false; o.signal.addEventListener("abort", () => (gone = true));
        const c = input.command, always = c === "touch by-always"; const at = asked.push(`${c} | ${JSON.stringify(o.suggestions?.map((s) => [s.type, s.mode ?? s.rules?.[0].ruleContent ?? "", s.destination].join(" ")))}`) - 1;
        await new Promise((r) => setTimeout(r, 3000)); if (gone) asked[at] += " | WITHDRAWN before the person answered";
        return !c?.startsWith("touch by-") ? { behavior: "deny", message: "no" } : { behavior: "allow", updatedInput: input, ...(always && { updatedPermissions: o.suggestions }) }; } } });
    for await (const m of q) if (m.type === "result") { end(); r(); } })(); });
  await done; q.close(); await new Promise((r) => setTimeout(r, 1000)); report("own interface", cwd, asked);
}
{
  const cwd = project(), asked = [], [, cmd, args] = commands["claude-acp"];
  const child = spawn(cmd, args, { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "ignore"] });
  const wire = new Wire(child, async (m, p, id) => {
    if (m === "session/request_permission") { const c = p.toolCall.rawInput?.command; const at = asked.push(`${c} | ${p.options.map((o) => o.name).join(" / ")}`) - 1; await new Promise((r) => setTimeout(r, 3000)); if (existsSync(join(cwd, c?.split(" ")[1] ?? "-"))) asked[at] += " | IT RAN before the person answered";
      const kind = !c?.startsWith("touch by-") ? "reject_once" : c === "touch by-always" ? "allow_always" : "allow_once";
      return { outcome: { outcome: "selected", optionId: (p.options.find((o) => o.kind === kind) ?? (kind === "allow_always" ? p.options[1] : p.options[0])).optionId } }; }
  });
  await wire.ask("initialize", client);
  const s = await wire.ask("session/new", { cwd, mcpServers: [], _meta: { claudeCode: { options: { settingSources: ["project", "local"], allowDangerouslySkipPermissions: false } } } });
  console.log("\nmodes now offered:", s.modes.availableModes.map((m) => m.id).join(" "));
  for (const [configId, value] of [["mode", "default"], ["model", "haiku"]]) await wire.ask("session/set_config_option", { sessionId: s.sessionId, configId, value });
  await wire.ask("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: prompt }] });
  child.stdin.end(); await new Promise((r) => setTimeout(r, 1000)); report("the protocol, version 1", cwd, asked);
}
process.exit(0);
