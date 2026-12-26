// Claude Code through its own interface: the Agent SDK, which starts the
// `claude` binary and speaks streaming JSON with it.
import { launch } from "./procs.mjs";
import { query, listSessions, getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { cleanEnv } from "./env.mjs";

const text = (c) => typeof c === "string" ? c : (c ?? []).map((b) => b.text ?? `[${b.type}]`).join("\n");

/** The change a finished edit made, as hunks, whatever the tool was. */
const change = (r) => r?.structuredPatch ? {
  path: r.filePath,
  hunks: r.structuredPatch.length ? r.structuredPatch
    : r.type === "create" ? [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: r.content.split("\n").length, lines: r.content.split("\n").map((l) => "+" + l) }] : [],
} : undefined;

/** One SDK message as Tab's events. Also reads stored messages, on resume. */
export function translate(m, emit, { stored = false } = {}) {
  const parent = m.parent_tool_use_id ?? undefined;
  switch (m.type) {
    case "stream_event": {
      const e = m.event;
      if (e.type === "message_start") translate.current = e.message.id;
      if (e.type !== "content_block_delta") return;
      const id = `${m.parent_tool_use_id ?? ""}${translate.current}:${e.index}`;
      if (e.delta.type === "text_delta") emit({ type: "text", id, role: "agent", delta: e.delta.text, parent });
      if (e.delta.type === "thinking_delta" && e.delta.thinking) emit({ type: "text", id, role: "thought", delta: e.delta.thinking, parent });
      return;
    }
    case "assistant":
      for (const [i, b] of m.message.content.entries()) {
        // Live text of the main agent came as deltas. Stored text, and a
        // subagent's, comes only here.
        if (b.type === "text" && (stored || parent)) emit({ type: "text", id: `${m.uuid}:${i}`, role: "agent", delta: b.text, parent });
        if (b.type === "tool_use") emit({ type: "tool", id: b.id, name: b.name, input: b.input, status: "running", parent });
      }
      if (m.error) emit({ type: "notice", level: "error", text: `The agent reports: ${m.error}` });
      return;
    case "user": {
      const c = m.message.content;
      if (stored && !parent) {
        const said = typeof c === "string" ? c : c.filter((b) => b.type === "text").map((b) => b.text).join("\n");
        if (said) emit({ type: "user", text: said });
      }
      if (Array.isArray(c)) for (const b of c) if (b.type === "tool_result")
        emit({ type: "tool", id: b.tool_use_id, status: b.is_error ? "failed" : "done", output: text(b.content).slice(0, 20000), change: change(m.tool_use_result), parent });
      return;
    }
    case "system":
      if (m.subtype === "init") emit({ type: "about", native: m.session_id, model: m.model, mode: m.permissionMode, version: m.claude_code_version, commands: m.slash_commands });
      if (m.subtype === "status" && m.permissionMode) emit({ type: "about", mode: m.permissionMode });
      if (m.subtype === "task_started") emit({ type: "task", id: m.task_id, tool: m.tool_use_id, status: "running", text: m.description });
      if (m.subtype === "task_progress") emit({ type: "task", id: m.task_id, status: "running", text: m.summary ?? m.description });
      if (m.subtype === "task_notification") emit({ type: "task", id: m.task_id, status: m.status, text: m.summary });
      if (m.subtype === "compact_boundary") emit({ type: "notice", level: "info", text: "The context was compacted." });
      return;
    case "rate_limit_event":
      if (m.rate_limit_info?.status !== "allowed") emit({ type: "notice", level: "warn", text: `Usage limit: ${m.rate_limit_info?.status}` });
      return;
    case "result":
      emit({ type: "turn", outcome: m.subtype === "success" && !m.is_error ? "done" : m.subtype, ms: m.duration_ms, usd: m.total_cost_usd });
  }
}

/** What "do not ask again" would really change, in words. */
const meaning = (u) => {
  const where = { session: "for this session", localSettings: "in this project's local settings", projectSettings: "in the project's settings", userSettings: "in your own settings, for every project" }[u.destination] ?? u.destination;
  if (u.type === "setMode") return `switch the mode to ${u.mode} ${where}`;
  if (u.type === "addRules") return `always ${u.behavior} ${u.rules.map((r) => r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName).join(", ")} ${where}`;
  if (u.type === "addDirectories") return `give access to ${u.directories.join(", ")} ${where}`;
  return `${JSON.stringify(u)}`;
};

export class ClaudeAgent {
  static can = { interrupt: true, resume: true, modes: true, model: true, rewind: true, tasks: true };
  static title = "Claude Code, own interface";
  #wake; #inbox = []; #asks = new Map(); #closed = false;

  constructor(emit) { this.emit = emit; }

  async start({ cwd, resume, mode = "default", model, mcp, id }) {
    const self = this;
    async function* input() {
      for (;;) {
        while (self.#inbox.length) yield self.#inbox.shift();
        if (self.#closed) return;
        await new Promise((r) => (self.#wake = r));
      }
    }
    this.query = query({
      prompt: input(),
      options: {
        cwd, resume, model, permissionMode: mode,
        includePartialMessages: true, enableFileCheckpointing: true,
        env: cleanEnv(),
        // The person's own settings hold allow rules, which answer requests
        // before Tab sees them. The trial leaves them out, unless asked.
        settingSources: process.env.TRIAL_SETTINGS === "all" ? undefined : [],
        // Claude Code's sessions see and write to one another by themselves, the
        // person's other ones on this machine too. In Tab, only Tab passes messages.
        disallowedTools: ["ListAgents", "SendMessage"], settings: { crossSessionInbound: "refuse" },
        strictMcpConfig: true,   // and not the person's connectors of claude.ai
        canUseTool: (name, given, o) => this.#ask(name, given, o),
        stderr: (s) => this.emit({ type: "log", text: s }),
        ...(process.env.TRIAL_CLAUDE ? { pathToClaudeCodeExecutable: process.env.TRIAL_CLAUDE } : {}),
        // Tab's tools. The token is in the environment and not in the
        // arguments, which every account of the machine can read.
        ...(mcp ? { mcpServers: { tab: { type: "http", url: mcp.url, headers: { Authorization: "Bearer ${TAB_AGENT_TOKEN}" } } },
          // Tab decides at each call what this agent may do, so Claude Code need not ask.
          allowedTools: ["mcp__tab"] } : {}),
        // Start it ourselves, as a job of its own, for its id and its programs.
        spawnClaudeCodeProcess: ({ command, args, cwd, env }) => {
          const child = launch({ command, args, cwd, env: { ...env, ...(mcp ? { TAB_AGENT_TOKEN: mcp.token } : {}) }, id });
          child.stderr.on("data", (d) => this.emit({ type: "log", text: String(d) }));
          child.once("spawn", () => Object.assign(this, { pid: child.pid, start: child.start, group: child.group }));
          child.on("exit", () => this.emit({ type: "exit" }));
          this.child = child;
          return child;
        },
      },
    });
    this.#read();
    await this.query.initializationResult();
    this.emit({ type: "about", mode, modes: ["default", "acceptEdits", "plan"] });
  }

  async #read() {
    try { for await (const m of this.query) { this.emit({ type: "raw", kind: m.subtype ?? m.type }); translate(m, this.emit); } }
    catch (e) { this.emit({ type: "notice", level: "error", text: String(e.message ?? e) }); }
  }

  /** A request waits here until a person answers. Nothing else resolves it but
   *  an interrupt, which withdraws it. */
  #ask(name, given, o) {
    return new Promise((resolve) => {
      const id = o.toolUseID;
      this.#asks.set(id, { resolve, given, suggestions: o.suggestions });
      const options = name === "AskUserQuestion" ? [{ id: "deny", label: "Do not answer" }] : [
        { id: "allow", label: "Allow once" },
        ...(o.suggestions?.length && !o.suppressAlwaysAllowRule ? [{ id: "always", label: `Allow, and ${o.suggestions.map(meaning).join(", ")}` }] : []),
        { id: "deny", label: "Refuse" },
      ];
      this.emit({ type: "ask", id, name, title: o.title ?? o.displayName ?? name, reason: o.decisionReason, input: given,
        questions: name === "AskUserQuestion" ? given.questions : undefined, options });
      o.signal.addEventListener("abort", () => {
        if (this.#asks.delete(id)) { this.emit({ type: "asked", id, answer: "withdrawn" }); resolve({ behavior: "deny", message: "Stopped by the person." }); }
      });
    });
  }

  answer(id, { option, note, answers }) {
    const ask = this.#asks.get(id);
    if (!ask) return false;
    this.#asks.delete(id);
    this.emit({ type: "asked", id, answer: answers ? "answered" : option });
    if (answers) ask.resolve({ behavior: "allow", updatedInput: { ...ask.given, answers } });
    else if (option === "allow") ask.resolve({ behavior: "allow", updatedInput: ask.given });
    else if (option === "always") ask.resolve({ behavior: "allow", updatedInput: ask.given, updatedPermissions: ask.suggestions });
    else ask.resolve({ behavior: "deny", message: note || "The person refused." });
    return true;
  }

  send(said, from = "person") {
    this.#inbox.push({ type: "user", message: { role: "user", content: said }, parent_tool_use_id: null, origin: from === "person" ? { kind: "human" } : { kind: "peer", from, name: from } });
    this.#wake?.();
  }
  interrupt() { return this.query.interrupt(); }
  /** What the agent sees of Tab's tools. Costs no message. */
  tools() { return this.query.mcpServerStatus(); }
  stopTask(id) { return this.query.stopTask(id); }
  async setMode(mode) { const r = await this.query.setPermissionMode(mode); this.emit({ type: "about", mode: r?.mode ?? mode }); }
  async setModel(model) { await this.query.setModel(model); this.emit({ type: "about", model }); }
  kill() { this.child?.kill("SIGKILL"); }
  end() { this.#closed = true; this.#wake?.(); this.query.close(); }

  static async history(native, cwd, emit) {
    for (const m of await getSessionMessages(native, { dir: cwd })) translate(m, emit, { stored: true });
  }
  static async list(cwd) {
    return (await listSessions({ dir: cwd, limit: 50 })).map((s) => ({ native: s.sessionId, title: s.customTitle ?? s.summary, at: s.lastModified }));
  }
}
