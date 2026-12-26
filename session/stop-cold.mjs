// `tab agent stop --all` when Tab's server does not answer, or was killed. Each
// agent left a note with its job's coalition, so that its programs are found
// even when the agent itself has gone. macOS only.
//   node stop-cold.mjs [ID] [--detached]   the last also ends what detached
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { boot, end, jobs, started, table } from "./agents/procs.mjs";
const args = process.argv.slice(2), every = args.includes("--detached"), only = args.find((a) => !a.startsWith("--")), now = boot(), own = (await table()).get(process.pid)?.group;
let n = 0, bad = false;
for (const file of existsSync(jobs) ? readdirSync(jobs).filter((f) => f.endsWith(".json")) : []) {
  const a = JSON.parse(readFileSync(join(jobs, file), "utf8"));
  if (only && a.id !== only) continue;
  if (a.boot === now && a.group && a.group !== own) {
    const was = started(await table(), a);
    const find = (all) => { const s = started(all, a, was); return [...(s.alive ? [all.get(a.pid)] : []), ...s.hanging, ...(every ? s.detached : [])]; };
    const hit = await end(find), all = await table(), left = find(all), s = started(all, a, was);
    if (s.blind) { console.log(`${a.id}: Tab cannot see what detached from it`); bad = true; }
    console.log(`${a.id}: ended ${hit.length}${left.length ? `, STILL RUNNING: ${left.map((p) => p.command).join("; ")}` : ""}${s.detached.length ? `, detached and left running: ${s.detached.map((p) => `${p.pid} ${p.command}`).join("; ")}. End them with --detached` : ""}`); n++;
    bad ||= left.length > 0;
    try { execFileSync("/bin/launchctl", ["bootout", `gui/${process.getuid()}/${a.label}`], { stdio: "ignore" }); } catch {}
    if (left.length || s.detached.length || s.blind) continue;
  }
  rmSync(join(jobs, file), { force: true }); rmSync(join(jobs, a.label + ".plist"), { force: true });
}
if (!n) console.log("no agent that Tab started is running");
process.exitCode = bad ? 1 : 0;
