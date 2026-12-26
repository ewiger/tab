// Claude Code's own messages, as Tab's events. The adapter passes them on raw.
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
      if (m.subtype === "init") emit({ type: "about", native: m.session_id, model: m.model, mode: m.permissionMode, version: m.claude_code_version, commands: m.slash_commands, tools: m.tools });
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
