// The page's side of the orchestrator: one Claude Code session that stays
// running behind `session/server.mjs`. Actions are requests; what happens
// comes over one WebSocket and is folded here into what the chat shows.

export type LinkState = "absent" | "none" | "starting" | "ready" | "working" | "waiting" | "ended";

export interface Change {
  path: string;
  lines: string[];
}

export interface Question {
  question: string;
  multiSelect: boolean;
  options: string[];
}

export type Item = (
  | { kind: "user"; key: string; text: string }
  | { kind: "text"; key: string; text: string }
  | { kind: "tool"; key: string; name: string; title: string; detail: string; status: string; output: string; change: Change | null }
  | { kind: "ask"; key: string; id: string; name: string; title: string; detail: string; change: Change | null; options: { id: string; label: string }[]; questions: Question[]; answer: string | null }
  | { kind: "notice"; key: string; level: string; text: string }
  | { kind: "stopped"; key: string; report: Report }
) & {
  /** When it came, so that it stands in its place among what Tab itself wrote. */
  at?: number;
};

/** What the agent may do without asking. */
export type Mode = "default" | "acceptEdits" | "auto";
export const MODES: readonly Mode[] = ["default", "acceptEdits", "auto"];
const isMode = (v: unknown): v is Mode => (MODES as readonly unknown[]).includes(v);

export interface Waiting {
  id: string;
  text: string;
  held: boolean;
}

export interface LinkView {
  /** `absent`: the server does not answer; `none`: it runs, and no orchestrator was started. */
  state: LinkState;
  items: Item[];
  /** Messages that wait for their turn. */
  waiting: Waiting[];
  model: string | null;
  mode: Mode | null;
  /** Requests for permission, and questions, that wait for the person. */
  asks: number;
  stopped: boolean;
}

/** A program the agent started that has detached from it. */
export interface Program {
  pid: number;
  start: string;
  command: string;
}

/** What a stop did, as the server found it afterwards. */
export interface Report {
  name: string;
  /** The agent and what hangs below it are gone or at rest, and that was checked. */
  ok: boolean;
  how: string;
  ms: number;
  programs: string[];
  left: string[];
  /** Left running on purpose: they detached, or others may use them. Ended only when the person confirms. */
  detached: Program[];
  /** Tab cannot see programs that detached. */
  blind: boolean;
  troubles: string[];
}

/** Where the words went. */
export type Heard = { kind: "sent"; waits: boolean; held: boolean } | { kind: "unsure" } | { kind: "stopped"; reports: Report[] } | { kind: "other" };

export type News = { kind: "sentence"; text: string } | { kind: "show"; route: string } | { kind: "ask"; title: string };

/** The orchestrator, as the rest of the page needs it. */
export interface Link {
  get(): LinkView;
  subscribe(listener: () => void): () => void;
  /** What Tab is to say or show, as it arrives. */
  listen(listener: (news: News) => void): () => void;
  start(model: string, mode: Mode): Promise<void>;
  resume(mode: Mode): Promise<void>;
  /** Answers the mode that holds now: not every model has each. */
  setMode(mode: Mode): Promise<Mode>;
  hear(text: string): Promise<Heard>;
  /** Passes on, as a message, words that came close to the stop phrase. */
  send(text: string): Promise<Heard>;
  stopAll(): Promise<Report[]>;
  endDetached(programs: Program[]): Promise<void>;
  stop(): Promise<void>;
  end(): Promise<void>;
  release(message: string): Promise<void>;
  drop(message: string): Promise<void>;
  answer(ask: string, answer: { option: string } | { answers: Record<string, string> }): Promise<void>;
  /** Connects, and again whenever the connection is lost, until `close`. After that it can be opened anew. */
  open(): void;
  close(): void;
}

export const isRunning = (s: LinkState) => s === "ready" || s === "working" || s === "waiting";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown) => list(v).filter((x): x is string => typeof x === "string");

function readChange(v: unknown): Change | null {
  if (!isObject(v)) return null;
  return { path: str(v.path), lines: list(v.hunks).flatMap((h, i) => (isObject(h) ? [...(i > 0 ? ["…"] : []), ...strings(h.lines)] : [])) };
}

/** What a tool is asked to do, in full: nothing of a request may be hidden from the person who allows it. */
function detailOf(input: unknown): string {
  if (!isObject(input)) return "";
  const { command, description, ...rest } = input;
  if (typeof command !== "string") return Object.keys(input).length === 0 ? "" : JSON.stringify(input, null, 2);
  const others = Object.keys(rest).length > 0 ? `\n\n${JSON.stringify(rest, null, 2)}` : "";
  return `${command}${typeof description === "string" ? `\n\n# ${description}` : ""}${others}`;
}

function readReport(name: string, v: unknown): Report {
  const r = isObject(v) ? v : {};
  return {
    name,
    ok: r.ok === true,
    how: str(r.how) || "unknown",
    ms: typeof r.ms === "number" ? r.ms : 0,
    programs: strings(r.programs),
    left: strings(r.left),
    detached: list(r.detached).flatMap((p) => (isObject(p) ? [{ pid: Number(p.pid), start: str(p.start), command: str(p.command) }] : [])),
    blind: r.blind === true,
    troubles: strings(r.troubles),
  };
}

/** Adds one event to the conversation. */
export function fold(items: Item[], e: Json, key: string): Item[] {
  const replace = (test: (i: Item) => boolean, change: (i: Item) => Item) => items.map((i) => (test(i) ? change(i) : i));
  switch (e.type) {
    case "user":
      return [...items, { kind: "user", key, text: str(e.text) }];
    case "text": {
      if (e.role !== "agent") return items;
      const id = `text:${str(e.id)}`;
      if (items.some((i) => i.key === id)) return replace((i) => i.key === id, (i) => (i.kind === "text" ? { ...i, text: i.text + str(e.delta) } : i));
      return str(e.delta) === "" ? items : [...items, { kind: "text", key: id, text: str(e.delta) }];
    }
    case "tool": {
      const id = `tool:${str(e.id)}`;
      const old = items.find((i) => i.key === id);
      const was = old?.kind === "tool" ? old : null;
      const now: Item = {
        kind: "tool",
        key: id,
        name: str(e.name) || (was?.name ?? ""),
        title: str(e.title) || (was?.title ?? str(e.name)),
        detail: detailOf(e.input) || (was?.detail ?? ""),
        status: str(e.status) || (was?.status ?? "running"),
        output: str(e.output) || (was?.output ?? ""),
        change: readChange(e.change) ?? was?.change ?? null,
      };
      return was === null ? [...items, now] : replace((i) => i.key === id, () => now);
    }
    case "ask":
      return [
        ...items,
        {
          kind: "ask",
          key,
          id: str(e.id),
          name: str(e.name),
          title: str(e.title),
          detail: detailOf(e.input),
          change: readChange(e.change),
          options: list(e.options).flatMap((o) => (isObject(o) ? [{ id: str(o.id), label: str(o.label) }] : [])),
          questions: list(e.questions).flatMap((q) =>
            isObject(q) ? [{ question: str(q.question), multiSelect: q.multiSelect === true, options: list(q.options).flatMap((o) => (isObject(o) ? [str(o.label)] : [])) }] : [],
          ),
          answer: null,
        },
      ];
    case "asked":
      return replace((i) => i.kind === "ask" && i.id === str(e.id) && i.answer === null, (i) => (i.kind === "ask" ? { ...i, answer: i.options.find((o) => o.id === e.answer)?.label ?? (str(e.answer) || "settled") } : i));
    case "turn":
    case "exit":
      // A tool that a stop cut short reports no end of its own.
      return replace((i) => i.kind === "tool" && i.status === "running", (i) => (i.kind === "tool" ? { ...i, status: "cut short" } : i));
    case "notice":
      return [...items, { kind: "notice", key, level: str(e.level), text: str(e.text) }];
    case "stopped":
      return [...items, { kind: "stopped", key, report: readReport("The orchestrator", e) }];
    default:
      return items;
  }
}

/** What a stop did, and what it did not manage. */
export function reportWords(r: Report): string {
  const how = { interrupted: "was stopped", ended: "was stopped, and its process has ended", "not running": "was not running", "still running": "STILL RUNS" }[r.how] ?? "may still run";
  // Claude Code wraps each command in a shell with a long line of its own.
  const programs = r.programs.filter((p) => !p.includes("/shell-snapshots/"));
  return [
    `${r.name} ${how}${r.ok ? ` after ${(r.ms / 1000).toFixed(1)} s` : ""}.`,
    programs.length > 0 ? `Programs ended: ${programs.join("; ")}.` : "",
    r.left.length > 0 ? `STILL RUNNING: ${r.left.join("; ")}.` : "",
    r.detached.length > 0 ? `Left running, because it detached or others may use it: ${r.detached.map((p) => p.command).join("; ")}. The chat has a button to end it.` : "",
    r.blind ? "Tab cannot see programs that detached from this agent." : "",
    r.troubles.length > 0 ? `Trouble: ${r.troubles.join("; ")}.` : "",
  ]
    .filter((s) => s !== "")
    .join(" ");
}

/** Markdown as it is to be spoken. */
function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*_`~]+/g, "")
    .trim();
}

const LONGEST = 280;

/** The first sentence of an answer, once it is there to its end; null before that. */
export function firstSentence(text: string, finished: boolean): string | null {
  const paragraph = text.trimStart().split(/\n/, 1)[0] ?? "";
  const whole = finished || text.trimStart().includes("\n");
  const found = /^.*?[.?!](?=\s)/.exec(whole ? `${paragraph} ` : paragraph)?.[0] ?? (whole ? paragraph : null);
  if (found === null) return null;
  const said = plain(found);
  return said.length <= LONGEST ? said : `${said.slice(0, LONGEST).replace(/\s+\S*$/, "")}.`;
}

const EMPTY: LinkView = { state: "absent", items: [], waiting: [], model: null, mode: null, asks: 0, stopped: false };
const RETRY_MS = 3000;
const BASE = "/session";

export function connect(): Link {
  let view = EMPTY;
  let token = "";
  let id: string | null = null;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Which `open` counts. An answer to an earlier one is dropped. */
  let opening = 0;
  let seen = 0;
  /** Texts whose first sentence was given out. */
  const told = new Set<string>();
  const listeners = new Set<() => void>();
  const ears = new Set<(news: News) => void>();

  const set = (patch: Partial<LinkView>) => {
    view = { ...view, ...patch };
    for (const l of [...listeners]) l();
  };
  const tell = (news: News) => {
    for (const l of [...ears]) l(news);
  };

  async function post(path: string, body: Json = {}): Promise<Json> {
    const response = await fetch(`${BASE}/api/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const value = (await response.json()) as unknown;
    const answer = isObject(value) ? value : {};
    if (!response.ok) throw new Error(str(answer.error) || `the orchestrator's server answered ${response.status}`);
    return answer;
  }
  const mine = async (verb: string, body?: Json) => {
    if (id !== null) await post(`sessions/${id}/${verb}`, body);
  };

  const sent = (r: Json): Heard => {
    if (r.to === null) throw new Error("it is not running");
    return { kind: "sent", waits: r.waits === true, held: r.held === true };
  };

  /** Gives out the first sentence of each answer, once. */
  function speak(finished: boolean) {
    view.items.forEach((item, at) => {
      if (item.kind !== "text" || told.has(item.key)) return;
      const sentence = firstSentence(item.text, finished || at < view.items.length - 1);
      if (sentence === null) return;
      told.add(item.key);
      if (sentence !== "") tell({ kind: "sentence", text: sentence });
    });
  }

  function take(e: Json, live: boolean) {
    const seq = typeof e.seq === "number" ? e.seq : 0;
    if (seq <= seen) return;
    seen = seq;
    const items = fold(view.items, e, `event:${seq}`);
    if (items !== view.items) {
      const came = new Map(view.items.map((i) => [i.key, i.at]));
      const now = typeof e.at === "number" ? e.at : Date.now();
      set({ items: items.map((i) => (i.at === undefined ? { ...i, at: came.get(i.key) ?? now } : i)) });
    }
    if (e.type === "queue") {
      set({ waiting: list(e.queue).flatMap((q) => (isObject(q) ? [{ id: str(q.id), text: str(q.text), held: q.held === true }] : [])) });
    }
    if (!live || e.past === true) {
      for (const i of view.items) told.add(i.key);
      return;
    }
    if (e.type === "stopping") for (const i of view.items) told.add(i.key);
    if (e.type === "ask") tell({ kind: "ask", title: str(e.title) });
    speak(e.type === "turn" || e.type === "ask");
  }

  function sessions(all: unknown) {
    const last = list(all).filter(isObject).at(-1);
    if (last === undefined) return set({ ...EMPTY, state: "none" });
    if (str(last.id) !== id) {
      id = str(last.id);
      seen = 0;
      told.clear();
      set({ items: [], waiting: [] });
      socket?.send(JSON.stringify({ follow: id, since: 0 }));
    }
    const states: Record<string, LinkState> = { starting: "starting", idle: "ready", working: "working", waiting: "waiting" };
    set({ state: states[str(last.state)] ?? "ended", model: str(last.model) || null, mode: isMode(last.mode) ? last.mode : null, asks: typeof last.asks === "number" ? last.asks : 0, stopped: last.stopped === true });
  }

  async function open(at: number) {
    try {
      const response = await fetch(`${BASE}/token`);
      const value = (await response.json()) as unknown;
      if (!response.ok || !isObject(value) || str(value.token) === "") throw new Error("no token");
      if (at !== opening) return;
      token = str(value.token);
      const s = new WebSocket(`${window.location.origin.replace(/^http/, "ws")}${BASE}/events`, ["tab", `token.${token}`]);
      socket = s;
      id = null;
      s.onmessage = (m) => {
        if (socket !== s) return;
        const got = JSON.parse(String(m.data)) as unknown;
        if (!isObject(got)) return;
        if (got.type === "sessions") sessions(got.sessions);
        if (got.type === "events" && got.session === id) for (const e of list(got.events)) if (isObject(e)) take(e, false);
        if (got.type === "event" && got.session === id && isObject(got.event)) take(got.event, true);
        if (got.type === "screen") {
          if (str(got.show) !== "") tell({ kind: "show", route: str(got.show) });
          if (str(got.say) !== "") tell({ kind: "sentence", text: str(got.say) });
        }
      };
      s.onclose = () => {
        if (socket !== s) return;
        socket = null;
        again(at);
      };
    } catch {
      again(at);
    }
  }
  function again(at: number) {
    if (at !== opening) return;
    set({ state: "absent" });
    clearTimeout(timer);
    timer = setTimeout(() => void open(at), RETRY_MS);
  }

  return {
    get: () => view,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    listen: (l) => {
      ears.add(l);
      return () => ears.delete(l);
    },
    async start(model, mode) {
      await post("start", { model, mode });
    },
    resume: (mode) => mine("resume", { mode }),
    async setMode(mode) {
      const { mode: now } = await post(`sessions/${id ?? ""}/mode`, { mode });
      return isMode(now) ? now : mode;
    },
    async hear(text) {
      const r = await post("hear", { text });
      if (r.kind === "unsure") return { kind: "unsure" };
      if (r.kind === "stop-all") return { kind: "stopped", reports: isObject(r.stopped) ? Object.entries(r.stopped).map(([n, v]) => readReport(n, v)) : [] };
      return r.kind === "message" ? sent(r) : { kind: "other" };
    },
    send: async (text) => sent(await post("send", { text })),
    async stopAll() {
      return Object.entries(await post("stop-all")).map(([n, v]) => readReport(n, v));
    },
    endDetached: (programs) => mine("end-detached", { programs }),
    stop: () => mine("stop"),
    end: () => mine("end"),
    release: (message) => mine("release", { message }),
    drop: (message) => mine("drop", { message }),
    answer: (ask, answer) => mine("answer", { ask, ...answer }),
    open() {
      clearTimeout(timer);
      void open(++opening);
    },
    close() {
      opening++;
      clearTimeout(timer);
      const s = socket;
      socket = null;
      s?.close();
    },
  };
}
