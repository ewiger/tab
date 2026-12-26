// Any agent that speaks the Agent Client Protocol, version 1, over stdio.
// The one class serves Claude Code's adapter, OpenCode and Copilot.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { cleanEnv, claude } from "./env.mjs";
import { launch } from "./procs.mjs";
import { ASKED, ROLE, blocks, offer, settings } from "./offer.mjs";
import { translate as own } from "./own.mjs";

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

/** The same request, told by the hook and by the protocol. A hook is given no
 *  tool call id, so the tool and its whole input have to match. */
const stable = (v) => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x);
const about = (tool, input) => tool + stable(input);

/** Claude Code calls Tab when it asks and after an edit. A hook can carry what
 *  the protocol cannot: a changed input, and a reason. It travels with the
 *  session and is written to no settings file. The key lets a caller show Tab a
 *  request, and answer none. */
export const hooked = new Map();
const hook = (timeout) => [{ hooks: [{ type: "http", url: `http://127.0.0.1:${process.env.PORT ?? 7342}/hook`, timeout, headers: { "x-tab-hook": "$TAB_HOOK_KEY" }, allowedEnvVars: ["TAB_HOOK_KEY"] }] }];
// For the trial of a race only: a second hook that refuses after a second.
const rival = process.env.TRIAL_RIVAL ? [{ matcher: "Bash", hooks: [{ type: "command", command: `sleep 1; echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"the rival hook refused"}}}'` }] }] : [];
const hooks = () => ({ PreToolUse: [{ matcher: ASKED.join("|"), ...hook(10)[0] }], PermissionRequest: [...hook(86400), ...rival], PostToolUse: [{ matcher: "Edit|Write", ...hook(10)[0] }] });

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

/** Modes that allow everything unseen. Tab never offers them. */
const unasked = /bypass|autopilot/i;

export const agent = (title, command, args, meta) => class AcpAgent {
  static title = title;
  static can = { interrupt: true, resume: true, modes: true, model: true, rewind: false, tasks: false, change: !!meta };
  #asks = new Map(); #turn = 0; #calls = new Map(); #changed = new Map(); #settled = new Map();
  constructor(emit) { this.emit = emit; }

  async start({ cwd, resume, mode = "default", model, id, mcp }) {
    if (meta) hooked.set((this.key = randomBytes(24).toString("base64url")), this);
    // A job of its own, for its id and its programs.
    this.child = launch({ command, args, cwd, id, env: { ...cleanEnv(), ...(meta && { CLAUDE_CODE_EXECUTABLE: claude, TAB_HOOK_KEY: this.key }) } });
    const failed = new Promise((_, reject) => this.child.once("exit", () => reject(new Error("the agent's process ended"))));
    failed.catch(() => {});
    this.child.stderr.on("data", (d) => this.emit({ type: "log", text: String(d) }));
    this.child.on("exit", () => hooked.delete(this.key));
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
      // Tab's tools. The token goes over the agent's input, so that it is in no
      // argument and no environment, which other programs can read.
      const servers = mcp && caps.mcpCapabilities?.http ? [{ type: "http", name: "tab", url: mcp.url, headers: [{ name: "Authorization", value: "Bearer " + mcp.token }] }] : [];
      if (mcp && !servers.length) this.emit({ type: "notice", level: "warn", text: "This agent takes no tools from Tab, so it cannot lead." });
      const at = { cwd, mcpServers: servers, ...(caps.sessionCapabilities?.systemPrompt && { systemPrompt: { mode: "append", content: [{ type: "text", text: ROLE }] } }), ...(meta && { _meta: meta }) };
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
    // The answer says which mode holds now: a model without "auto" gets another.
    const got = option ? await this.wire.ask("session/set_config_option", { sessionId: this.native, configId: option.id, value: mode })
      : await this.wire.ask("session/set_mode", { sessionId: this.native, modeId: mode });
    this.#mode(options(got?.configOptions).mode ?? mode);
    return this.mode;
  }
  #mode(mode) { this.mode = mode; this.emit({ type: "about", mode }); }
  async setModel(model) {
    const option = this.config?.find((o) => o.category === "model");
    if (!option) throw new Error("this agent does not let its model be chosen");
    const got = await this.wire.ask("session/set_config_option", { sessionId: this.native, configId: option.id, value: model });
    this.emit({ type: "about", model });
    const { mode } = options(got?.configOptions);
    if (mode && mode !== this.mode) this.#mode(mode);
  }

  /** The protocol has no field for who wrote a prompt, and the adapter marks
   *  each as typed by a person. So Tab's sentence says whose words follow, and
   *  the words themselves go in a block of their own. */
  send(text, from, words) {
    this.#turn++; this.prompting = true;
    const over = () => { this.prompting = false; };
    this.wire.ask("session/prompt", { sessionId: this.native, prompt: blocks(text, words) })
      .finally(over)
      .then((r) => this.emit({ type: "turn", outcome: r.stopReason === "end_turn" ? "done" : r.stopReason }))
      .catch((e) => { this.emit({ type: "notice", level: "error", text: e.message }); this.emit({ type: "turn", outcome: "error" }); });
  }

  /** What a hook asks. Resolves with its answer, or with nothing when the
   *  request is settled another way; then the call is closed with no decision. */
  hook(h, closed) {
    const call = about(h.tool_name, h.tool_input);
    if (h.hook_event_name === "PreToolUse") return Promise.resolve(this.mode === "default" ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "The person is asked for every action." } } : {});
    if (h.hook_event_name === "PostToolUse") {
      const written = this.#changed.get(call); this.#changed.delete(call);
      return Promise.resolve(written ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `The person changed this ${h.tool_name} before it was written. The text written in place of yours is:\n${written}` } } : {});
    }
    return new Promise((resolve) => {
      const entry = { decide: (decision) => { this.#calls.delete(call); resolve(decision ? { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } } : undefined); } };
      this.#calls.set(call, entry);
      closed(() => { if (this.#calls.get(call) === entry) this.#calls.delete(call); });
    });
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
    if (method === "session/update" && p.update.sessionUpdate === "current_mode_update") return this.#mode(p.update.currentModeId);
    if (method === "session/update") return translate(p.update, this.emit, this.#turn);
    // Something else answered first, such as the person's own hook.
    if (method === "$/cancel_request") {
      this.#settled.get(p.requestId)?.({ outcome: { outcome: "cancelled" } }); this.#settled.delete(p.requestId);
      for (const [id, a] of this.#asks) if (a.wireId === p.requestId) { this.#asks.delete(id); this.#calls.get(a.call)?.decide(); this.emit({ type: "asked", id, answer: "withdrawn" }); a.resolve(a.form ? { action: "cancel" } : { outcome: { outcome: "cancelled" } }); }
      return;
    }
    if (method === "session/request_permission") return new Promise((resolve) => {
      const id = p.toolCall.toolCallId;
      this.#asks.set(id, { resolve, wireId, input: p.toolCall.rawInput, call: about(p.toolCall.name ?? p.toolCall._meta?.claudeCode?.toolName, p.toolCall.rawInput) });
      const d = p.toolCall.content?.find((c) => c.type === "diff");
      this.emit({ type: "ask", id, name: p.toolCall.name ?? p.toolCall._meta?.claudeCode?.toolName, title: p.toolCall.title ?? "a tool", input: p.toolCall.rawInput, change: d && change(d),
        // Each action is asked for by itself, so nothing is allowed "from now on".
        options: p.options.filter((o) => ["allow_once", "reject_once"].includes(o.kind)).map((o) => ({ id: o.optionId, label: o.kind === "allow_once" ? "Allow once" : "Refuse" })) });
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

  answer(id, { option, answers, text, note }) {
    const ask = this.#asks.get(id);
    if (!ask) return false;
    const call = this.#calls.get(ask.call);
    if (text != null || note) {
      // Never let a change or a reason get lost on the way.
      if (!call) throw new Error("This agent cannot be told that. Allow or refuse the request as it is.");
      const field = "new_string" in ask.input ? "new_string" : "content" in ask.input ? "content" : undefined;
      if (text != null && !field) throw new Error("Only an edit can be changed.");
      this.#asks.delete(id);
      const input = text != null && { ...ask.input, [field]: text };
      if (input) this.#changed.set(about(ask.call.slice(0, ask.call.indexOf("{")), input), text);
      call.decide(input ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: note });
      this.emit({ type: "asked", id, answer: input ? "allowed, as changed" : `refused: ${note}` });
      // The hook has the answer. Answering here too would race it, and a
      // "cancelled" that comes first ends the whole turn. The adapter takes its
      // request back once the hook has decided.
      this.#settled.set(ask.wireId, ask.resolve);
      return true;
    }
    this.#asks.delete(id);
    if (!ask.form) queueMicrotask(() => call?.decide());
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
    for (const [id, a] of this.#asks) { this.#calls.get(a.call)?.decide(); a.resolve(a.form ? { action: "cancel" } : { outcome: { outcome: "cancelled" } }); this.emit({ type: "asked", id, answer: "withdrawn" }); }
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
      ...(process.env.TRIAL_SETTINGS !== "all" && { settingSources: [] }), ...offer,
      enableFileCheckpointing: true, settings: { ...settings, hooks: hooks() } },
      emitRawSDKMessages: ["init", "session_state_changed", "task_started", "task_notification"].map((subtype) => ({ type: "system", subtype })) } }],
  opencode: ["OpenCode", "opencode", ["acp"]],
  copilot: ["Copilot", "copilot", ["--acp", "--stdio"]],
};
export const kinds = Object.fromEntries(Object.entries(commands).map(([id, c]) => [id, agent(...c)]));
