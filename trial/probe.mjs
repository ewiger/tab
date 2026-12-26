// What each agent says it can do: starts it, opens a session, sends no message.
import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { commands, once } from "./agents/acp.mjs";
for (const [id, [title, command, args]] of Object.entries(commands)) {
  if (process.argv[2] && process.argv[2] !== id) continue;
  const cwd = mkdtempSync(join(tmpdir(), "tab-probe-"));
  const updates = [];
  try {
    const r = await Promise.race([once(command, args, cwd, async (wire, about) => {
      let s; try { s = await wire.ask("session/new", { cwd, mcpServers: [] }); } catch (e) { s = { error: e.message }; }
      await new Promise((r) => setTimeout(r, 2500));
      return { about, s };
    }, (u) => updates.push(u.sessionUpdate)), new Promise((_, no) => setTimeout(no, 40000, new Error("no answer in 40 s")))]);
    console.log(`\n== ${title}`); console.log(JSON.stringify(r.about, null, 1));
    console.log("session:", JSON.stringify(r.s.error ?? { modes: r.s.modes, options: r.s.configOptions?.map((o) => ({ id: o.id, category: o.category, now: o.currentValue, values: o.options?.flatMap((x) => x.options ?? x).map((x) => x.value) })) }));
    console.log("updates:", updates.join(", "));
  } catch (e) { console.log(`\n== ${title}: ${e.message}`); }
}
setTimeout(() => process.exit(0), 3000);
