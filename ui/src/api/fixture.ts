import type { StreamHandlers, StreamScope, TabClient } from "./client";
import { addMinutes, streamOrder, waitingOn, waitingOnAgent } from "./derive";
import { ApiError, SET_NAME_COMMAND } from "./errors";
import type {
  AddProjectRequest,
  Board,
  Card,
  CardListItem,
  CreatedDiscussion,
  Diagnostic,
  DiscussionDetail,
  DiscussionSummary,
  Event,
  FeedbackRequest,
  Health,
  Hive,
  InboxItem,
  JoinPrompt,
  Line,
  MoveIssueRequest,
  NewDiscussionRequest,
  NewSeedRequest,
  Project,
  RecentSession,
  Seed,
  Settings,
  SettingsRequest,
  WaitingList,
  VaultSources,
  Drawing,
  RunAnswer,
} from "./types";
import { waitingOnList, type FixtureDiscussion } from "../fixtures/build";
import { fixtureDiscussions } from "../fixtures/discussions";
import { fixtureBoards } from "../fixtures/boards";
import { emptyHive, fixtureHives } from "../fixtures/hive";
import { FIXTURE_NAME, FIXTURE_NOW, FIXTURE_VERSION, fixtureProjects, type FixtureCard, type FixtureProject } from "../fixtures/projects";
import { linksIn, resolveCardLink } from "../lib/paths";

/** An issue card's source with its frontmatter's column and priority set. */
function withPlace(source: string, column: string, priority: number | null): string {
  const placed = source.replace(/^priority: .*\n/m, "").replace(/^column: .*$/m, `column: ${column}`);
  return priority === null ? placed : placed.replace(/^(column: .*)$/m, `$1\npriority: ${priority}`);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function latest(events: readonly Event[]): string | null {
  return events.reduce<string | null>((max, e) => (max === null || e.at > max ? e.at : max), null);
}

function capitalised(name: string): string {
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** "Alice 22:31": how an entry is named in a `Re:` line. */
function reText(event: Event): string {
  return `${capitalised(event.author)} ${event.at.slice(11, 16)}`;
}

/** A fixture card's file: its frontmatter, when it has one, then its body. */
function sourceOf(card: FixtureCard): string {
  const keys = Object.entries(card.frontmatter);
  if (keys.length === 0) return card.body;
  return `---\n${keys.map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n\n${card.body}`;
}

function nameOf(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.[^.]*$/, "");
}

/** The server's rule for a person's or an agent's name (`PersonName`). */
function validName(name: string): boolean {
  return name.length <= 64 && /^[a-z][a-z0-9_-]*$/.test(name) && name !== "all";
}

/** As the server's `slugify`. */
function slugify(text: string): string {
  let slug = "";
  for (const c of text.trim()) {
    if (/^[A-Za-z0-9]$/.test(c)) slug += c.toLowerCase();
    else if (slug !== "" && !slug.endsWith("-")) slug += "-";
  }
  slug = slug.replace(/-+$/, "");
  if (slug === "") throw new ApiError(400, `${JSON.stringify(text)} has no letters or digits to make a slug of`);
  if (slug.length > 60) throw new ApiError(400, "the slug is longer than 60 characters");
  return slug;
}

/** As the server's `agent_name`. */
function agentName(text: string): string {
  const name = text.trim().toLowerCase();
  if (!validName(name)) {
    throw new ApiError(
      400,
      `${JSON.stringify(text)} is not a participant name: it must start with a letter, hold only letters, digits, \`-\` and \`_\`, be at most 64 characters, and not be \`all\``,
    );
  }
  return name;
}

interface StoredCard {
  path: string;
  title: string;
  source: string;
  git: FixtureCard["git"];
}

interface StoredProject {
  name: string;
  path: string;
  status: FixtureProject["status"];
  cards: StoredCard[];
  /** Whether the repository's ignore files ignore `doc/discussion/`. */
  ignoresDiscussions: boolean;
}

interface Subscriber {
  scope: StreamScope;
  handlers: StreamHandlers;
}

export interface FixtureOptions {
  /** The person's name in the settings; null to see the UI before it is set. Defaults to `jo`. */
  name?: string | null;
  /** The fixture clock, `YYYY-MM-DDTHH:MM`, for "the last day" and new sessions. Defaults to `FIXTURE_NOW`. */
  now?: string;
  /** Projects whose `discussion/` Git does not ignore, so creating a session there warns. */
  unignored?: string[];
}

/**
 * The client over in-memory fixture data, answering as the server does,
 * errors included. Writes change that data, so the composer and the editor
 * visibly work, and nothing needs a server. Its streams are simulated:
 * `push` writes an entry as an agent would, and every subscriber of the
 * project or the session receives it.
 */
export class FixtureClient implements TabClient {
  readonly source = "fixtures";
  private projectList: StoredProject[];
  private readonly discussionList: FixtureDiscussion[];
  private name: string | null;
  private readonly now: string;
  private subscribers = new Set<Subscriber>();
  private readonly hives: Record<string, Hive>;
  private readonly boardsByProject: Record<string, Board[]>;

  constructor(options: FixtureOptions = {}) {
    const unignored = options.unignored ?? [];
    this.projectList = clone(fixtureProjects()).map((p) => ({
      name: p.name,
      path: p.path,
      status: p.status,
      cards: p.vault.map((c) => ({ path: c.path, title: c.title, source: sourceOf(c), git: c.git })),
      ignoresDiscussions: !unignored.includes(p.name),
    }));
    this.discussionList = clone(fixtureDiscussions());
    this.name = options.name === undefined ? FIXTURE_NAME : options.name;
    this.now = options.now ?? FIXTURE_NOW;
    this.hives = clone(fixtureHives());
    this.boardsByProject = clone(fixtureBoards());
  }

  private person(): string {
    if (this.name === null) {
      throw new ApiError(409, `the person's name is not set; set it with \`${SET_NAME_COMMAND}\``);
    }
    return this.name;
  }

  private registered(name: string): StoredProject {
    const p = this.projectList.find((x) => x.name === name);
    if (p === undefined) throw new ApiError(404, `no project named ${JSON.stringify(name)} is registered`);
    return p;
  }

  /** A project that can be read, as the server's `Workspace::project` requires. */
  private open(name: string): StoredProject {
    const p = this.registered(name);
    if (p.status === "missing") throw new ApiError(409, `project ${name} is missing: ${p.path} is not a directory`);
    if (p.status === "no-vault") throw new ApiError(409, `project ${name} has no vault at its root or in doc/`);
    return p;
  }

  private sessionsOf(project: string): FixtureDiscussion[] {
    return this.discussionList.filter((d) => d.project === project).sort((a, b) => (a.discussion.id < b.discussion.id ? 1 : -1));
  }

  private session(project: string, id: string): FixtureDiscussion {
    const d = this.sessionsOf(this.open(project).name).find((x) => x.discussion.id === id);
    if (d === undefined) throw new ApiError(404, `no discussion named ${JSON.stringify(id)}`);
    return d;
  }

  private waitingIn(d: FixtureDiscussion): number | null {
    return this.name === null ? null : waitingOn(d.events, this.name).length;
  }

  private inboxOf(project: string, person: string): InboxItem[] {
    return this.sessionsOf(project)
      .flatMap((d) => waitingOn(d.events, person).map((e) => ({ ...e, project, discussion_title: d.discussion.title })))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1));
  }

  /** The discussions with an entry in the last day by the fixture clock, newest first, as the server's `activity`. */
  private recentOf(project: string): RecentSession[] {
    const since = addMinutes(this.now, -24 * 60);
    return this.sessionsOf(project)
      .map((d) => ({ d, last: latest(d.events) }))
      .filter((x): x is { d: FixtureDiscussion; last: string } => x.last !== null && x.last >= since)
      .sort((a, b) => (a.last !== b.last ? (a.last < b.last ? 1 : -1) : a.d.discussion.id < b.d.discussion.id ? -1 : 1))
      .map(({ d }) => ({ id: d.discussion.id, title: d.discussion.title, agents: d.discussion.roster.filter((m) => m.kind === "agent").length }));
  }

  private toProject(p: StoredProject): Project {
    const base = { name: p.name, path: p.path, vault: p.status === "ok" ? `${p.path}/doc` : null, status: p.status };
    if (p.status !== "ok") return { ...base, waiting: null, last_entry_at: null, recent_sessions: [] };
    return {
      ...base,
      waiting: this.name === null ? null : this.inboxOf(p.name, this.name).length,
      last_entry_at: latest(this.sessionsOf(p.name).flatMap((d) => d.events)),
      recent_sessions: this.recentOf(p.name),
    };
  }

  private detailOf(d: FixtureDiscussion): DiscussionDetail {
    const files = [...new Set(d.events.map((e) => e.source.path))].map((path) => {
      const mine = d.events.filter((e) => e.source.path === path);
      const first = mine[0];
      return { path, line: first?.line ?? "agent", author: first?.author ?? "", bytes: 0, read: true, entries: mine.length };
    });
    return clone({
      ...d.discussion,
      layout: "current" as const,
      waiting_on: waitingOnList(d.discussion.summary),
      files,
      events: d.events.length,
      last_entry_at: latest(d.events),
      waiting: this.waitingIn(d),
    });
  }

  /** Delivers to every subscriber whose scope covers the session and the line. */
  private emit(project: string, discussion: string, line: Line | null, deliver: (h: StreamHandlers) => void) {
    for (const s of [...this.subscribers]) {
      if (s.scope.project !== project) continue;
      if ("discussion" in s.scope) {
        if (s.scope.discussion !== discussion) continue;
        if (line !== null && s.scope.line !== undefined && s.scope.line !== line) continue;
      }
      deliver(s.handlers);
    }
  }

  async health(): Promise<Health> {
    return { name: "tab", version: FIXTURE_VERSION, mode: "local" };
  }

  async settings(): Promise<Settings> {
    return { name: this.name };
  }

  async saveSettings(request: SettingsRequest): Promise<Settings> {
    if (!validName(request.name)) {
      throw new ApiError(
        400,
        `${JSON.stringify(request.name)} is not a valid person name: it must start with a lowercase letter, hold only lowercase letters, digits, \`-\` and \`_\`, be at most 64 characters, and not be \`all\``,
      );
    }
    this.name = request.name;
    return { name: this.name };
  }

  async projects(): Promise<Project[]> {
    return this.projectList.map((p) => this.toProject(p));
  }

  async addProject(request: AddProjectRequest): Promise<Project> {
    const path = request.path.trim().replace(/\/+$/, "");
    if (!path.startsWith("/")) throw new ApiError(400, "`path` must be absolute");
    const name = request.name ?? path.split("/").pop() ?? path;
    if (this.projectList.some((p) => p.path === path)) throw new ApiError(400, `${path} is already registered`);
    if (this.projectList.some((p) => p.name === name)) throw new ApiError(400, `a project named ${name} is already registered`);
    const project: StoredProject = {
      name,
      path,
      status: "ok",
      cards: [{ path: "index.hmd", title: name, git: "new", source: `# ${name}\n` }],
      ignoresDiscussions: true,
    };
    this.projectList.push(project);
    return this.toProject(project);
  }

  async removeProject(project: string): Promise<Project> {
    const p = this.registered(project);
    const view = this.toProject(p);
    this.projectList = this.projectList.filter((x) => x !== p);
    return view;
  }

  async inbox(): Promise<InboxItem[]> {
    const person = this.person();
    return this.projectList
      .filter((p) => p.status === "ok")
      .flatMap((p) => this.inboxOf(p.name, person))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }

  async projectInbox(project: string): Promise<InboxItem[]> {
    const p = this.open(project);
    return clone(this.inboxOf(p.name, this.person()));
  }

  async agentInbox(project: string, agent: string, discussion?: string): Promise<InboxItem[]> {
    const p = this.open(project);
    return clone(
      this.sessionsOf(p.name)
        .filter((d) => discussion === undefined || d.discussion.id === discussion)
        .flatMap((d) => waitingOnAgent(d.events, agent).map((e) => ({ ...e, project: p.name, discussion_title: d.discussion.title })))
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1)),
    );
  }

  private waitingOf(project: string): WaitingList[] {
    return this.sessionsOf(project)
      .map((d) => ({ project, discussion: d.discussion.id, discussion_title: d.discussion.title, items: waitingOnList(d.discussion.summary) }))
      .filter((w) => w.items.length > 0);
  }

  async waiting(): Promise<WaitingList[]> {
    return this.projectList.filter((p) => p.status === "ok").flatMap((p) => this.waitingOf(p.name));
  }

  async projectWaiting(project: string): Promise<WaitingList[]> {
    return this.waitingOf(this.open(project).name);
  }

  async discussions(project: string): Promise<DiscussionSummary[]> {
    return this.sessionsOf(this.open(project).name).map((d) => ({
      id: d.discussion.id,
      title: d.discussion.title,
      goal: d.discussion.goal,
      layout: "current",
      participants: clone(d.discussion.roster),
      events: d.events.length,
      diagnostics: d.discussion.diagnostics.length,
      last_entry_at: latest(d.events),
      waiting: this.waitingIn(d),
    }));
  }

  async createDiscussion(project: string, request: NewDiscussionRequest): Promise<CreatedDiscussion> {
    const p = this.open(project);
    const person = this.person();
    const slug = slugify(request.slug);
    const goal = request.goal.split(/\s+/).filter((w) => w !== "").join(" ");
    if (goal === "") throw new ApiError(400, "`goal` must not be empty");
    if (/^[#|`~\-*>]/.test(goal)) throw new ApiError(400, "`goal` must be a paragraph of text, not a heading, a table, a list or code");
    let title = capitalised(slug.replaceAll("-", " "));
    if (request.title !== undefined) {
      title = request.title.trim();
      if (title === "") throw new ApiError(400, "`title` must not be empty");
      if (/[\r\n]/.test(title)) throw new ApiError(400, "`title` must be one line");
    }
    const orchestrator = request.orchestrator === undefined ? null : agentName(request.orchestrator);
    if (orchestrator === person) throw new ApiError(400, `${person} is the person; the orchestrator is an agent with a name of its own`);

    const today = this.now.slice(0, 10);
    const prefix = `${today}-${slug}-`;
    const used = this.sessionsOf(p.name)
      .map((d) => d.discussion.id)
      .filter((id) => id.startsWith(prefix) && /^\d{2}$/.test(id.slice(prefix.length)))
      .map((id) => Number(id.slice(prefix.length)));
    const counter = Math.max(0, ...used) + 1;
    if (counter > 99) throw new ApiError(409, `${today} already has 99 discussions on ${slug}; pick another slug`);
    const id = `${prefix}${String(counter).padStart(2, "0")}`;

    const created: FixtureDiscussion = {
      project: p.name,
      discussion: {
        id,
        title,
        goal,
        roster: [
          { name: capitalised(person), kind: "human", role: "decides", session: null },
          ...(orchestrator === null
            ? []
            : [{ name: capitalised(orchestrator), kind: "agent" as const, role: "orchestrator: assigns work, keeps the summary and the plan", session: null }]),
        ],
        summary: `# Summary\n\n## Current state\n\n${goal}\n\nNobody holds any paths yet.\n\n### Waiting on\n\nNothing yet.\n\n## Log\n`,
        plan: null,
        diagnostics: [],
      },
      events: [],
    };
    this.discussionList.push(created);
    const warnings = p.ignoresDiscussions
      ? []
      : ["doc/discussion/ is not ignored by Git: discussions must never be committed; add `doc/discussion/` to the repository's .gitignore"];
    for (const s of [...this.subscribers]) {
      if (s.scope.project === p.name && !("discussion" in s.scope)) s.handlers.onDiscussion?.(id);
    }
    return { ...this.detailOf(created), folder: `doc/discussion/${id}`, warnings };
  }

  async discussion(project: string, id: string): Promise<DiscussionDetail> {
    return this.detailOf(this.session(project, id));
  }

  async events(project: string, id: string, line?: Line): Promise<Event[]> {
    const events = streamOrder(this.session(project, id).events);
    return clone(line === undefined ? events : events.filter((e) => e.line === line));
  }

  async postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event> {
    const session = this.session(project, id);
    const author = this.person();
    if (feedback.author !== undefined && feedback.author !== author) {
      throw new ApiError(403, `feedback is written as ${author}, the name in Tab's settings, not as ${JSON.stringify(feedback.author)}`);
    }
    const subject = feedback.subject.trim();
    if (subject === "") throw new ApiError(400, "`subject` must not be empty");
    const to = feedback.to.map((n) => n.trim());
    if (to.length === 0 || to.some((n) => n === "")) throw new ApiError(400, "`to` must name at least one participant");
    const re = feedback.re ?? null;
    const answered = re === null ? undefined : session.events.find((e) => e.id === re);
    if (re !== null && answered === undefined) throw new ApiError(400, `\`re\` names no event of ${id}: ${JSON.stringify(re)}`);
    const ordinal = session.events.filter((e) => e.author === author).length + 1;
    const last = latest(session.events);
    const event: Event = {
      id: `${id}/${author}/${ordinal}`,
      discussion: id,
      line: "human",
      author,
      ordinal,
      at: last === null ? this.now : addMinutes(last, 1),
      subject,
      to,
      re: answered?.id ?? null,
      re_text: answered === undefined ? null : reText(answered),
      kind: feedback.kind ?? "note",
      body: (feedback.body ?? "").trim(),
      source: { path: `feedback/${author}.hmd`, first_line: 0, last_line: 0 },
    };
    session.events.push(event);
    // The server's stream sees the person's file grow like any other.
    this.emit(project, id, "human", (h) => h.onEntry?.(clone(event)));
    return clone(event);
  }

  async joinPrompt(project: string, id: string, name: string, role: string): Promise<JoinPrompt> {
    const agent = agentName(name);
    const r = role.split(/\s+/).filter((w) => w !== "").join(" ");
    if (r === "") throw new ApiError(400, "`role` must not be empty");
    const d = this.session(project, id).discussion;
    const listed = d.roster.find((m) => m.name.toLowerCase() === agent);
    if (listed?.kind === "human") throw new ApiError(400, `${agent} is a person in the roster of ${id}; an agent needs a name of its own`);
    const shown = listed?.name ?? capitalised(agent);
    const folder = `doc/discussion/${id}`;
    const prompt = [
      `You are joining a discussion in the repository at ${this.open(project).path}, as the agent ${shown}, with the role: ${r}.`,
      `The discussion is "${d.title ?? id}", in the folder \`${folder}/\` (from the repository root).`,
      `Your name in it is \`${agent}\`. You write only in \`${folder}/${agent}.hmd\`.`,
      `Before writing anything, read \`${folder}/index.hmd\` and \`${folder}/summary.hmd\`, then the entries addressed to you, \`${shown}\`, or to \`all\`.`,
      `Decisions come only from the human line: the files under \`${folder}/feedback/\`.`,
      "Then write your first entry in your own file, addressed to the orchestrator: who you are, your role, and the runtime session you run in.",
    ].join("\n\n");
    return { prompt: `${prompt}\n` };
  }

  subscribe(scope: StreamScope, handlers: StreamHandlers): () => void {
    const subscriber: Subscriber = { scope, handlers };
    this.subscribers.add(subscriber);
    handlers.onStatus?.("connecting", false);
    queueMicrotask(() => {
      if (this.subscribers.has(subscriber)) handlers.onStatus?.("live", false);
    });
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  /**
   * Writes an agent's entry into a session, as an agent appending to its
   * file would, and delivers it to the streams. The fields left out are
   * filled as the reader would fill them.
   */
  push(project: string, discussion: string, entry: { author: string; subject: string; to: string[]; body?: string; at?: string; re?: string }): Event {
    const session = this.session(project, discussion);
    const author = entry.author.toLowerCase();
    const ordinal = session.events.filter((e) => e.author === author).length + 1;
    const last = latest(session.events);
    const answered = session.events.find((e) => e.id === entry.re);
    const event: Event = {
      id: `${discussion}/${author}/${ordinal}`,
      discussion,
      line: "agent",
      author,
      ordinal,
      at: entry.at ?? (last === null ? this.now : addMinutes(last, 1)),
      subject: entry.subject,
      to: entry.to,
      re: answered?.id ?? null,
      re_text: answered === undefined ? null : reText(answered),
      kind: null,
      body: entry.body ?? "",
      source: { path: `${author}.hmd`, first_line: 0, last_line: 0 },
    };
    session.events.push(event);
    this.emit(project, discussion, "agent", (h) => h.onEntry?.(clone(event)));
    return clone(event);
  }

  /** Reports a diagnostic on a session's streams, as when an agent rewrites an entry. */
  pushDiagnostic(project: string, discussion: string, diagnostic: Diagnostic): void {
    this.session(project, discussion).discussion.diagnostics.push(clone(diagnostic));
    this.emit(project, discussion, null, (h) => h.onDiagnostic?.({ discussion, ...clone(diagnostic) }));
  }

  /** Drops every stream and opens them again, as after the server restarts. */
  dropStreams(): void {
    const all = [...this.subscribers];
    for (const s of all) s.handlers.onStatus?.("reconnecting", false);
    queueMicrotask(() => {
      for (const s of all) if (this.subscribers.has(s)) s.handlers.onStatus?.("live", true);
    });
  }

  async cards(project: string): Promise<CardListItem[]> {
    return this.open(project)
      .cards.map((c) => ({ path: c.path, name: nameOf(c.path), title: c.title, git: c.git }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async sources(project: string): Promise<VaultSources> {
    return { autodiscovery: true, mode: "both", cards: this.open(project).cards.map(({ path, source }) => ({ path, source })) };
  }

  async card(project: string, path: string): Promise<Card> {
    const cards = this.open(project).cards;
    const card = cards.find((c) => c.path === path);
    if (card === undefined) throw new ApiError(404, `no card ${path}`);
    const references = linksIn(card.source).map((href) => {
      const target = resolveCardLink(card.path, href);
      return {
        raw: href,
        page: href,
        embed: false,
        line: 0,
        column: 0,
        target: target !== null && cards.some((c) => c.path === target) ? { kind: "card" as const, path: target } : { kind: "no-card" as const },
      };
    });
    const backlinks = cards
      .filter((c) => c.path !== path)
      .flatMap((c) =>
        linksIn(c.source)
          .filter((h) => resolveCardLink(c.path, h) === path)
          .map((raw) => ({ source: c.path, raw, line: 0, column: 0 })),
      );
    return clone({ path: card.path, name: nameOf(card.path), title: card.title, source: card.source, references, backlinks, git: card.git });
  }

  async saveCard(project: string, path: string, source: string): Promise<Card> {
    const p = this.open(project);
    if (!path.endsWith(".hmd")) throw new ApiError(400, `refused ${JSON.stringify(path)}: not a card`, "not-a-card-extension");
    let card = p.cards.find((c) => c.path === path);
    if (card === undefined) {
      card = { path, title: nameOf(path), source: "", git: "new" };
      p.cards.push(card);
    }
    if (card.source !== source) {
      card.source = source;
      if (card.git === "clean") card.git = "modified";
      const heading = /^#\s+(.+)$/m.exec(source)?.[1];
      card.title = heading === undefined ? nameOf(path) : heading.trim();
    }
    return this.card(project, path);
  }

  async runCells(): Promise<RunAnswer> {
    throw new ApiError(409, "The prototype has no hql to run a cell with");
  }

  async draw(): Promise<Drawing> {
    return { failure: "The prototype draws no diagrams" };
  }

  async boards(project: string): Promise<Board[]> {
    return clone(this.boardsByProject[this.open(project).name] ?? []);
  }

  /** As the server's move: the issue's card takes the new column, and the cards below it make room. */
  async moveIssue(project: string, request: MoveIssueRequest): Promise<Board> {
    const p = this.open(project);
    const board = (this.boardsByProject[p.name] ?? []).find((b) => b.path === request.board);
    if (board === undefined) throw new ApiError(404, `no board ${request.board}`);
    const source = board.columns.find((c) => c.issues.some((i) => i.id === request.issue));
    const issue = source?.issues.find((i) => i.id === request.issue);
    if (source === undefined || issue === undefined) throw new ApiError(404, `no issue ${request.issue} on ${board.path}`);
    if (source.name !== request.from) {
      throw new ApiError(409, `issue ${issue.id} is in ${source.name} now, not in ${request.from}; look at the board again`);
    }
    const target = board.columns.find((c) => c.declared && c.name === request.to);
    if (target === undefined) throw new ApiError(409, `the board has no column ${request.to}`);
    if (target !== source && issue.archived) {
      throw new ApiError(409, `issue ${issue.id} is archived; move its file out of archive/ to work on it again`);
    }
    const rest = target.issues.filter((i) => i !== issue);
    const at = request.before === null ? rest.length : rest.findIndex((i) => i.id === request.before);
    if (at < 0) throw new ApiError(409, `issue ${request.before} is not in ${target.name} now; look at the board again`);
    if (target === source && !target.prioritized) return clone(board);

    source.issues = source.issues.filter((i) => i !== issue);
    if (target.prioritized) {
      target.issues = [...rest.slice(0, at), issue, ...rest.slice(at)];
      let last = Math.max(0, ...rest.slice(0, at).map((i) => i.priority ?? 0)) + 1;
      issue.priority = last;
      for (const below of rest.slice(at)) {
        if (below.priority === null || below.priority > last) break;
        below.priority = ++last;
      }
    } else {
      issue.priority = null;
      target.issues = [...rest, issue].sort((a, b) => b.id.localeCompare(a.id));
    }
    // The move mends a column the card had wrong.
    if (!source.declared) issue.checks = issue.checks.filter((c) => c.kind !== "broken-type");
    board.columns = board.columns.filter((c) => c.declared || c.issues.length > 0);
    for (const i of target.issues) {
      const card = p.cards.find((c) => c.path === i.card);
      const placed = card === undefined ? null : withPlace(card.source, target.name, i.priority);
      if (card === undefined || placed === null || placed === card.source) continue;
      card.source = placed;
      if (card.git === "clean") card.git = "modified";
    }
    return clone(board);
  }

  private hiveOf(project: string): Hive {
    const name = this.open(project).name;
    const hive = this.hives[name] ?? emptyHive();
    this.hives[name] = hive;
    return hive;
  }

  async hive(project: string): Promise<Hive> {
    return clone(this.hiveOf(project));
  }

  /** As the server's seed write: a slug, genome cards of this hive, and no seed of that name yet. */
  async createSeed(project: string, request: NewSeedRequest): Promise<Seed> {
    const hive = this.hiveOf(project);
    if (!hive.is_hive) throw new ApiError(409, `project ${project} is not a hive: it has no hive/index.hmd and no organisms/`);
    const name = request.name.trim();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 60) {
      throw new ApiError(400, `${JSON.stringify(request.name)} is not a seed name: use lowercase letters, digits and single hyphens, at most 60 characters`);
    }
    if (request.genomes.length === 0) throw new ApiError(400, "`genomes` must name at least one genome card");
    for (const path of request.genomes) {
      if (!hive.genomes.some((g) => g.path === path)) throw new ApiError(400, `${JSON.stringify(path)} is not a genome card of this hive`);
    }
    const path = `seeds/${name}.hmd`;
    if (hive.seeds.some((s) => s.path === path)) throw new ApiError(409, `the seed ${name} already exists at ${path}`);
    const seed: Seed = { path, name, genomes: [...new Set(request.genomes)], note: request.note.trim() };
    hive.seeds.push(seed);
    return clone(seed);
  }
}
