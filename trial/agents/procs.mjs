// Processes: starting an agent so that all it starts can be found again, and
// ending exactly that.
import { execFile, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tool = join(root, "native/tabproc"), jobs = join(process.env.TRIAL_RUN ?? join(root, ".run"), "jobs");
const mac = process.platform === "darwin", STOP = mac ? 17 : 19;
export const PREFIX = "local.tab-trial.agent.";

const call = (file, args) => new Promise((resolve, reject) => execFile(file, args, { maxBuffer: 1 << 26 }, (err, out) => (err ? reject(err) : resolve(out))));

/** Every process of this person: pid -> { pid, ppid, pgid, start, group, mark, command }. */
export async function table() {
  const all = new Map();
  for (const line of (await call(tool, ["list"])).split("\n")) {
    const [pid, ppid, pgid, start, group, mark, ...command] = line.split("\t");
    if (command.length) all.set(+pid, { pid: +pid, ppid: +ppid, pgid: +pgid, start, group: +group, mark, command: command.join(" ") });
  }
  return all;
}

/** Everything below `top`, not `top` itself. */
export function descendants(all, top) {
  const kids = new Map(), out = [], walk = [top];
  for (const p of all.values()) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p);
  while (walk.length) for (const p of kids.get(walk.pop()) ?? []) { out.push(p); walk.push(p.pid); }
  return out;
}

/** What an agent started. macOS: all that carries its job's coalition, which
 *  no fork and no new session leaves. Linux: all below the relay. */
export function under(all, { pid, group }) {
  if (!mac) return descendants(all, pid);
  return group ? [...all.values()].filter((p) => p.group === group && p.pid !== pid) : [];
}

export const same = (all, p) => all.get(p.pid)?.start === p.start;

/** The helper compares the start time again as it delivers the signal. */
const signal = (sig, procs) => (procs.length ? call(tool, ["signal", String(sig), ...procs.flatMap((p) => [String(p.pid), p.start])]) : "");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (p) => p.pid + ":" + p.start;

/** End what `find` returns, again until it returns nothing: a program may start
 *  another while it is being ended. Ask first; after `grace` ms freeze them
 *  all, so that none can start more, and kill. Returns what it signalled, and
 *  what is still there. */
export async function end(find, grace = 1000) {
  const hit = new Map(), look = async () => { const l = find(await table()); for (const p of l) hit.set(key(p), p); return l; };
  let left = await look();
  await signal(15, left);
  const asked = new Set(left.map(key));
  for (const until = Date.now() + grace; left.length && Date.now() < until; ) {
    await pause(50);
    left = await look();
    const fresh = left.filter((p) => !asked.has(key(p)));
    await signal(15, fresh);
    for (const p of fresh) asked.add(key(p));
  }
  for (let round = 0; left.length && round < 20; round++) {
    for (let n = -1; n !== left.length; ) { n = left.length; await signal(STOP, left); left = await look(); }
    await signal(9, left);
    await pause(20);
    left = await look();
  }
  return { hit: [...hit.values()], left };
}

/** A coalition's number is used once between two starts of the machine, so a
 *  note about one holds only until the next start. */
export const boot = () => (mac ? execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).trim() : "");
export { jobs };

const xml = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

/** Start an agent as a job of its own. What comes back looks like a child process. */
export function launch({ command, args, cwd, env, id }) {
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  // A socket's path has room for about 100 characters, so it is not in the worktree.
  const label = `${PREFIX}${id}.${randomBytes(4).toString("hex")}`, plist = join(jobs, label + ".plist"), note = join(jobs, label + ".json");
  const folder = `/tmp/tab-trial-${process.getuid()}-${randomBytes(8).toString("hex")}`, sock = join(folder, "s");
  mkdirSync(folder, { mode: 0o700 });
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false, exitCode: null, signalCode: null, label });
  let ended = false;
  const gone = () => {
    if (ended) return;
    ended = true;
    listener.close(); rmSync(plist, { force: true }); rmSync(folder, { recursive: true, force: true });
    if (mac) execFile("/bin/launchctl", ["bootout", `gui/${process.getuid()}/${label}`], () => {});
    // The note stays while something the agent started still runs.
    table().then((all) => { if (!child.group || !under(all, child).length) rmSync(note, { force: true }); }).catch(() => {});
    child.exitCode = 0; child.stdout.end(); child.stderr.end();
    child.emit("exit", 0, null); child.emit("close", 0, null);
  };
  child.kill = (sig = "SIGTERM") => {
    if (ended || !child.pid) return false;
    child.killed = true;
    Promise.resolve(signal({ SIGTERM: 15, SIGINT: 2, SIGKILL: 9 }[sig] ?? 15, [child])).catch(() => {});
    return true;
  };
  const listener = createServer((conn) => {
    conn.on("error", () => {});
    conn.once("data", async (first) => {
      conn.pause();
      const line = String(first), pid = parseInt(line.slice(1));
      if (line[0] === "E") { child.stderr.write(line.slice(line.indexOf("\n") + 1)); conn.pipe(child.stderr, { end: false }); return; }
      const all = await table(), me = all.get(pid);
      // A job without a coalition of its own would share Tab's, and a stop
      // would reach Tab and what else runs beside it. So such an agent never starts.
      if (!me || (mac && (!me.group || me.group === all.get(process.pid)?.group))) { conn.destroy(); return gone(); }
      Object.assign(child, { pid, start: me.start, group: me.group });
      if (mac) writeFileSync(note, JSON.stringify({ label, id, pid, start: me.start, group: me.group, boot: boot() }), { mode: 0o600 });
      const blob = Buffer.from([cwd, String(args.length + 1), command, ...args, ...Object.entries({ ...env, TAB_AGENT_MARK: id }).map(([k, v]) => `${k}=${v}`)].map((s) => s + "\0").join(""));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(blob.length);
      conn.write(size); conn.write(blob);
      child.stdin.pipe(conn); conn.pipe(child.stdout, { end: false });
      execFile(tool, ["wait", String(pid), me.start], gone);
      listener.close(); rmSync(folder, { recursive: true, force: true });   // nobody else can connect
      child.emit("spawn");
    });
  });
  child.ready = new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("exit", () => reject(new Error("the agent did not start"))); });
  child.ready.catch(() => {});
  listener.listen(sock, () => {
    if (!mac) return void spawn(tool, ["relay", sock], { detached: true, stdio: "ignore" }).on("exit", gone);
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${[tool, "relay", sock].map((s) => `<string>${xml(s)}</string>`).join("")}</array><key>RunAtLoad</key><true/><key>ProcessType</key><string>Interactive</string><key>AbandonProcessGroup</key><true/></dict></plist>`, { mode: 0o600 });
    execFile("/bin/launchctl", ["bootstrap", `gui/${process.getuid()}`, plist], (e) => { if (e) { child.stderr.write(String(e.message)); gone(); } });
  });
  return child;
}
