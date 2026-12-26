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
export const PREFIX = "local.tab-trial-guide.agent.";

/** Which helper, and for tests which private calls it has to do without. */
export const using = { helper: tool, ps: "/bin/ps", without: "" };
const call = (file, args) => new Promise((resolve, reject) => execFile(file, args, { maxBuffer: 1 << 26, env: { ...process.env, LC_ALL: "C", TABPROC_WITHOUT: using.without } }, (err, out) => (err ? reject(err) : resolve(out))));

/** Every process of this person: pid -> { pid, ppid, pgid, start, group, mark, command }.
 *  Without the helper `ps` answers: no groups, and starts to the second. */
export async function table() {
  const all = new Map();
  try {
    for (const line of (await call(using.helper, ["list"])).split("\n")) {
      const [pid, ppid, pgid, start, group, mark, ...command] = line.split("\t");
      if (command.length) all.set(+pid, { pid: +pid, ppid: +ppid, pgid: +pgid, start, group: +group, mark, command: command.join(" ") });
    }
  } catch {
    all.coarse = true;
    for (const line of (await call(using.ps, ["-U", String(process.getuid()), "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="])).split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
      if (m && !m[4].startsWith("Z")) all.set(+m[1], { pid: +m[1], ppid: +m[2], pgid: +m[3], start: String(Date.parse(m[5]) * 1000), group: 0, mark: "", command: m[6] });
    }
  }
  if (!all.has(process.pid)) throw new Error("the list of programs does not even hold Tab");
  return all;
}

/** The same process, and not another that was given its id. */
export const same = (all, p) => { const q = all.get(p.pid); return !!q && (q.start === p.start || (Math.abs(q.start - p.start) < 1e6 && (all.coarse || String(p.start).endsWith("000000")))); };
export const key = (p) => p.pid + ":" + p.start;

/** Everything below `top`, not `top` itself. */
export function descendants(all, top) {
  const kids = new Map(), out = [], walk = [top];
  for (const p of all.values()) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p);
  while (walk.length) for (const p of kids.get(walk.pop()) ?? []) { out.push(p); walk.push(p.pid); }
  return out;
}

/** Programs that others may be using, wherever they hang: terminal servers and
 *  virtual machines. They and what runs in them are never ended unasked. */
const SHARED = /^(tmux|screen|zellij|dtach|abduco|sshd|mosh-server|colima|limactl|lima|qemu-system-\S+|dockerd|containerd\S*|podman|vfkit|gvproxy)$/i;
const shared = (p) => SHARED.test(p.command.split(" ")[0].replace(/^-/, "").replace(/:$/, "").split("/").pop());

/** What an agent started, in two parts. `hanging` still hangs below it, or did
 *  at the first look `was`, and is its own. `detached` left it, or is shared, so
 *  somebody else may be using it: Tab names it and asks. What turns up after the
 *  first look, and not below a detached one, was started to get away from the
 *  stop, and counts as hanging. Without a coalition
 *  Tab cannot see what detached, and `blind` says so. */
export function started(all, agent, was) {
  const alive = same(all, agent), blind = mac && (!agent.group || !!all.coarse);
  const hanging = new Map(), add = (p) => { if (p.pid !== agent.pid) hanging.set(p.pid, p); };
  if (alive) descendants(all, agent.pid).forEach(add);
  for (const p of was?.hanging ?? []) if (same(all, p)) { add(all.get(p.pid)); descendants(all, p.pid).forEach(add); }
  for (const p of [...hanging.values()]) if (shared(p)) { hanging.delete(p.pid); for (const q of descendants(all, p.pid)) hanging.delete(q.pid); }
  const group = blind ? (alive ? descendants(all, agent.pid) : []) : mac ? [...all.values()].filter((p) => p.group === agent.group && p.pid !== agent.pid) : [...hanging.values()];
  if (was && !blind) {
    const apart = new Set(was.detached.map(key));
    for (const p of was.detached) if (same(all, p)) for (const q of descendants(all, p.pid)) apart.add(key(q));
    for (const p of group) if (!hanging.has(p.pid) && !apart.has(key(p)) && !shared(p)) hanging.set(p.pid, p);
  }
  return { alive, blind, hanging: [...hanging.values()], detached: group.filter((p) => !hanging.has(p.pid)) };
}

/** Signals exactly these processes. The helper compares the start time again
 *  as it delivers; without it Tab looks itself, right before. */
async function signal(sig, procs) {
  if (!procs.length) return;
  try { await call(using.helper, ["signal", String(sig), ...procs.flatMap((p) => [String(p.pid), p.start])]); if (!procs.some((p) => p.start.endsWith("000000"))) return; }
  catch {}
  const all = await table();
  for (const p of procs) if (p.pid > 1 && p.pid !== process.pid && same(all, p)) try { process.kill(p.pid, sig); } catch {}
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** End what `find` returns, again until it returns nothing: a program may start
 *  another while it is being ended. Ask first; after `grace` ms freeze them
 *  all, so that none can start more, and kill. Returns what it signalled. The
 *  caller looks again for what is left. */
export async function end(find, grace = 1000) {
  const hit = new Map(), look = async () => { const l = find(await table()); for (const p of l) hit.set(p.pid, p); return l; };
  let left = await look();
  await signal(15, left);
  const asked = new Set(left.map((p) => p.pid));
  for (const until = Date.now() + grace; left.length && Date.now() < until; ) {
    await pause(50);
    left = await look();
    const fresh = left.filter((p) => !asked.has(p.pid));
    await signal(15, fresh);
    for (const p of fresh) asked.add(p.pid);
  }
  for (let round = 0; left.length && round < 20; round++) {
    for (let n = -1; n !== left.length; ) { n = left.length; await signal(STOP, left); left = await look(); }
    await signal(9, left);
    await pause(20);
    left = await look();
  }
  return [...hit.values()];
}

/** A coalition's number is used once between two starts of the machine, so a
 *  note about one holds only until the next start. */
export const boot = () => (mac ? execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).trim() : "");
export { jobs };

const xml = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

/** Start an agent. On macOS as a job of its own, so that all it starts carries
 *  the job's coalition. Where that cannot be had, as a plain child, and then
 *  programs that detach cannot be seen: `blind`. */
export function launch({ command, args, cwd, env, id }) {
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  // A socket's path has room for about 100 characters, so it is not in the worktree.
  const label = `${PREFIX}${id}.${randomBytes(4).toString("hex")}`, plist = join(jobs, label + ".plist"), note = join(jobs, label + ".json");
  const folder = `/tmp/tab-trial-${process.getuid()}-${randomBytes(8).toString("hex")}`, sock = join(folder, "s"), own = { ...env, TAB_AGENT_MARK: id };
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false, exitCode: null, signalCode: null, label });
  let ended = false, plainly = false, listener;
  const tidy = () => { listener?.close(); rmSync(plist, { force: true }); rmSync(folder, { recursive: true, force: true }); };
  const gone = () => {
    if (ended) return;
    ended = true; tidy();
    if (mac && !plainly) execFile("/bin/launchctl", ["bootout", `gui/${process.getuid()}/${label}`], () => {});
    // The note stays while something the agent started still runs.
    table().then((all) => { const s = started(all, child); if (!child.pid || (!s.blind && !s.hanging.length && !s.detached.length) || plainly) rmSync(note, { force: true }); }).catch(() => {});
    child.exitCode = 0; child.stdout.end(); child.stderr.end();
    child.emit("exit", 0, null); child.emit("close", 0, null);
  };
  /** The last resort needs neither the helper nor a list. */
  child.kill = (sig = "SIGTERM") => { if (ended || !child.pid) return false; child.killed = true; try { process.kill(child.pid, sig); return true; } catch { return false; } };
  const watch = async () => {
    try { await call(using.helper, ["wait", String(child.pid), child.start]); return gone(); } catch {}
    for (;;) { await pause(200); try { if (!same(await table(), child)) return gone(); } catch {} }
  };
  const plain = async () => {
    if (plainly || child.pid || ended) return;
    plainly = true; tidy();
    const p = spawn(command, args, { cwd, env: own, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    p.on("error", (e) => { child.stderr.write(String(e.message)); gone(); });
    p.on("exit", gone);
    p.stdin.on("error", () => {});
    child.stdin.pipe(p.stdin); p.stdout.pipe(child.stdout, { end: false }); p.stderr.pipe(child.stderr, { end: false });
    if (!p.pid) return;
    Object.assign(child, { pid: p.pid, start: (await table().catch(() => undefined))?.get(p.pid)?.start ?? "0", group: 0, blind: true });
    child.emit("spawn");
  };
  child.ready = new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("exit", () => reject(new Error("the agent did not start"))); });
  child.ready.catch(() => {});
  (async () => {
    const all = await table().catch(() => undefined);
    if (!all || all.coarse || (mac && !all.get(process.pid).group)) return plain();
    mkdirSync(folder, { mode: 0o700 });
    listener = createServer((conn) => {
      conn.on("error", () => {});
      conn.once("data", async (first) => {
        conn.pause();
        const line = String(first), pid = parseInt(line.slice(1));
        if (line[0] === "E") { child.stderr.write(line.slice(line.indexOf("\n") + 1)); conn.pipe(child.stderr, { end: false }); return; }
        const all = await table(), me = all.get(pid);
        if (!me) return gone();
        // The number has to be the agent's alone. If Tab or anything else has
        // it too, a stop would reach that, so Tab does without it.
        const alone = mac && me.group && ![...all.values()].some((p) => p.group === me.group && p.pid !== pid);
        Object.assign(child, { pid, start: me.start, group: alone ? me.group : 0, blind: mac && !alone });
        if (alone) writeFileSync(note, JSON.stringify({ label, id, pid, start: me.start, group: me.group, boot: boot() }), { mode: 0o600 });
        const blob = Buffer.from([cwd, String(args.length + 1), command, ...args, ...Object.entries(own).map(([k, v]) => `${k}=${v}`)].map((s) => s + "\0").join(""));
        const size = Buffer.alloc(4);
        size.writeUInt32LE(blob.length);
        conn.write(size); conn.write(blob);
        child.stdin.pipe(conn); conn.pipe(child.stdout, { end: false });
        tidy();   // nobody else can connect
        watch();
        child.emit("spawn");
      });
    });
    listener.listen(sock, () => {
      if (!mac) return void spawn(tool, ["relay", sock], { detached: true, stdio: "ignore" }).on("exit", gone);
      writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${[tool, "relay", sock].map((s) => `<string>${xml(s)}</string>`).join("")}</array><key>RunAtLoad</key><true/><key>ProcessType</key><string>Interactive</string><key>AbandonProcessGroup</key><true/></dict></plist>`, { mode: 0o600 });
      execFile("/bin/launchctl", ["bootstrap", `gui/${process.getuid()}`, plist], (e) => { if (e) plain(); });
    });
  })().catch((e) => { child.stderr.write(String(e.message)); gone(); });
  return child;
}
