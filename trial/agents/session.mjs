// A session in Tab: one agent, its events, its queue, and stopping it.
import { randomUUID } from "node:crypto";
import * as procs from "./procs.mjs";

export const STOP_MS = 5000;
const PERSON = "person";
const within = (promise, ms, late) => { let t; return Promise.race([promise, new Promise((r) => (t = setTimeout(r, ms, late)))]).finally(() => clearTimeout(t)); };

export class Session {
  #events = []; #seq = 0; #base = new Set(); #idle = []; #asks = new Set(); #stopping; #starting; #last; #again = 0;

  constructor(kinds, { agent, name, cwd, title, native, id = randomUUID() }, changed) {
    if (!kinds[agent]) throw new Error(`no agent ${agent}`);
    Object.assign(this, { kinds, id, agent, name: name ?? agent, cwd, title, native, changed });
    this.state = "ended"; this.queue = []; this.stopped = false; this.tasks = new Map(); this.listeners = new Set();
    this.created = new Date().toISOString();
  }

  /** What Tab keeps on disk. The conversation stays with the agent. */
  record() { return { id: this.id, agent: this.agent, name: this.name, cwd: this.cwd, title: this.title, native: this.native, created: this.created }; }
  view() {
    return { ...this.record(), state: this.state, stopped: this.stopped, held: this.queue.some((q) => q.held), queue: this.queue, mode: this.mode, modes: this.modes ?? [], model: this.model, version: this.version,
      pid: this.driver?.pid, tasks: [...this.tasks.values()], asks: this.#asks.size, can: this.kinds[this.agent].can };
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
    }
  }

  start(how = {}) {
    if (this.driver) throw new Error("already running");
    return (this.#starting = this.#start(how)).finally(() => (this.#starting = undefined));
  }
  async #start({ mode, model, mcp }) {
    if (this.native && !this.#events.length) await this.kinds[this.agent].history?.(this.native, this.cwd, (e) => this.#put({ ...e, past: true }));
    this.#set("starting");
    const d = (this.driver = new this.kinds[this.agent]((e) => { if (this.driver === d) this.#on(e); }));
    try { await d.start({ cwd: this.cwd, resume: this.native, mode, model, mcp, id: this.id }); }
    catch (e) { this.notice(String(e.message ?? e), "error"); d.end?.(); this.driver = undefined; this.#set("ended"); throw e; }
    this.#last = { pid: d.pid, start: d.start, group: d.group };
    // What runs before the first message, such as MCP servers, belongs to the
    // agent. What comes later, it started for its work.
    this.#base = new Set(procs.under(await procs.table(), d).map((p) => p.pid + p.start));
    this.#set("idle");
    this.#next();
  }

  /** The programs the agent started for its work. */
  async programs() { return this.#last ? this.#own(await procs.table()) : []; }
  #own = (all) => procs.under(all, this.#last).filter((p) => !this.#base.has(p.pid + p.start));
  #all = (all) => [...(procs.same(all, this.#last) ? [all.get(this.#last.pid)] : []), ...procs.under(all, this.#last)];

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

  /** Interrupt first, then end the programs it started; after STOP_MS end the
   *  agent too. The session stays, and what waits in its queue is held. A
   *  second stop joins the first. `endProcess` ends the agent in any case. */
  stop({ endProcess = false } = {}) {
    if (this.#stopping) { this.#stopping.endProcess ||= endProcess; return this.#stopping.done; }
    const now = (this.#stopping = { endProcess });
    this.stopped = true;
    for (const q of this.queue) q.held = true;
    return (now.done = this.#stop(now).finally(() => { this.#stopping = undefined; this.changed(); }));
  }
  async #stop(now) {
    const from = Date.now(), d = this.driver;
    this.#put({ type: "stopping" });
    if (this.queue.length) this.#queued();
    if (!d && !this.#last) return { how: "not running", ms: 0, programs: [], left: [] };
    let how = d ? "interrupted" : "not running", troubles = [];
    if (this.#starting) { await within(this.#starting.catch(() => {}), STOP_MS); now.endProcess = true; }
    for (let round = 0; this.driver === d && d && !now.endProcess && ["working", "waiting"].includes(this.state); round++) {
      if (round === 3) { now.endProcess = true; break; }
      const idle = new Promise((r) => this.#idle.push(r));
      Promise.resolve().then(() => d.interrupt()).catch((e) => troubles.push(String(e.message ?? e)));
      if (!(await within(idle, Math.max(0, STOP_MS - (Date.now() - from)), false))) now.endProcess = true;
    }
    // Through the agent first: ending its task from outside wakes some agents.
    if (this.driver === d && !now.endProcess) await within(Promise.allSettled([...this.tasks.keys()].map((id) => d.stopTask?.(id))), 1000);
    let result = { hit: [], left: [] };
    try { if (this.#last) result = await procs.end(now.endProcess ? this.#all : this.#own); }
    catch (e) { troubles.push("The programs could not be listed: " + (e.message ?? e)); if (now.endProcess) d?.kill?.(); }
    if (now.endProcess && d) { how = "ended"; for (let i = 0; this.driver === d && i < 40; i++) await new Promise((r) => setTimeout(r, 50)); }
    // Ending a program can have started a turn while this was running.
    if (this.driver === d && d && ["working", "waiting"].includes(this.state) && !now.endProcess) { now.endProcess = true; return this.#stop(now); }
    const short = (p) => p.command.slice(0, 160);
    const report = { how, ms: Date.now() - from, programs: result.hit.filter((p) => p.pid !== this.#last?.pid).map(short), left: result.left.map(short), troubles };
    this.#put({ type: "stopped", ...report });
    return report;
  }

  /** End the session's process and all below it. It can be resumed. */
  async end() { if (this.driver) await this.stop({ endProcess: true }); }
}
