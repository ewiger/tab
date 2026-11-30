import type { TabClient } from "./client";
import { addMinutes, streamOrder, waitingOn } from "./derive";
import { ApiError, SET_NAME_COMMAND } from "./errors";
import type {
  AddProjectRequest,
  Card,
  CardListItem,
  DiscussionDetail,
  DiscussionSummary,
  Event,
  FeedbackRequest,
  Health,
  InboxItem,
  Line,
  Project,
  RegisteredProject,
  Settings,
} from "./types";
import type { FixtureDiscussion } from "../fixtures/build";
import { fixtureDiscussions } from "../fixtures/discussions";
import { FIXTURE_NAME, FIXTURE_NOW, FIXTURE_VERSION, fixtureProjects, type FixtureCard, type FixtureProject } from "../fixtures/projects";
import { linksIn, resolveCardLink } from "../lib/paths";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function latest(events: readonly Event[]): string | null {
  return events.reduce<string | null>((max, e) => (max === null || e.at > max ? e.at : max), null);
}

/** "Alice 22:31": how an entry is named in a `Re:` line. */
function reText(event: Event): string {
  return `${event.author.charAt(0).toUpperCase()}${event.author.slice(1)} ${event.at.slice(11, 16)}`;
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
}

export interface FixtureOptions {
  /** The person's name in the settings; null to see the UI before it is set. Defaults to `jo`. */
  name?: string | null;
}

/**
 * The client over in-memory fixture data, answering as the server does,
 * errors included. Writes change that data, so the composer and the editor
 * visibly work, and nothing needs a server.
 */
export class FixtureClient implements TabClient {
  readonly source = "fixtures";
  private projectList: StoredProject[];
  private readonly discussionList: FixtureDiscussion[];
  private readonly name: string | null;

  constructor(options: FixtureOptions = {}) {
    this.projectList = clone(fixtureProjects()).map((p) => ({
      name: p.name,
      path: p.path,
      status: p.status,
      cards: p.vault.map((c) => ({ path: c.path, title: c.title, source: sourceOf(c), git: c.git })),
    }));
    this.discussionList = clone(fixtureDiscussions());
    this.name = options.name === undefined ? FIXTURE_NAME : options.name;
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

  private registeredView(p: StoredProject): RegisteredProject {
    return { name: p.name, path: p.path, vault: p.status === "ok" ? `${p.path}/doc` : null, status: p.status };
  }

  private toProject(p: StoredProject): Project {
    const waiting = p.status === "ok" && this.name !== null ? this.inboxOf(p.name, this.name).length : null;
    return { ...this.registeredView(p), waiting };
  }

  async health(): Promise<Health> {
    return { name: "tab", version: FIXTURE_VERSION };
  }

  async settings(): Promise<Settings> {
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
    };
    this.projectList.push(project);
    return this.toProject(project);
  }

  async removeProject(project: string): Promise<RegisteredProject> {
    const p = this.registered(project);
    this.projectList = this.projectList.filter((x) => x !== p);
    return this.registeredView(p);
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

  async discussion(project: string, id: string): Promise<DiscussionDetail> {
    const d = this.session(project, id);
    const files = [...new Set(d.events.map((e) => e.source.path))].map((path) => {
      const mine = d.events.filter((e) => e.source.path === path);
      const first = mine[0];
      return { path, line: first?.line ?? "agent", author: first?.author ?? "", bytes: 0, read: true, entries: mine.length };
    });
    return clone({
      ...d.discussion,
      layout: "current" as const,
      files,
      events: d.events.length,
      last_entry_at: latest(d.events),
      waiting: this.waitingIn(d),
    });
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
      at: last === null ? FIXTURE_NOW : addMinutes(last, 1),
      subject,
      to,
      re: answered?.id ?? null,
      re_text: answered === undefined ? null : reText(answered),
      kind: feedback.kind ?? "note",
      body: (feedback.body ?? "").trim(),
      source: { path: `feedback/${author}.hmd`, first_line: 0, last_line: 0 },
    };
    session.events.push(event);
    return clone(event);
  }

  async cards(project: string): Promise<CardListItem[]> {
    return this.open(project)
      .cards.map((c) => ({ path: c.path, name: nameOf(c.path), title: c.title, git: c.git }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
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
}
