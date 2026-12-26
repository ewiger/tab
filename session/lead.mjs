// The orchestrator's role, which Tab holds and no agent does: who leads, where
// spoken words go, the tools, the proposals, and stopping everyone.
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { hear } from "./phrases.mjs";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const text = { type: "string", minLength: 1, maxLength: 8000 }, object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
/** The routes of Tab a tool may show. Nothing else is a screen. */
const ROUTE = /^\/(boards|issues|sessions|inbox|knowledge|activity|layouts|proposals)(\/[A-Za-z0-9][A-Za-z0-9-]{0,80})?$/;
/** Turns the agents may cause one another before the person speaks again. */
const ROUNDS = 12;

const TOOLS = {
  show: ["Show the person one of Tab's screens, by its route: /boards, /issues/0013, /proposals/TAB-0012, /sessions, /sessions/<id>, /inbox, /knowledge, /activity or /layouts. It changes nothing.", object({ route: text })],
  say: ["Say one short sentence to the person, aloud. It is also shown.", object({ sentence: { ...text, maxLength: 400 } })],
};

export class Project {
  lead = null; kept = []; proposals = new Map(); rounds = 0; halted = false; #tokens = new Map(); #live = new Set(); #doubt;
  constructor(sessions, tell, start) { Object.assign(this, { sessions, tell, start }); }
  view() { return { lead: this.lead, kept: this.kept, halted: this.halted, proposals: [...this.proposals.values()] }; }
  #changed() { this.tell({ type: "project", project: this.view() }); }
  get leader() { return this.sessions.get(this.lead); }

  /** Each start of an agent gets a token that says which agent calls. It opens
   *  the tools and nothing else. What it may do is looked up at each call. */
  grant(id, url) { for (const [h, s] of this.#tokens) if (s === id) this.#tokens.delete(h); const token = randomBytes(32).toString("base64url"); this.#tokens.set(hash(token), id); return { url, token }; }
  who(token) { return this.#tokens.get(hash(token ?? "")); }

  // ---- the person's side ----

  /** What was said. Tab looks for the stop phrase before anything else. */
  async hear(said, phrases) {
    const h = hear(said, phrases);
    if (h.kind === "unsure") {
      // The same words again within ten seconds are no accident.
      if (this.#doubt?.same === h.same && Date.now() - this.#doubt.at < 10000) h.kind = "stop-all"; else { this.#doubt = { same: h.same, at: Date.now() }; return { ...h, heard: said }; }
    }
    this.#doubt = undefined;
    if (h.kind === "stop-all") return { ...h, heard: said, stopped: await this.stopAll() };
    return h.kind === "message" ? { ...h, ...this.toLead(said, true) } : h;
  }
  toLead(said, spoken = false) {
    this.rounds = 0;
    const s = this.leader;
    if (!s || !s.driver) { const k = { id: randomUUID(), text: said, spoken, at: Date.now() }; this.kept.push(k); this.#changed(); return { to: null, kept: k.id, why: s ? `${s.name} leads, and is not running` : "no agent leads" }; }
    return { to: s.name, busy: s.state !== "idle", ...s.say(said, { spoken, toRole: true }) };
  }
  /** Name the orchestrator, or none. Words not yet read by the old one go to the new. */
  name(id) {
    if (id && !this.sessions.get(id)) throw new Error("no such agent");
    if (id === this.lead) return;
    const old = this.leader, waiting = old?.takeRole() ?? [];
    this.lead = id ?? null; this.rounds = 0;
    for (const [k, p] of this.proposals) if (p.by === old?.id) this.proposals.delete(k);
    this.kept.unshift(...waiting.map(({ id, text, spoken, at }) => ({ id, text, spoken, at })));
    old?.notice("This agent no longer leads. Its tools for leading are closed.");
    this.leader?.notice("This agent now leads the project.");
    for (const l of this.#live) if (l.id === old?.id || l.id === id) l.server.sendToolListChanged().catch(() => {});
    this.#changed();
  }

  async stopAll({ endProcess = false } = {}) {
    this.halted = true;    // first, so that no tool starts or sends anything meanwhile
    this.proposals.clear(); this.#changed();
    // Also one that is starting, and one that crashed and left programs.
    const all = [...this.sessions.values()].filter((s) => s.known);
    const done = await Promise.allSettled(all.map((s) => s.stop({ endProcess })));
    this.halted = false; this.#changed();
    const said = all.map((s, i) => [s.name, done[i].value ?? { ok: false, how: "unknown", programs: [], left: [], detached: [], troubles: [String(done[i].reason)] }]);
    return Object.fromEntries(said.filter(([, r]) => r.how !== "not running" || !r.ok || r.detached.length));
  }
  // ---- the agents' side: the only door for an agent's token ----

  tools(id) { return id && id === this.lead ? Object.keys(TOOLS) : []; }
  #use(id, tool, a) {
    if (!this.tools(id).includes(tool)) throw new Error("only the agent that leads this project may do this, and you do not lead it");
    if (this.halted || this.leader.stopped) throw new Error("the person stopped the agents");
    for (const [k, v] of Object.entries(a)) if (typeof v !== "string" || !v.trim() || v.length > 8000) throw new Error(`${k} has to be a text of at most 8000 characters`);
    for (const k of TOOLS[tool][1].required) if (!(k in a)) throw new Error(`${k} is missing`);
    switch (tool) {
      case "show": if (!ROUTE.test(a.route)) throw new Error("that is not a screen of Tab"); this.tell({ type: "screen", show: a.route }); return `Sent to the screen: ${a.route}. It opens unless the person has unsaved text there.`;
      case "say": this.tell({ type: "screen", say: a.sentence }); return "Said.";
    }
  }
  /** One tool server for each connection of an agent. */
  async connect(id) {
    const server = new Server({ name: "tab", version: "0" }, { capabilities: { tools: { listChanged: true } } }), live = { id, server };
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.tools(id).map((name) => ({ name, description: TOOLS[name][0], inputSchema: TOOLS[name][1], annotations: { readOnlyHint: true } })) }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      try { return { content: [{ type: "text", text: this.#use(id, params.name, params.arguments ?? {}) }] }; }
      catch (e) { return { isError: true, content: [{ type: "text", text: "refused: " + e.message }] }; }
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, enableJsonResponse: false });
    server.onclose = () => this.#live.delete(live);
    this.#live.add(live);
    await server.connect(transport);
    return Object.assign(transport, { owner: id });
  }
}
