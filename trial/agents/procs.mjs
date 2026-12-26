// Processes: what runs under an agent, and how to end it.
import { execFile } from "node:child_process";

/** Every process of the machine: pid -> { pid, ppid, pgid, start, command }. */
export function table() {
  return new Promise((resolve, reject) => {
    execFile("/bin/ps", ["-axo", "pid=,ppid=,pgid=,lstart=,command="], { maxBuffer: 1 << 25, env: { LC_ALL: "C" } }, (err, out) => {
      if (err) return reject(err);
      const all = new Map();
      for (const line of out.split("\n")) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
        if (m) all.set(+m[1], { pid: +m[1], ppid: +m[2], pgid: +m[3], start: m[4], command: m[5] });
      }
      resolve(all);
    });
  });
}

/** Everything below `root`, not `root` itself. */
export function descendants(all, root) {
  const kids = new Map();
  for (const p of all.values()) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p);
  const out = [], walk = [root];
  while (walk.length) for (const p of kids.get(walk.pop()) ?? []) { out.push(p); walk.push(p.pid); }
  return out;
}

/** Still the same process, and not another that was given its id. */
export const same = (all, p) => all.get(p.pid)?.start === p.start;

/** SIGTERM, then SIGKILL after `grace` ms for what is left. Checks the start
 *  time each time, so a reused id is never hit. Returns those it signalled. */
export async function end(procs, grace = 1000) {
  const send = async (signal) => {
    const all = await table();
    const alive = procs.filter((p) => same(all, p));
    for (const p of alive) try { process.kill(p.pid, signal); } catch {}
    return alive;
  };
  const hit = await send("SIGTERM");
  const until = Date.now() + grace;
  while (hit.length && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    const all = await table();
    if (!procs.some((p) => same(all, p))) return hit;
  }
  if (hit.length) await send("SIGKILL");
  return hit;
}
