import type { TabClient } from "./client";
import { streamOrder, waitingOn } from "./derive";
import type {
  Card,
  CardListItem,
  Discussion,
  DiscussionListItem,
  Event,
  FeedbackRequest,
  Health,
  Inbox,
  Line,
  Person,
  Project,
  WaitingOnList,
} from "./types";
import type { FixtureDiscussion } from "../fixtures/build";
import { fixtureDiscussions } from "../fixtures/discussions";
import {
  FIXTURE_NOW,
  FIXTURE_PERSON,
  FIXTURE_VERSION,
  fixtureProjects,
  type FixtureProject,
} from "../fixtures/projects";
import { linksIn, resolveCardLink } from "../lib/paths";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function notFound(what: string): Error {
  return new Error(`not found: ${what}`);
}

/** `YYYY-MM-DDTHH:MM` shifted by whole minutes, in the same notation. */
function addMinutes(at: string, minutes: number): string {
  const d = new Date(`${at}:00Z`);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}

function latest(events: readonly Event[]): string | null {
  return events.reduce<string | null>((max, e) => (max === null || e.at > max ? e.at : max), null);
}

/** "Alice 22:31": how an entry is named in a `Re:` line. */
function reText(event: Event): string {
  return `${event.author.charAt(0).toUpperCase()}${event.author.slice(1)} ${event.at.slice(11, 16)}`;
}

/**
 * The client over in-memory fixture data. Writes change that data, so the
 * composer and the editor visibly work, and nothing needs a server.
 */
export class FixtureClient implements TabClient {
  readonly source = "fixtures";
  private projectList: FixtureProject[];
  private readonly discussionList: FixtureDiscussion[];
  private readonly me: Person;

  constructor() {
    this.projectList = clone(fixtureProjects());
    this.discussionList = clone(fixtureDiscussions());
    this.me = clone(FIXTURE_PERSON);
  }

  private project(id: string): FixtureProject {
    const p = this.projectList.find((x) => x.id === id);
    if (p === undefined) throw notFound(`project ${id}`);
    return p;
  }

  private sessionsOf(project: string): FixtureDiscussion[] {
    return this.discussionList.filter((d) => d.project === project);
  }

  private session(project: string, id: string): FixtureDiscussion {
    const d = this.sessionsOf(project).find((x) => x.discussion.id === id);
    if (d === undefined) throw notFound(`discussion ${project}/${id}`);
    return d;
  }

  private projectInboxNow(project: string): Inbox {
    const sessions = this.sessionsOf(project);
    const entries = sessions
      .flatMap((d) => waitingOn(d.events, this.me.feedback_as))
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .map((event) => ({ project, event }));
    const waiting_on: WaitingOnList[] = sessions
      .filter((d) => d.discussion.waiting_on.length > 0)
      .map((d) => ({
        project,
        discussion: d.discussion.id,
        author: d.discussion.roster.find((m) => m.role.startsWith("orchestrator"))?.name ?? "",
        items: [...d.discussion.waiting_on],
      }));
    return { entries, waiting_on };
  }

  private toProject(p: FixtureProject): Project {
    const sessions = this.sessionsOf(p.id);
    const dayAgo = addMinutes(FIXTURE_NOW, -24 * 60);
    return {
      id: p.id,
      name: p.name,
      path: p.path,
      problem: p.problem,
      waiting: p.problem === null ? this.projectInboxNow(p.id).entries.length : 0,
      recent_sessions: sessions
        .filter((d) => (latest(d.events) ?? "") >= dayAgo)
        .map((d) => ({
          discussion: d.discussion.id,
          agents: d.discussion.roster.filter((m) => m.kind === "agent").length,
        })),
      last_entry_at: latest(sessions.flatMap((d) => d.events)),
    };
  }

  async health(): Promise<Health> {
    return { name: "tab", version: FIXTURE_VERSION };
  }

  async person(): Promise<Person> {
    return clone(this.me);
  }

  async projects(): Promise<Project[]> {
    return this.projectList.map((p) => this.toProject(p));
  }

  async addProject(path: string): Promise<Project> {
    const trimmed = path.trim().replace(/\/+$/, "");
    if (trimmed === "") throw new Error("a project needs a path");
    const name = trimmed.split("/").pop() ?? trimmed;
    if (this.projectList.some((p) => p.id === name)) throw new Error(`${name} is already registered`);
    const project: FixtureProject = {
      id: name,
      name,
      path: trimmed,
      problem: null,
      vault: [{ path: "index.hmd", title: name, git: "clean", frontmatter: {}, body: `# ${name}\n` }],
    };
    this.projectList.push(project);
    return this.toProject(project);
  }

  async removeProject(project: string): Promise<void> {
    this.project(project);
    this.projectList = this.projectList.filter((p) => p.id !== project);
  }

  async inbox(): Promise<Inbox> {
    const all = this.projectList
      .filter((p) => p.problem === null)
      .map((p) => this.projectInboxNow(p.id));
    return {
      entries: all.flatMap((i) => i.entries).sort((a, b) => (a.event.at < b.event.at ? 1 : -1)),
      waiting_on: all.flatMap((i) => i.waiting_on),
    };
  }

  async projectInbox(project: string): Promise<Inbox> {
    this.project(project);
    return clone(this.projectInboxNow(project));
  }

  async discussions(project: string): Promise<DiscussionListItem[]> {
    this.project(project);
    return this.sessionsOf(project)
      .map((d) => ({
        id: d.discussion.id,
        goal: d.discussion.goal,
        participants: d.discussion.roster.map((m) => m.name),
        last_entry_at: latest(d.events),
        waiting: waitingOn(d.events, this.me.feedback_as).length,
      }))
      .sort((a, b) => (a.id < b.id ? 1 : -1));
  }

  async discussion(project: string, id: string): Promise<Discussion> {
    return clone(this.session(project, id).discussion);
  }

  async events(project: string, id: string, line?: Line): Promise<Event[]> {
    const events = streamOrder(this.session(project, id).events);
    return clone(line === undefined ? events : events.filter((e) => e.line === line));
  }

  async postFeedback(project: string, id: string, feedback: FeedbackRequest): Promise<Event> {
    const session = this.session(project, id);
    if (feedback.author !== this.me.feedback_as) {
      throw new Error(`feedback must be written as ${this.me.feedback_as}`);
    }
    if (feedback.subject.trim() === "") throw new Error("feedback needs a subject");
    const author = feedback.author;
    const ordinal = session.events.filter((e) => e.author === author).length + 1;
    const answered = feedback.re === null ? undefined : session.events.find((e) => e.id === feedback.re);
    const last = latest(session.events);
    const event: Event = {
      id: `${id}/${author}/${ordinal}`,
      discussion: id,
      line: "human",
      author,
      ordinal,
      at: last === null ? FIXTURE_NOW : addMinutes(last, 1),
      subject: feedback.subject.trim(),
      to: feedback.to,
      re: answered?.id ?? null,
      re_text: answered === undefined ? null : reText(answered),
      kind: feedback.kind,
      body: feedback.body,
      source: { path: `discussion/${id}/feedback/${author}.hmd`, first_line: 0, last_line: 0 },
    };
    session.events.push(event);
    return clone(event);
  }

  async cards(project: string): Promise<CardListItem[]> {
    return this.project(project)
      .vault.map((c) => ({ path: c.path, title: c.title, git: c.git }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async card(project: string, path: string): Promise<Card> {
    const vault = this.project(project).vault;
    const card = vault.find((c) => c.path === path);
    if (card === undefined) throw notFound(`card ${path}`);
    const backlinks = vault
      .filter((c) => c.path !== path && linksIn(c.body).some((h) => resolveCardLink(c.path, h) === path))
      .map((c) => ({ path: c.path, title: c.title }));
    return clone({ ...card, backlinks });
  }

  async saveCard(project: string, path: string, body: string): Promise<Card> {
    const card = this.project(project).vault.find((c) => c.path === path);
    if (card === undefined) throw notFound(`card ${path}`);
    if (card.body !== body) {
      card.body = body;
      if (card.git === "clean") card.git = "modified";
      const heading = /^#\s+(.+)$/m.exec(body)?.[1];
      if (heading !== undefined) card.title = heading.trim();
    }
    return this.card(project, path);
  }
}
