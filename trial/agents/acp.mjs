// Any agent that speaks the Agent Client Protocol, version 1, over stdio.
// The one class serves Claude Code's adapter, OpenCode and Copilot.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { cleanEnv } from "./env.mjs";
import { launch } from "./procs.mjs";
import { translate as own } from "./claude.mjs";

/** JSON-RPC, one message a line. `on` handles what the agent asks of us. */
export class Wire {
  #n = 0; #open = new Map();
  constructor(child, on, seen = () => {}) {
    this.write = (m) => { seen("out", m); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); };
    child.stdin.on("error", () => {});
    child.on("exit", () => { for (const { reject } of this.#open.values()) reject(new Error("the agent's process ended")); });
    createInterface({ input: child.stdout }).on("line", async (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      seen("in", m);
      if (m.method && m.id !== undefined) {
        try { this.write({ id: m.id, result: (await on(m.method, m.params, m.id)) ?? {} }); }
        catch (e) { this.write({ id: m.id, error: { code: e.code ?? -32603, message: String(e.message ?? e) } }); }
      } else if (m.method) on(m.method, m.params);
      else { const w = this.#open.get(m.id); this.#open.delete(m.id); m.error ? w?.reject(Object.assign(new Error(m.error.message), m.error)) : w?.resolve(m.result); }
    });
  }
  ask(method, params) { const id = ++this.#n; return new Promise((resolve, reject) => { this.#open.set(id, { resolve, reject }); this.write({ id, method, params }); }); }
  tell(method, params) { this.write({ method, params }); }
}

const lines = (t) => (t ?? "").split("\n");
/** The protocol gives a change as the text before and after, not as hunks. */
const change = (d) => ({ path: d.path, hunks: [{ lines: [...(d.oldText ? lines(d.oldText).map((l) => "-" + l) : []), ...lines(d.newText).map((l) => "+" + l)] }] });

/** One `session/update` as Tab's events. */
export function translate(u, emit, turn = 0) {
  const parent = u._meta?.claudeCode?.parentToolUseId;
  switch (u.sessionUpdate) {
    case "agent_message_chunk": return emit({ type: "text", id: `${u.messageId ?? turn}:a`, role: "agent", delta: u.content.text ?? `[${u.content.type}]`, parent });
    case "agent_thought_chunk": return emit({ type: "text", id: `${u.messageId ?? turn}:t`, role: "thought", delta: u.content.text ?? "", parent });
    case "user_message_chunk": return emit({ type: "user", text: u.content.text ?? `[${u.content.type}]` });
    case "tool_call":
    case "tool_call_update": {
      const d = u.content?.find((c) => c.type === "diff"), t = u.content?.filter((c) => c.type === "content").map((c) => c.content.text ?? `[${c.content.type}]`).join("\n");
      const has = u.rawInput && Object.keys(u.rawInput).length;
      return emit({ type: "tool", id: u.toolCallId, title: u.title ?? undefined, name: u.name ?? u._meta?.claudeCode?.toolName, input: has ? u.rawInput : undefined,
        status: { completed: "done", failed: "failed", pending: "running", in_progress: "running" }[u.status], output: t || undefined, change: d && change(d), parent });
    }
    case "plan": return emit({ type: "plan", entries: u.entries });
    case "current_mode_update": return emit({ type: "about", mode: u.currentModeId });
    case "available_commands_update": return emit({ type: "about", commands: u.availableCommands.map((c) => c.name) });
    case "config_option_update": return emit({ type: "about", ...options(u.configOptions) });
    case "usage_update": return emit({ type: "usage", used: u.used, size: u.size, usd: u.cost?.amount });
    case "notice": return emit({ type: "notice", level: u.severity, text: [u.title, u.description].filter(Boolean).join(": ") });
  }
}
const options = (list = []) => ({ model: list.find((o) => o.category === "model")?.currentValue, mode: list.find((o) => o.category === "mode")?.currentValue });

export const client = {
  protocolVersion: 1,
  clientInfo: { name: "tab-trial", version: "0" },
  // No `fs` and no `terminal`: the agent reads, writes and runs by itself.
  clientCapabilities: { elicitation: { form: {} }, session: { notices: {}, compaction: {} } },
};

/** Modes that answer requests by themselves. The trial never offers them. */
const unasked = /bypass|autopilot|^auto$/i;

export const agent = (title, command, args, meta) => class AcpAgent {
  static title = title;
  static can = { interrupt: true, resume: true, modes: true, model: true, rewind: false, tasks: false };
  #asks = new Map(); #turn = 0;
  constructor(emit) { this.emit = emit; }

  async start({ cwd, resume, mode = "default", model, id }) {
    // A job of its own, for its id and its programs. Tab's tools are not passed on here.
    this.child = launch({ command, args, cwd, env: cleanEnv(), id });
    const failed = new Promise((_, reject) => this.child.once("exit", () => reject(new Error("the agent's process ended"))));
    failed.catch(() => {});
    this.child.stderr.on("data", (d) => this.emit({ type: "log", text: String(d) }));
    this.child.on("exit", (code, signal) => this.emit({ type: "exit", code, signal }));
    await this.child.ready;
    Object.assign(this, { pid: this.child.pid, start: this.child.start, group: this.child.group });
    this.wire = new Wire(this.child, (m, p, id) => this.#asked(m, p, id));
    await Promise.race([failed, (async () => {
      this.about = await this.wire.ask("initialize", client);
      const caps = this.about.agentCapabilities ?? {};
      this.emit({ type: "about", version: [this.about.agentInfo?.name, this.about.agentInfo?.version].filter(Boolean).join(" ") });
      // The history is already on the page, or came from `history`, so take up
      // the session without a replay where the agent offers it.
      const at = { cwd, mcpServers: [], ...(meta && { _meta: meta }) };
      const got = !resume ? await this.wire.ask("session/new", at)
        : caps.sessionCapabilities?.resume ? await this.wire.ask("session/resume", { sessionId: resume, ...at })
        : await this.wire.ask("session/load", { sessionId: resume, ...at });
      this.native = got.sessionId ?? resume;
      this.config = got.configOptions; this.modes = got.modes;
      const now = options(got.configOptions);
      this.emit({ type: "about", native: this.native, ...now, mode: now.mode ?? got.modes?.currentModeId });
      this.emit({ type: "about", modes: this.#offered().filter((m) => !unasked.test(m)) });
      // An agent may start in a mode that does not ask. Set ours before the
      // first message, and do not start without it.
      await this.setMode(mode);
      if (model) await this.setModel(model);
    })()]);
  }

  #offered() {
    const option = this.config?.find((o) => o.category === "mode");
    return option ? option.options.flatMap((o) => o.options ?? o).map((o) => o.value) : this.modes?.availableModes.map((m) => m.id) ?? [];
  }
  async setMode(mode) {
    const option = this.config?.find((o) => o.category === "mode"), offered = this.#offered();
    if (!offered.includes(mode)) return this.emit({ type: "notice", level: "warn", text: `This agent has no mode "${mode}". It offers: ${offered.join(", ") || "none"}.` });
    if (option) await this.wire.ask("session/set_config_option", { sessionId: this.native, configId: option.id, value: mode });
    else await this.wire.ask("session/set_mode", { sessionId: this.native, modeId: mode });
    this.emit({ type: "about", mode });
  }
  async setModel(model) {
    const option = this.config?.find((o) => o.category === "model");
    if (!option) throw new Error("this agent does not let its model be chosen");
    await this.wire.ask("session/set_config_option", { sessionId: this.native, configId: option.id, value: model });
    this.emit({ type: "about", model });
  }

  send(text) {
    this.#turn++; this.prompting = true;
    const over = () => { this.prompting = false; };
    this.wire.ask("session/prompt", { sessionId: this.native, prompt: [{ type: "text", text }] })
      .finally(over)
      .then((r) => this.emit({ type: "turn", outcome: r.stopReason === "end_turn" ? "done" : r.stopReason }))
      .catch((e) => { this.emit({ type: "notice", level: "error", text: e.message }); this.emit({ type: "turn", outcome: "error" }); });
  }

  /** Claude Code's adapter can pass its own messages through, beside the
   *  protocol's. We ask for the few that say what runs in the background and
   *  when a turn that nobody asked for has ended. */
  #passed(m) {
    if (m.subtype === "session_state_changed") { if (m.state === "idle" && !this.prompting) this.emit({ type: "turn", outcome: "by itself" }); }
    else own(m, this.emit);
  }
  stopTask(id) { return meta ? this.wire.ask("_session/async_task/stop", { sessionId: this.native, asyncTaskId: id }) : undefined; }

  #asked(method, p, wireId) {
    if (method === "_claude/sdkMessage") return this.#passed(p.message ?? p);
    if (method === "session/update") return translate(p.update, this.emit, this.#turn);
    // Something else answered first, such as the person's own hook.
    if (method === "$/cancel_request") {
      for (const [id, a] of this.#asks) if (a.wireId === p.requestId) { this.#asks.delete(id); this.emit({ type: "asked", id, answer: "withdrawn" }); a.resolve(a.form ? { action: "cancel" } : { outcome: { outcome: "cancelled" } }); }
      return;
    }
    if (method === "session/request_permission") return new Promise((resolve) => {
      const id = p.toolCall.toolCallId;
      this.#asks.set(id, { resolve, wireId });
      const d = p.toolCall.content?.find((c) => c.type === "diff");
      this.emit({ type: "ask", id, name: p.toolCall.name ?? p.toolCall._meta?.claudeCode?.toolName, title: p.toolCall.title ?? "a tool", input: p.toolCall.rawInput, change: d && change(d),
        options: p.options.filter((o) => !/auto mode|bypass/i.test(o.name)).map((o) => ({ id: o.optionId, label: o.name })) });
    });
    if (method === "elicitation/create" && p.mode === "form") return new Promise((resolve) => {
      const id = "form" + wireId;
      this.#asks.set(id, { resolve, wireId, form: true });
      const fields = Object.entries(p.requestedSchema?.properties ?? {});
      this.emit({ type: "ask", id, name: "form", title: p.message, input: p.requestedSchema,
        questions: fields.map(([key, f]) => ({ key, question: f.title ?? f.description ?? key, multiSelect: f.type === "array",
          options: (f.oneOf ?? f.items?.anyOf ?? []).map((o) => ({ label: o.title ?? o.const, value: o.const })) })), options: [{ id: "decline", label: "Do not answer" }] });
      Object.assign(this.#asks.get(id), { fields });
    });
    if (wireId !== undefined) throw Object.assign(new Error("not offered"), { code: -32601 });
  }

  answer(id, { option, answers }) {
    const ask = this.#asks.get(id);
    if (!ask) return false;
    this.#asks.delete(id);
    this.emit({ type: "asked", id, answer: answers ? "answered" : option });
    if (!ask.form) ask.resolve({ outcome: { outcome: "selected", optionId: option } });
    else if (!answers) ask.resolve({ action: "decline" });
    else ask.resolve({ action: "accept", content: Object.fromEntries(ask.fields.flatMap(([key, f]) => {
      const said = answers[f.title ?? f.description ?? key]; if (!said) return [];
      const value = (label) => (f.oneOf ?? f.items?.anyOf ?? []).find((o) => (o.title ?? o.const) === label)?.const ?? label;
      return [[key, f.type === "array" ? said.split(", ").map(value) : value(said)]];
    })) });
    return true;
  }

  interrupt() {
    this.wire.tell("session/cancel", { sessionId: this.native });
    // The protocol asks the client to answer what is open with `cancelled`.
    for (const [id, a] of this.#asks) { a.resolve(a.form ? { action: "cancel" } : { outcome: { outcome: "cancelled" } }); this.emit({ type: "asked", id, answer: "withdrawn" }); }
    this.#asks.clear();
  }
  kill() { this.child.kill("SIGKILL"); }
  end() { this.child.stdin.end(); }

  /** Read a stored session by replaying it, in a process of its own. */
  static async history(native, cwd, emit) {
    await once(command, args, cwd, async (wire) => wire.ask("session/load", { sessionId: native, cwd, mcpServers: [] }), (u) => translate(u, emit));
  }
  static async list(cwd) {
    const r = await once(command, args, cwd, (wire) => wire.ask("session/list", { cwd }));
    return r.sessions.map((s) => ({ native: s.sessionId, title: s.title, at: s.updatedAt }));
  }
};

export async function once(command, args, cwd, work, update = () => {}, seen) {
  const child = spawn(command, args, { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "ignore"] });
  try {
    const wire = new Wire(child, (m, p, id) => { if (m === "session/update") update(p.update); else if (id !== undefined) throw Object.assign(new Error("not offered"), { code: -32601 }); }, seen);
    const about = await wire.ask("initialize", client);
    return await work(wire, about);
  } finally { child.stdin.end(); setTimeout(() => child.exitCode ?? child.kill(), 2000); }
}

export const commands = {
  "claude-acp": ["Claude Code, through the protocol", process.execPath, [fileURLToPath(new URL("../node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js", import.meta.url))],
    // The same choice as in claude.mjs: without the person's own allow rules.
    { claudeCode: { options: {
      // Without this the adapter starts Claude Code with bypass mode on offer.
      allowDangerouslySkipPermissions: false,
      ...(process.env.TRIAL_SETTINGS !== "all" && { settingSources: [] }),
      disallowedTools: ["ListAgents", "SendMessage"], strictMcpConfig: true },
      emitRawSDKMessages: ["session_state_changed", "task_started", "task_notification"].map((subtype) => ({ type: "system", subtype })) } }],
  opencode: ["OpenCode", "opencode", ["acp"]],
  copilot: ["Copilot", "copilot", ["--acp", "--stdio"]],
};
export const kinds = Object.fromEntries(Object.entries(commands).map(([id, c]) => [id, agent(...c)]));
