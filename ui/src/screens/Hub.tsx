import { useState, type FormEvent } from "react";
import type { TabClient } from "../api/client";
import { addMinutes, localMinute, projectProblem } from "../api/derive";
import { errorMessage, isNameUnset } from "../api/errors";
import type { DiscussionSummary, Project } from "../api/types";
import { useApp, useAsync } from "../lib/app";
import { day, displayName, shortSession, when } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Loading, Failed, SetNamePrompt } from "./common";

/** A project with what the hub shows of it beyond the registry: its sessions. */
export interface HubProject {
  project: Project;
  /** The project's discussions, or why they could not be read. */
  sessions: { ok: DiscussionSummary[] } | { error: string } | null;
  last_entry_at: string | null;
}

/**
 * The API lists projects without their sessions, so the hub reads each open
 * project's discussions for the sessions of the last day and the last entry.
 * One project that fails to read does not hide the others.
 */
async function hubProjects(client: TabClient): Promise<HubProject[]> {
  const projects = await client.projects();
  return Promise.all(
    projects.map(async (project): Promise<HubProject> => {
      if (project.status !== "ok") return { project, sessions: null, last_entry_at: null };
      try {
        const sessions = await client.discussions(project.name);
        const last = sessions.reduce<string | null>((m, s) => (s.last_entry_at !== null && (m === null || s.last_entry_at > m) ? s.last_entry_at : m), null);
        return { project, sessions: { ok: sessions }, last_entry_at: last };
      } catch (error: unknown) {
        return { project, sessions: { error: errorMessage(error) }, last_entry_at: null };
      }
    }),
  );
}

/** Waiting first, then by the time of the last entry. */
export function hubOrder(projects: readonly HubProject[]): HubProject[] {
  return [...projects].sort((a, b) => {
    const wa = (a.project.waiting ?? 0) > 0 ? 1 : 0;
    const wb = (b.project.waiting ?? 0) > 0 ? 1 : 0;
    if (wa !== wb) return wb - wa;
    return (b.last_entry_at ?? "").localeCompare(a.last_entry_at ?? "");
  });
}

function ProjectCard({ item, now }: { item: HubProject; now: string }) {
  const { client, changed } = useApp();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { project, sessions } = item;
  const problem = projectProblem(project.status);
  const waiting = project.waiting ?? 0;
  const dayAgo = addMinutes(now, -24 * 60);
  const recent = sessions !== null && "ok" in sessions ? sessions.ok.filter((s) => s.last_entry_at !== null && s.last_entry_at >= dayAgo) : [];

  const body = (
    <>
      <div className="project-card__head">
        <span className="project-card__name">{project.name}</span>
        {waiting > 0 && (
          <span className="count count--strong" aria-label={`${waiting} waiting`}>
            {waiting}
          </span>
        )}
      </div>
      <div className="project-card__path">{project.path}</div>
      {problem !== null ? (
        <div className="project-card__problem" role="note">
          {problem}
        </div>
      ) : sessions !== null && "error" in sessions ? (
        <div className="project-card__problem" role="note">
          {sessions.error}
        </div>
      ) : recent.length > 0 ? (
        <ul className="project-card__sessions">
          {recent.map((s) => {
            const agents = s.participants.filter((p) => p.kind === "agent").length;
            return (
              <li key={s.id}>
                {shortSession(s.id)} · {agents} {agents === 1 ? "agent" : "agents"}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="project-card__quiet muted">{waiting === 0 ? "nothing waiting, no session today" : "no session today"}</div>
      )}
      {problem === null && (
        <div className="project-card__last muted">
          {item.last_entry_at === null ? "no entries yet" : `last entry ${when(item.last_entry_at, day(now))}`}
        </div>
      )}
    </>
  );

  return (
    <li className={`project-card${problem !== null ? " project-card--broken" : ""}${waiting > 0 ? " project-card--waiting" : ""}`} data-project={project.name}>
      {problem !== null ? (
        <div className="project-card__link" aria-disabled="true">
          {body}
        </div>
      ) : (
        <a className="project-card__link" href={hrefFor({ screen: "inbox", project: project.name })} aria-label={`Open ${project.name}`}>
          {body}
        </a>
      )}
      <div className="project-card__actions">
        {confirming ? (
          <>
            <span className="muted small">Forget it? Its files stay.</span>
            <button
              type="button"
              className="button button--danger button--small"
              onClick={() => {
                setError(null);
                client.removeProject(project.name).then(changed, (err: unknown) => setError(errorMessage(err)));
              }}
            >
              Remove
            </button>
            <button type="button" className="button button--quiet button--small" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className="link-button small" onClick={() => setConfirming(true)}>
            Remove
          </button>
        )}
        {error !== null && (
          <span className="form-error small" role="alert">
            {error}
          </span>
        )}
      </div>
    </li>
  );
}

function AddProject({ startOpen = false }: { startOpen?: boolean }) {
  const { client, changed } = useApp();
  const [open, setOpen] = useState(startOpen);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await client.addProject({ path: path.trim() });
      setPath("");
      setOpen(startOpen);
      changed();
    } catch (err: unknown) {
      setError(errorMessage(err));
    }
  }

  if (!open) {
    return (
      <button type="button" className="button" onClick={() => setOpen(true)}>
        + Add project
      </button>
    );
  }
  return (
    <form className="add-project" onSubmit={submit}>
      <input
        autoFocus
        type="text"
        placeholder="/absolute/path/to/a/repository"
        value={path}
        onChange={(e) => setPath(e.target.value)}
        aria-label="Repository path"
      />
      <button type="submit" className="button button--primary" disabled={path.trim() === ""}>
        Add
      </button>
      {!startOpen && (
        <button type="button" className="button button--quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      )}
      {error !== null && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

/** The first screen: every project, and every inbox at once above them. */
export function Hub() {
  const { now } = useApp();
  const projects = useAsync(hubProjects, []);
  const inbox = useAsync((c) => c.inbox(), []);

  if (projects.state === "loading") return <Loading />;
  if (projects.state === "error") return <Failed error={projects.error} />;

  const ordered = hubOrder(projects.value);
  const current = localMinute(now());
  const today = day(current);
  const entries = inbox.state === "ok" ? inbox.value : [];
  const nameUnset = inbox.state === "error" && isNameUnset(inbox);

  return (
    <div className="hub">
      <section className="waiting-strip" aria-labelledby="waiting-heading">
        <h2 id="waiting-heading" className="section-title">
          Waiting on you{" "}
          {inbox.state === "ok" && (
            <span className="section-title__count" data-testid="hub-waiting-total">
              · {entries.length}
            </span>
          )}
        </h2>
        {nameUnset ? (
          <SetNamePrompt compact />
        ) : inbox.state === "error" ? (
          <Failed error={inbox.error} />
        ) : inbox.state === "loading" ? (
          <Loading />
        ) : entries.length === 0 ? (
          <p className="muted">Nothing is waiting on you.</p>
        ) : (
          <ul className="waiting-list">
            {entries.map((item) => (
              <li key={item.id} className="waiting-row">
                <span className="waiting-row__project">{item.project}</span>
                <span className="waiting-row__who">
                  {displayName(item.author)} · {when(item.at, today)}
                </span>
                <span className="waiting-row__subject">{item.subject}</span>
                <a
                  className="button button--small"
                  href={hrefFor({ screen: "session", project: item.project, id: item.discussion, entry: item.id, tab: "conversation" })}
                >
                  Open
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="projects-heading">
        <div className="section-head">
          <h2 id="projects-heading" className="section-title">
            Projects
          </h2>
          {ordered.length > 0 && <AddProject />}
        </div>
        {ordered.length === 0 ? (
          <div className="empty-projects">
            <p>
              No project is registered with Tab yet. Add a Git repository by its absolute path, or run <code>tab project add PATH</code>.
            </p>
            <AddProject startOpen />
          </div>
        ) : (
          <ul className="project-grid">
            {ordered.map((p) => (
              <ProjectCard key={p.project.name} item={p} now={current} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
