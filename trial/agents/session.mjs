// A session in Tab: one agent, its events, its queue, and stopping it.
import { randomUUID } from "node:crypto";
import * as procs from "./procs.mjs";

export const STOP_MS = 5000;
const PERSON = "person";
const short = (p) => ({ pid: p.pid, start: p.start, command: p.command.slice(0, 160) });
const within = (promise, ms, late) => { let t; return Promise.race([promise, new Promise((r) => (t = setTimeout(r, ms, late)))]).finally(() => clearTimeout(t)); };

export class Session {
  #events = []; #seq = 0; #base = new Set(); #idle = []; #asks = new Set(); #stopping; #starting; #abort = false; #read = false; #last; #again = 0;

  constructor(kinds, { agent, name, cwd, title, native, id = randomUUID() }, changed) {
    if (!kinds[agent]) throw new Error(`no agent ${agent}`);
    Object.assign(this, { kinds, id, agent, name: name ?? agent, cwd, title, native, changed });
    this.state = "ended"; this.queue = []; this.stopped = false; this.tasks = new Map(); this.detached = []; this.listeners = new Set();
    this.created = new Date().toISOString();
  }

  /** What Tab keeps on disk. The conversation stays with the agent. */
  record() { return { id: this.id, agent: this.agent, name: this.name, cwd: this.cwd, title: this.title, native: this.native, created: this.created }; }
  view() {
    return { ...this.record(), state: this.state, stopped: this.stopped, held: this.queue.some((q) => q.held), queue: this.queue, mode: this.mode, modes: this.modes ?? [], model: this.model, version: this.version,
      pid: this.driver?.pid, tasks: [...this.tasks.values()], asks: this.#asks.size, detached: this.detached, blind: this.driver?.blind, can: this.kinds[this.agent].can };
  }
  since(seq = 0) { return this.#events.filter((e) => e.seq > seq); }
  lastText() { const own = this.#events.filter((e) => e.type === "text" && e.role === "agent" && !e.parent), id = own.at(-1)?.id; return own.filter((e) => e.id === id).map((e) => e.delta).join(""); }

  #put(e) {
    e = { seq: ++this.#seq, at: Date.now(), ...e };
    this.#events.push(e);
    for (const l of this.listeners) l(e);
  }
  #set(state) { if (this.state !== state) { this.state = state; this.#put({ type: "state", state }); this.changed(); } }
  notice(text, level = "info") { this.#put({ type: "notice", level, text }); }

  #on(e) {
    if (e.type === "raw" || e.type === "log") return;
    // The adapter can report the same end twice.
    if (e.type === "turn" && this.state === "idle") return;
    if (e.type === "about") {
      for (const k of ["native", "model", "mode", "modes", "version", "tools"]) if (e[k]) this[k] = e[k];
      this.changed();
    }
    if (e.type === "task") e.status === "running" ? this.tasks.set(e.id, { ...this.tasks.get(e.id), ...e }) : this.tasks.delete(e.id);
    if (e.type === "ask") this.#asks.add(e.id);
    if (e.type === "asked") this.#asks.delete(e.id);
    this.#put(e);
    // An agent can go on by itself, such as when a background program ends.
    // Once stopped, it stays stopped until the person sends something.
    if (this.state === "idle" && !e.past && (e.type === "text" || e.type === "ask" || (e.type === "tool" && e.status === "running"))) {
      this.#set("working");
      if (this.stopped && !this.#stopping) {
        this.notice("The agent went on by itself after it was stopped. Tab stopped it again.");
        this.stop({ endProcess: ++this.#again >= 3 }).catch(() => {});
      }
    }
    if (e.type === "ask") this.#set("waiting");
    if (e.type === "asked" && this.state === "waiting" && !this.#asks.size) this.#set("working");
    if (e.type === "turn") {
      this.#set("idle");
      for (const done of this.#idle.splice(0)) done(true);
      this.#next();
    }
    if (e.type === "exit") {
      for (const done of this.#idle.splice(0)) done(true);
      this.driver = undefined; this.tasks.clear(); this.#asks.clear();
      for (const q of this.queue) q.held = true;
      this.#set("ended");
      if (!this.#stopping) this.#leftBehind().catch(() => {});
    }
  }

  /** Whether a stop has anything to look at: it runs, it starts, or it ran. */
  get known() { return !!(this.driver || this.#starting || this.#last); }
  /** An agent that crashed can leave programs. Say so. */
  async #leftBehind() {
    const { hanging, detached } = procs.started(await procs.table(), this.#last);
    this.detached = [...hanging, ...detached].map(short);
    if (this.detached.length) this.notice(`The agent's process ended by itself, and ${this.detached.length} program(s) it started still run: ${this.detached.map((p) => p.command).join("; ")}`, "warn");
    this.changed();
  }

  start(how = {}) {
    if (this.driver || this.#starting) throw new Error("already running");
    return (this.#starting = this.#start(how)).finally(() => (this.#starting = undefined));
  }
  async #start({ mode, model, mcp }) {
    this.#abort = false;
    this.#set("starting");
    if (this.native && !this.#read && !this.#events.some((e) => e.type === "turn")) await this.kinds[this.agent].history?.(this.native, this.cwd, (e) => this.#put({ ...e, past: true }));
    this.#read = true;
    // Stopped while its history was read: it does not start at all.
    if (this.#abort) return this.#set("ended");
    const d = (this.driver = new this.kinds[this.agent]((e) => { if (this.driver === d) this.#on(e); }));
    try { await d.start({ cwd: this.cwd, resume: this.native, mode, model, mcp, id: this.id }); }
    catch (e) { this.notice(String(e.message ?? e), "error"); d.end?.(); this.driver = undefined; this.#set("ended"); throw e; }
    this.#last = { pid: d.pid, start: d.start, group: d.group };
    if (d.blind ??= !!d.child?.blind) this.notice("Tab cannot see programs that detach from this agent, so a stop does not cover them.", "warn");
    // What runs before the first message, such as MCP servers, belongs to the
    // agent. What comes later, it started for its work.
    const { hanging, detached } = procs.started(await procs.table(), this.#last);
    this.#base = new Set([...hanging, ...detached].map((p) => p.pid));
    if (this.#abort) return;
    this.#set("idle");
    this.#next();
  }

  /** The programs the agent started for its work, and still runs. */
  async programs() { if (!this.#last) return []; const s = this.#own(await procs.table()); return [...s.hanging, ...s.detached]; }
  #own(all, was) { const s = procs.started(all, this.#last, was), work = (l) => l.filter((p) => !this.#base.has(p.pid)); return { ...s, hanging: work(s.hanging), detached: work(s.detached) }; }

  /** While the agent works, Tab keeps the message and not the agent, so that
   *  stopping holds it back. Only the person's own words, sent after the stop,
   *  start a stopped agent again. */
  say(text, { from = PERSON, words, spoken = false, toRole = false } = {}) {
    if (from === PERSON) this.title ??= text.slice(0, 60);
    const held = !!this.#stopping || (this.stopped && from !== PERSON) || !this.driver;
    const q = { id: randomUUID(), text, from, words, spoken, toRole, held, at: Date.now() };
    if (!held && this.stopped) { this.stopped = false; this.#again = 0; }
    this.queue.push(q);
    this.#queued();
    this.#next();
    return { held, waits: this.queue.includes(q), id: q.id };
  }
  drop(id) { this.queue = this.queue.filter((q) => q.id !== id); this.#queued(); }
  release(id) {
    if (this.#stopping || !this.driver) return;
    this.stopped = false; this.#again = 0;
    for (const q of this.queue) if (!id || q.id === id) q.held = false;
    this.#queued(); this.#next();
  }
  /** Takes away what was said to the orchestrator and not yet sent. */
  takeRole() { const out = this.queue.filter((q) => q.toRole); this.queue = this.queue.filter((q) => !q.toRole); if (out.length) this.#queued(); return out; }
  #queued() { this.#put({ type: "queue", queue: [...this.queue] }); this.changed(); }
  #next() {
    if (this.#stopping || this.stopped || this.state !== "idle") return;
    const q = this.queue.find((q) => !q.held);
    if (!q) return;
    this.queue.splice(this.queue.indexOf(q), 1);
    this.#queued();
    const text = this.note ? `${this.note}\n\n${q.text}` : q.text;
    this.note = undefined;
    this.#put({ type: "user", text, from: q.from, words: q.words, spoken: q.spoken });
    this.turnFrom = q.from;
    this.#set("working");
    this.driver.send(text, q.from, q.words);
  }

  /** Only the server's person route calls this. */
  answer(id, a) { return !this.#stopping && !this.stopped && this.#asks.has(id) ? this.driver?.answer(id, a) ?? false : false; }

  /** Interrupt first, then end the programs that hang below it; after STOP_MS
   *  end the agent too. The session stays, and what waits in its queue is held.
   *  What detached is named and left. A second stop joins the first.
   *  `endProcess` ends the agent in any case. */
  stop({ endProcess = false } = {}) {
    if (this.#stopping) { this.#stopping.endProcess ||= endProcess; return this.#stopping.done; }
    const now = (this.#stopping = { endProcess, from: Date.now(), troubles: [], hit: new Map() });
    this.stopped = true;
    if (this.#starting) this.#abort = true;
    for (const q of this.queue) q.held = true;
    return (now.done = this.#stop(now).finally(() => { this.#stopping = undefined; this.changed(); }));
  }
  async #stop(now) {
    this.#put({ type: "stopping" });
    if (this.queue.length) this.#queued();
    const ran = !!(this.driver || this.#starting);
    if (this.#starting) { await within(this.#starting.catch(() => {}), STOP_MS); now.endProcess = true; }
    const d = this.driver, busy = () => this.driver === d && ["working", "waiting"].includes(this.state);
    let turn = 0;
    // What hangs below the agent now is its own, also when its parent goes
    // first. The look takes some milliseconds, and the interrupt waits for it a
    // tenth of a second and no longer, whatever becomes of it.
    const look = this.#last ? procs.table().then((all) => (now.was = this.#own(all))).catch(() => {}) : undefined;
    await within(look, 100);
    if (d && !now.endProcess && busy()) await this.#interrupt(d, now);
    await look;
    for (;;) {
      // Through the agent first: ending its task from outside wakes some agents.
      if (this.driver === d && d && !now.endProcess) await within(Promise.allSettled([...this.tasks.keys()].map((id) => d.stopTask?.(id))), 1000);
      if (this.#last) try {
        const hit = await procs.end((all) => { const s = now.endProcess ? procs.started(all, this.#last, now.was) : this.#own(all, now.was); return [...(now.endProcess && s.alive ? [all.get(this.#last.pid)] : []), ...s.hanging]; });
        for (const p of hit) now.hit.set(p.pid, p);
      } catch (e) { now.troubles.push(`Tab could not list the programs: ${e.message ?? e}`); if (now.endProcess) d?.kill?.("SIGKILL"); }
      if (now.endProcess) for (let i = 0; d && this.driver === d && i < 20; i++) await new Promise((r) => setTimeout(r, 50));
      // Ending a program can have started a turn while this was running.
      if (!busy() || turn++ === 3) break;
      if (now.endProcess) d.kill?.("SIGKILL"); else if (turn === 3) now.endProcess = true; else await this.#interrupt(d, now);
    }
    // Only what Tab sees now counts, not what it asked for.
    let left = [], checked = !this.#last, running = !!this.driver && this.driver === d, blind = false;
    if (this.#last) try {
      const s = now.endProcess ? procs.started(await procs.table(), this.#last, now.was) : this.#own(await procs.table(), now.was);
      checked = true; left = s.hanging; blind = s.blind; running = s.alive; this.detached = s.detached.map(short);
    } catch (e) { now.troubles.push(`Tab could not check what still runs: ${e.message ?? e}`); }
    const bad = running && (now.endProcess || busy());
    const how = !ran && !now.hit.size ? "not running" : bad ? "still running" : running ? "interrupted" : "ended";
    const report = { ok: checked && !bad && !left.length, how, ms: Date.now() - now.from, checked, blind, programs: [...now.hit.values()].filter((p) => p.pid !== this.#last?.pid).map((p) => p.command.slice(0, 160)),
      left: left.map((p) => p.command.slice(0, 160)), detached: this.detached, troubles: now.troubles };
    this.#put({ type: "stopped", ...report });
    return report;
  }
  async #interrupt(d, now) {
    const idle = new Promise((r) => this.#idle.push(r));
    try { Promise.resolve(d.interrupt()).catch((e) => now.troubles.push(String(e.message ?? e))); } catch (e) { now.troubles.push(String(e.message ?? e)); }
    if (!(await within(idle, Math.max(0, STOP_MS - (Date.now() - now.from)), false))) now.endProcess = true;
  }

  /** The person confirmed ending exactly these detached programs, as shown. */
  async endDetached(shown) {
    const mine = this.detached.filter((p) => shown.some((q) => q.pid === p.pid && q.start === p.start));
    if (!mine.length || mine.length !== shown.length) throw new Error("these are not the programs that were shown");
    await procs.end((all) => mine.filter((p) => procs.same(all, p)).map((p) => all.get(p.pid)));
    const all = await procs.table(), s = this.#own(all), still = mine.filter((p) => procs.same(all, p));
    this.detached = [...s.hanging, ...s.detached].filter((p) => still.some((q) => q.pid === p.pid) || s.detached.includes(p)).map(short);
    this.#put({ type: "notice", level: still.length ? "error" : "info", text: still.length ? `Still running: ${still.map((p) => p.command).join("; ")}` : `Ended, as you confirmed: ${mine.map((p) => p.command).join("; ")}` });
    this.changed();
    return { ok: !still.length, still: still.map((p) => p.command) };
  }

  /** End the session's process and all below it. It can be resumed. */
  async end() { if (this.driver || this.#starting) await this.stop({ endProcess: true }); }
}
