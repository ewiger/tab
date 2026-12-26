// Agents' text is untrusted: everything here is set as text, never as HTML.
const token = location.hash.slice(1) || sessionStorage.token;
if (location.hash) { sessionStorage.token = token; history.replaceState(null, "", "/"); }
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; e.append(...kids); return e; };
const button = (text, on, cls) => { const b = el("button", cls, text); b.type = "button"; b.onclick = on; return b; };

async function api(path, body) {
  const r = await fetch("/api/" + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + token }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) { note(j.error, "error"); throw new Error(j.error); }
  return j;
}

let project = { kept: [], proposals: [] }, sessions = [], open, seq = 0, ws, parts = new Map();
const note = (text, cls = "quiet") => { $("log").append(el("div", cls, text)); };
const names = { starting: "starting", idle: "ready", working: "working", waiting: "waits for you", ended: "ended" };
const act = (verb, body = {}) => api(`sessions/${open}/${verb}`, body);

function connect() {
  ws = new WebSocket(`ws://${location.host}/`, ["tab", "token." + token]);
  ws.onopen = () => open && ws.send(JSON.stringify({ follow: open, since: seq }));
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.type === "sessions") { sessions = m.sessions; draw(); }
    if (m.type === "project") { project = m.project; draw(); }
    if (m.type === "screen") $("screen").textContent = m.show ? `Screen: ${m.show}` : m.point ? `Pointing at: ${m.point}` : `Tab says: ${m.say}`;
    if (m.session !== open) return;
    if (m.type === "events") m.events.forEach(show);
    if (m.type === "event") show(m.event);
  };
  ws.onclose = () => setTimeout(connect, 1000);
}

function follow(id) { open = id; seq = 0; parts = new Map(); $("log").replaceChildren(); ws.send(JSON.stringify({ follow: id })); draw(); }

function draw() {
  $("list").replaceChildren(...sessions.map((s) => { const b = button(`${s.name}: ${s.title ?? "new"} — ${s.stopped && s.state === "idle" ? "stopped" : names[s.state]}`, () => follow(s.id)); b.setAttribute("aria-current", s.id === open); return el("li", "", null, b, button(s.id === project.lead ? "leads" : "let lead", () => api("lead", { session: s.id === project.lead ? null : s.id }))); }));
  $("role").textContent = project.lead ? `${sessions.find((s) => s.id === project.lead)?.name} leads. What you say goes there.` : "No agent leads. What you say is kept, and no agent gets it.";
  $("kept").replaceChildren(...project.kept.map((k) => el("div", "", `Kept: ${k.text} `, button("Send", () => api("kept", { id: k.id, send: true })), button("Drop", () => api("kept", { id: k.id })))));
  $("proposals").replaceChildren(...project.proposals.map((p) => el("div", "ask", `Proposed: ${p.words} `, button("Do it", () => api("confirm", { id: p.id, words: p.words })), button("No", () => api("refuse", { id: p.id })))));
  const s = sessions.find((s) => s.id === open);
  $("bar").hidden = $("say").hidden = !s;
  if (!s) return;
  $("what").textContent = [s.agent, names[s.state], s.model, s.version, s.tasks.length ? `${s.tasks.length} in the background` : ""].filter(Boolean).join(" · ");
  $("stop").disabled = $("end").disabled = s.state === "ended"; $("resume").disabled = s.state !== "ended";
  $("mode").replaceChildren(...s.modes.map((m) => { const o = el("option", "", { default: "Ask first", acceptEdits: "Accept edits", plan: "Plan first" }[m] ?? m.split("#").pop()); o.value = m; return o; })); $("mode").value = s.mode; $("mode").disabled = s.state === "ended";
  $("queue").replaceChildren(...(s.queue.length ? [el("div", "quiet", s.held ? "Held, until you send it or drop it:" : "Sent when the agent is ready:"),
    ...s.queue.map((q) => el("div", "", `${q.from === "person" ? "" : q.from + ": "}${q.words?.text ?? q.text} `, button("Drop", () => act("drop", { message: q.id })))), ...(s.held && s.state !== "ended" ? [button("Send now", () => act("release"))] : [])] : []));
}

const diff = (c) => el("pre", "diff", null, el("span", "quiet", c.path), ...c.hunks.flatMap((h) => h.lines.map((l) => el("span", l[0] === "+" ? "a" : l[0] === "-" ? "d" : "", l))));
/** A request shows the whole input, and an edit as the change it would make. */
function given(name, input) {
  if (name === "Bash") return el("pre", "", input.command);
  // An edit streams in, so its parts can still be missing.
  if (input?.old_string != null && input.new_string != null) return diff({ path: input.file_path, hunks: [{ lines: [...input.old_string.split("\n").map((l) => "-" + l), ...input.new_string.split("\n").map((l) => "+" + l)] }] });
  if (input?.plan) return el("pre", "", input.plan);
  return el("pre", "", JSON.stringify(input, null, 2));
}

function show(e) {
  if (e.seq <= seq) return; seq = e.seq;
  const log = $("log"), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const put = (id, node) => { if (id) parts.set(id, node); if (e.parent) node.classList.add("child"); log.append(node); return node; };
  if (e.type === "text") (parts.get(e.id) ?? put(e.id, el("div", "text " + e.role))).append(e.delta);
  if (e.type === "user") put(null, el("div", e.from && e.from !== "person" ? "text other" : "text user", e.from && e.from !== "person" ? `Not from you. ${e.text}${e.words ? `\n${e.words.from}: ${e.words.text}` : ""}` : e.text));
  if (e.type === "tool") {
    const t = parts.get(e.id) ?? put(e.id, el("div", "tool", null, el("strong"), el("span", "quiet")));
    if (e.name || e.title) t.firstChild.textContent = (e.title ?? e.name) + " ";
    if (e.status) t.children[1].textContent = { running: "running", done: "done", failed: "failed" }[e.status] ?? e.status;
    if (e.input) { t.querySelector(".given")?.remove(); const g = given(e.name, e.input); g.classList.add("given"); t.children[1].after(g); }
    if (e.change) { t.querySelector(".given")?.remove(); t.querySelector(".made")?.remove(); const d = diff(e.change); d.classList.add("made"); t.append(d); }
    else if (e.output) { t.querySelector(".out")?.remove(); t.append(el("pre", "out", e.output)); }
  }
  if (e.type === "ask") {
    const a = put("ask" + e.id, el("div", "ask", null, el("strong", "", `Permission: ${e.title}`)));
    if (e.reason) a.append(el("div", "quiet", e.reason));
    if (e.questions) {
      a.firstChild.textContent = "A question for you";
      const answers = {};
      for (const q of e.questions) a.append(el("div", "", q.question), ...q.options.map((o) => button(o.label, (ev) => {
        if (q.multiSelect) { const l = new Set((answers[q.question] ?? "").split(", ").filter(Boolean)); l.has(o.label) ? l.delete(o.label) : l.add(o.label); answers[q.question] = [...l].join(", "); ev.target.setAttribute("aria-current", l.has(o.label)); }
        else { answers[q.question] = o.label; for (const b of ev.target.parentNode.querySelectorAll("button")) if (q.options.some((x) => x.label === b.textContent)) b.setAttribute("aria-current", b === ev.target); }
      })));
      a.append(el("br"), button("Send answers", () => act("answer", { ask: e.id, answers })));
    } else a.append(e.change ? diff(e.change) : given(e.name, e.input));
    const text = e.input?.new_string ?? e.input?.content;
    if (!e.questions && sessions.find((s) => s.id === open)?.can.change) {
      const box = el("details", "", null, el("summary", "", text != null ? "Change it, or refuse with a reason" : "Refuse with a reason"));
      if (text != null) { const t = el("textarea", "change"); t.value = text; t.rows = Math.min(12, text.split("\n").length + 1); t.setAttribute("aria-label", "What to write instead"); box.append(t, button("Allow as changed", () => act("answer", { ask: e.id, text: t.value }))); }
      const why = el("input", "why"); why.placeholder = "Why not? The agent reads this."; box.append(why, button("Refuse with this reason", () => why.value.trim() && act("answer", { ask: e.id, note: why.value.trim() }))); a.append(box);
    }
    a.append(...e.options.map((o) => { const b = button(o.label, () => act("answer", { ask: e.id, option: o.id })); return b; }));
  }
  if (e.type === "asked") { const a = parts.get("ask" + e.id); a?.querySelectorAll("button").forEach((b) => (b.disabled = true)); a?.append(el("div", "quiet", "Answer: " + e.answer)); }
  if (e.type === "plan") { const p = parts.get("plan") ?? put("plan", el("div", "tool")); p.replaceChildren(el("strong", "", "Plan"), ...e.entries.map((x) => el("div", "", `${{ completed: "[x]", in_progress: "[>]" }[x.status] ?? "[ ]"} ${x.content}`))); }
  if (e.type === "task") (parts.get("task" + e.id) ?? put("task" + e.id, el("div", "quiet"))).textContent = `In the background, ${e.status}: ${e.text ?? ""}`;
  if (e.type === "notice") put(null, el("div", e.level === "error" ? "error" : "quiet", e.text));
  if (e.type === "turn") put(null, el("div", "quiet", `Turn: ${e.outcome}`));
  if (e.type === "stopped") {
    const line = put(null, el("div", e.ok ? "quiet" : "error", [{ interrupted: "Stopped", ended: "Stopped, and the agent's process ended", "not running": "The agent was not running", "still running": "NOT STOPPED: the agent still runs" }[e.how] + ` after ${e.ms} ms.`,
      e.programs.length ? `Tab ended: ${e.programs.join("; ")}.` : "", e.left.length ? `STILL RUNNING: ${e.left.join("; ")}.` : "", e.checked ? "" : "Tab could not check what still runs.", ...e.troubles,
      e.detached.length ? `Left running, because it detached from the agent or others may use it: ${e.detached.map((p) => p.command).join("; ")}.` : "", e.blind ? "Tab cannot see programs that detached from this agent." : "", "What an agent handed to another service, such as Docker or launchd, is not covered."].filter(Boolean).join(" ")));
    if (e.detached.length) line.append(" ", button("End these too", () => act("end-detached", { programs: e.detached })));
  }
  if (e.type === "exit") put(null, el("div", "quiet", "The agent's process ended. The session can be resumed."));
  if (stick) log.scrollTop = log.scrollHeight;
}

$("new").onsubmit = async (e) => { e.preventDefault(); follow((await api("start", { agent: $("kind").value, mode: $("new-mode").value })).id); };
$("say").onsubmit = (e) => { e.preventDefault(); const t = $("text").value.trim(); if (t) act("say", { text: t }); $("text").value = ""; };
$("text").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("say").requestSubmit(); } };
$("stop").onclick = () => act("stop"); $("end").onclick = () => act("end"); $("resume").onclick = () => act("resume");
$("mode").onchange = () => act("mode", { mode: $("mode").value });
$("hear").onsubmit = async (e) => {
  e.preventDefault(); const t = $("heard").value.trim(); if (!t) return; $("heard").value = "";
  const r = await api("hear", { text: t });
  $("answer").replaceChildren(r.kind === "stop-all" ? `Heard "${r.heard}". ` + (Object.entries(r.stopped).map(([n, s]) => (s.ok ? `${n}: stopped.` : `${n}: NOT STOPPED, or not checked. Look there.`) + (s.detached.length ? ` Left running: ${s.detached.map((p) => p.command).join("; ")}.` : "")).join(" ") || "No agent was running.") : r.kind === "unsure" ? `Heard "${r.heard}". Stop every agent? ` : r.kind === "tab" ? "Tab is quiet. The agents go on." : r.to ? (r.busy ? `${r.to} is busy and gets it next.` : `Sent to ${r.to}.`) : `Kept: ${r.why}.`, ...(r.kind === "unsure" ? [button("Stop every agent", () => api("stop-all", {})), button("No, it is a message", () => api("send", { text: t }))] : []));
};
$("stop-all").onclick = () => api("stop-all", {});
addEventListener("keydown", (e) => { if (e.ctrlKey && e.shiftKey && e.code === "Period") api("stop-all", {}); else if (e.key === "Escape" && open) act("stop"); });
document.querySelector("details").ontoggle = async (e) => { if (e.target.open) $("past").replaceChildren(...(await api("past/" + $("kind").value)).map((p) => el("li", "", null, button(p.title ?? p.native, async () => follow((await api("start", { agent: $("kind").value, native: p.native, title: p.title })).id))))); };
$("kind").append(...(await api("kinds")).map((k) => { const o = el("option", "", k.title); o.value = k.id; return o; }));
connect();
