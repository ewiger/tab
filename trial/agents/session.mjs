// A session in Tab: one agent, its events, its queue, and stopping it.
import { randomUUID } from "node:crypto";
import * as procs from "./procs.mjs";

export const STOP_MS = 5000;

export class Session {
  #events = []; #seq = 0; #watch; #seen = new Map(); #base = new Set(); #idle = []; #quietUntil = 0;

  constructor(kinds, { agent, cwd, title, native, id = randomUUID() }, changed) {
    if (!kinds[agent]) throw new Error(`no agent ${agent}`);
    Object.assign(this, { kinds, id, agent, cwd, title, native, changed });
    this.state = "ended"; this.queue = []; this.held = false; this.tasks = new Map(); this.listeners = new Set();
    this.created = new Date().toISOString();
  }

  /** What Tab keeps on disk. The conversation stays with the agent. */
  record() { return { id: this.id, agent: this.agent, cwd: this.cwd, title: this.title, native: this.native, created: this.created }; }
  view() {
    return { ...this.record(), state: this.state, held: this.held, queue: this.queue, mode: this.mode, modes: this.modes ?? [], model: this.model, version: this.version,
      pid: this.driver?.pid, tasks: [...this.tasks.values()], can: this.kinds[this.agent].can };
  }
  since(seq = 0) { return this.#events.filter((e) => e.seq > seq); }

  #put(e) {
    e = { seq: ++this.#seq, at: Date.now(), ...e };
    this.#events.push(e);
    for (const l of this.listeners) l(e);
  }
  #set(state) { if (this.state !== state) { this.state = state; this.#put({ type: "state", state }); this.changed(); } }

  #on(e) {
    if (e.type === "raw" || e.type === "log") return;
    if (e.type === "about") {
      for (const k of ["native", "model", "mode", "modes", "version"]) if (e[k]) this[k] = e[k];
      this.changed();
    }
    if (e.type === "task") e.status === "running" ? this.tasks.set(e.id, { ...this.tasks.get(e.id), ...e }) : this.tasks.delete(e.id);
    this.#put(e);
    // An agent can go on by itself, such as when a background program ends.
    if (this.state === "idle" && !e.past && (e.type === "text" || (e.type === "tool" && e.status === "running"))) {
      this.byItself = true;
      this.#set("working");
      // Stopped means stopped: a turn the stop itself caused is interrupted too.
      if (Date.now() < this.#quietUntil) {
        this.#put({ type: "notice", level: "info", text: "The agent went on by itself after the stop, and was interrupted again." });
        Promise.resolve(this.driver?.interrupt()).catch(() => {});
      }
    }
    if (e.type === "ask") this.#set("waiting");
    if (e.type === "asked" && this.state === "waiting") this.#set("working");
    if (e.type === "turn") {
      this.#set("idle");
      for (const done of this.#idle.splice(0)) done(true);
      this.#next();
    }
    if (e.type === "exit") {
      clearInterval(this.#watch);
      for (const done of this.#idle.splice(0)) done(true);
      this.driver = undefined; this.tasks.clear();
      if (this.queue.length) this.held = true;
      this.#set("ended");
    }
  }

  async start({ mode, model } = {}) {
    if (this.driver) throw new Error("already running");
    if (this.native && !this.#events.length) await this.kinds[this.agent].history?.(this.native, this.cwd, (e) => this.#put({ ...e, past: true }));
    this.#set("starting");
    const d = (this.driver = new this.kinds[this.agent]((e) => { if (this.driver === d || e.type === "exit") this.#on(e); }));
    try { await d.start({ cwd: this.cwd, resume: this.native, mode, model }); }
    catch (e) { this.#put({ type: "notice", level: "error", text: String(e.message ?? e) }); d.end?.(); this.driver = undefined; this.#set("ended"); throw e; }
    // What runs before the first message, such as MCP servers, belongs to the
    // agent. What comes later, it started for its work.
    this.#base = new Set((await this.#below()).map((p) => p.pid));
    this.#seen.clear();
    this.#watch = setInterval(() => this.#below().catch(() => {}), 500);
    this.#set("idle");
    this.#next();
  }

  /** The programs under the agent now; also remembers them, since one whose
   *  parent has gone is no longer below the agent. */
  async #below() {
    const pid = this.driver?.pid;
    if (!pid) return [];
    const now = procs.descendants(await procs.table(), pid);
    for (const p of now) this.#seen.set(p.pid, p);
    return now;
  }
  async programs() {
    await this.#below();
    const all = await procs.table();
    // One group is one program of the agent's: what left the tree but stayed
    // in a group we saw is found by its group.
    const groups = new Set([...this.#seen.values()].filter((p) => !this.#base.has(p.pid) && p.pgid !== this.driver?.pid && procs.same(all, p)).map((p) => p.pgid));
    return [...all.values()].filter((p) => !this.#base.has(p.pid) && ((this.#seen.has(p.pid) && procs.same(all, this.#seen.get(p.pid))) || groups.has(p.pgid)));
  }

  /** While the agent works, Tab keeps the message and not the agent, so that
   *  stopping holds it back. */
  say(text) {
    this.title ??= text.slice(0, 60);
    this.queue.push({ id: randomUUID(), text });
    this.#queued();
    if (!this.held) this.#next();
  }
  drop(id) { this.queue = this.queue.filter((q) => q.id !== id); if (!this.queue.length) this.held = false; this.#queued(); }
  release() { this.held = false; this.#queued(); this.#next(); }
  #queued() { this.#put({ type: "queue", queue: [...this.queue], held: this.held }); this.changed(); }
  #next() {
    if (this.held || this.state !== "idle" || !this.queue.length) return;
    const { text } = this.queue.shift();
    this.#queued();
    this.#put({ type: "user", text });
    this.#quietUntil = 0; this.byItself = false;
    this.#set("working");
    this.driver.send(text);
  }

  answer(id, a) { return this.driver?.answer(id, a) ?? false; }

  /** Interrupt; end the programs it started; after STOP_MS end the agent too.
   *  The session stays, and what waits in its queue is held. */
  async stop() {
    const d = this.driver;
    if (!d) return { how: "not running" };
    const from = Date.now();
    this.#quietUntil = from + 2 * STOP_MS;
    this.held = this.queue.length > 0;
    if (this.held) this.#queued();
    const busy = this.state === "working" || this.state === "waiting";
    const programs = await this.programs();
    this.#put({ type: "stopping", programs: programs.map((p) => p.command.slice(0, 200)) });
    let quiet = true;
    if (busy) {
      const idle = new Promise((r) => this.#idle.push(r));
      Promise.resolve(d.interrupt()).catch(() => {});
      quiet = await Promise.race([idle, new Promise((r) => setTimeout(r, STOP_MS, false))]);
    }
    for (const id of this.tasks.keys()) await Promise.race([Promise.resolve(d.stopTask?.(id)).catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
    const left = await this.programs();
    let how = "interrupted";
    if (!quiet && this.driver === d) {
      how = "ended";
      const all = await procs.table(), root = all.get(d.pid);
      await procs.end([...(root ? [root] : []), ...procs.descendants(all, d.pid), ...left]);
    } else await procs.end(left);
    const result = { how, ms: Date.now() - from, before: programs.length, endedByTab: left.length };
    this.#put({ type: "stopped", ...result });
    return result;
  }

  /** End the session's process. It can be resumed. */
  async end() {
    const d = this.driver;
    if (!d) return;
    const all = await procs.table(), root = all.get(d.pid);
    const tree = [...(await this.programs()), ...procs.descendants(all, d.pid)];
    d.end();
    await new Promise((r) => setTimeout(r, 1000));
    await procs.end([...(root ? [root] : []), ...tree]);
    if (this.driver === d) this.#on({ type: "exit" });
  }
}
