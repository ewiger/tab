// `tab agent stop --all` when Tab's server does not answer, or was killed. Each
// agent left a note with its job's coalition, so that its programs are found
// even when the agent itself has gone. macOS only.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { boot, end, jobs, table, under } from "./agents/procs.mjs";
const only = process.argv[2], now = boot(), own = (await table()).get(process.pid)?.group;
let n = 0;
for (const file of existsSync(jobs) ? readdirSync(jobs).filter((f) => f.endsWith(".json")) : []) {
  const a = JSON.parse(readFileSync(join(jobs, file), "utf8"));
  if (only && a.id !== only) continue;
  if (a.boot === now && a.group && a.group !== own) {
    const { hit, left } = await end((all) => [...(all.get(a.pid)?.start === a.start ? [all.get(a.pid)] : []), ...under(all, a)]);
    console.log(`${a.id}: ended ${hit.length}, left ${left.length}`); n++;
    try { execFileSync("/bin/launchctl", ["bootout", `gui/${process.getuid()}/${a.label}`], { stdio: "ignore" }); } catch {}
    if (left.length) continue;
  }
  rmSync(join(jobs, file), { force: true }); rmSync(join(jobs, a.label + ".plist"), { force: true });
}
if (!n) console.log("no agent of this trial is running");
