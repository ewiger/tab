// A stand-in agent, for the cases that need no real one. A program of its own
// that reads JSON lines and does what the message says, step by step:
//   echo TEXT; wait MS; child; background; escape; bare; stubborn; respawn;
//   ask; ignore; wake MS; tools; call TOOL {json}
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { launch } from "./procs.mjs";
import { cleanEnv } from "./env.mjs";

const here = fileURLToPath(import.meta.url), escape = fileURLToPath(new URL("../native/escape", import.meta.url));

export class StandIn {
  static can = { interrupt: true, tasks: true };
  static title = "Stand-in, for tests";
  constructor(emit) { this.emit = emit; }
  async start({ cwd, id, mcp }) {
    const c = (this.child = launch({ command: process.execPath, args: [here, "agent"], cwd, id, env: { ...cleanEnv(), ...(mcp ? { TAB_MCP: mcp.url, TAB_AGENT_TOKEN: mcp.token } : {}) } }));
    c.on("exit", () => this.emit({ type: "exit" }));
    c.stderr.on("data", (d) => this.emit({ type: "notice", level: "error", text: String(d) }));
    createInterface({ input: c.stdout }).on("line", (l) => this.emit(JSON.parse(l)));
    await c.ready;
    Object.assign(this, { pid: c.pid, start: c.start, group: c.group });
    this.emit({ type: "about", native: id, mode: "default", modes: ["default"], model: "none" });
  }
  #tell(m) { this.child.stdin.write(JSON.stringify(m) + "\n"); }
  send(text, from) { this.#tell({ op: "say", text, from }); }
  interrupt() { this.#tell({ op: "interrupt" }); }
  stopTask(id) { this.#tell({ op: "stopTask", id }); return new Promise((r) => setTimeout(r, 100)); }
  answer(id, a) { this.#tell({ op: "answer", id, option: a.option }); return true; }
  kill() { this.child.kill("SIGKILL"); }
  end() { this.child.stdin.end(); }
}

if (process.argv[2] === "agent") {
  const put = (e) => process.stdout.write(JSON.stringify(e) + "\n");
  let n = 0, turn = null, deaf = false, foreground, client;
  const asks = new Map(), tasks = new Map(), later = [];
  const start = (cmd, args, how = {}) => spawn(cmd, args, { stdio: "ignore", ...how });
  const mcp = async () => {
    if (client) return client;
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    client = new Client({ name: "stand-in", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(process.env.TAB_MCP), { requestInit: { headers: { authorization: "Bearer " + process.env.TAB_AGENT_TOKEN } } }));
    return client;
  };
  const steps = {
    echo: (a) => put({ type: "text", id: `t${++n}`, role: "agent", delta: a }),
    wait: (a, t) => new Promise((r) => { const timer = setTimeout(r, +a); t.onabort = () => { clearTimeout(timer); r(); }; }),
    child: (a, t) => new Promise((r) => { put({ type: "tool", id: `c${++n}`, name: "Bash", input: { command: "sleep 70 & sleep 71" }, status: "running" }); foreground = start("/bin/sh", ["-c", "sleep 70 & sleep 71"]); foreground.on("exit", r); }),
    // As Claude Code does: a task that was ended from outside starts a turn.
    background: () => { const id = `b${++n}`, p = start("/bin/sleep", ["72"], { detached: true }); tasks.set(id, p); put({ type: "task", id, status: "running", text: "sleep 72" }); p.on("exit", () => { if (!tasks.delete(id)) return; put({ type: "task", id, status: "killed" }); setTimeout(() => work("echo my program ended, so I look into it; wait 60000"), 300); }); },
    escape: () => start(escape, ["/bin/sleep", "73"]), bare: () => start(escape, ["bare", "/bin/sleep", "74"]),
    stubborn: () => start("/bin/sh", ["-c", "trap '' TERM; while :; do sleep 0.75; done"], { detached: true }),
    respawn: () => start("/bin/sh", ["-c", `keep() { trap '${"keep & exit"}' TERM; while :; do sleep 0.76; done; }; keep`], { detached: true }),
    outside: () => start("/bin/launchctl", ["submit", "-l", "local.tab-trial.outside", "--", "/bin/sleep", "77"]),
    ask: async (a) => { const id = `a${++n}`; put({ type: "ask", id, name: "Bash", title: a || "Run a command", input: { command: a || "rm x" }, options: [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Refuse" }] }); const got = await new Promise((r) => asks.set(id, r)); if (got === "allow") put({ type: "text", id: `t${++n}`, role: "agent", delta: `ALLOWED ${a}` }); },
    ignore: () => { deaf = true; process.on("SIGTERM", () => {}); },
    wake: (a) => later.push(setTimeout(() => work("echo I go on by myself; child"), +a)),
    tools: async () => steps.echo("tools: " + (await (await mcp()).listTools()).tools.map((t) => t.name).join(" ")),
    call: async (a) => { const [, name, json] = a.match(/^(\S+)\s*(.*)$/s); const r = await (await mcp()).callTool({ name, arguments: json ? JSON.parse(json) : {} }).catch((e) => ({ content: [{ text: "refused: " + e.message }] })); steps.echo(`${name}: ${r.content[0].text}`); },
  };
  const work = async (text) => {
    if (turn) return;
    const t = (turn = { aborted: false });
    for (const step of text.split(";").map((s) => s.trim()).filter(Boolean)) {
      const [, verb, rest] = step.match(/^(\S+)\s*(.*)$/s);
      try { if (steps[verb]) await steps[verb](rest, t); else steps.echo(`you said: ${step}`); } catch (e) { steps.echo("failed: " + e.message); }
      if (t.aborted) break;
    }
    turn = null;
    put({ type: "turn", outcome: t.aborted ? "interrupted" : "done" });
  };
  createInterface({ input: process.stdin }).on("line", (l) => {
    const m = JSON.parse(l);
    if (m.op === "say") work(m.text);
    if (m.op === "answer") { put({ type: "asked", id: m.id, answer: m.option }); asks.get(m.id)?.(m.option); asks.delete(m.id); }
    if (m.op === "stopTask" && !deaf) { const p = tasks.get(m.id); if (p && tasks.delete(m.id)) { p.kill(); put({ type: "task", id: m.id, status: "stopped" }); } }
    if (m.op === "interrupt" && !deaf && turn) { turn.aborted = true; turn.onabort?.(); foreground?.kill(); for (const [id, r] of asks) { put({ type: "asked", id, answer: "withdrawn" }); r("deny"); } asks.clear(); }
  }).on("close", () => process.exit(0));
}
