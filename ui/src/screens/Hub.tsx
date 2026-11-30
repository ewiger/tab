import { useState, type FormEvent } from "react";
import type { Project } from "../api/types";
import { useApp, useAsync } from "../lib/app";
import { day, displayName, shortSession, when } from "../lib/format";
import { hrefFor } from "../lib/router";
import { Loading, Failed } from "./common";

/** Waiting first, then by the time of the last entry. */
export function hubOrder(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) => {
    const wa = a.waiting > 0 ? 1 : 0;
    const wb = b.waiting > 0 ? 1 : 0;
    if (wa !== wb) return wb - wa;
    return (b.last_entry_at ?? "").localeCompare(a.last_entry_at ?? "");
  });
}

function ProjectCard({ project, today }: { project: Project; today: string | null }) {
  const { client, changed } = useApp();
  const [confirming, setConfirming] = useState(false);
  const broken = project.problem !== null;

  const body = (
    <>
      <div className="project-card__head">
        <span className="project-card__name">{project.name}</span>
        {project.waiting > 0 && (
          <span className="count count--strong" aria-label={`${project.waiting} waiting`}>
            {project.waiting}
          </span>
        )}
      </div>
      <div className="project-card__path">{project.path}</div>
      {broken ? (
        <div className="project-card__problem" role="note">
          {project.problem}
        </div>
      ) : project.recent_sessions.length > 0 ? (
        <ul className="project-card__sessions">
          {project.recent_sessions.map((s) => (
            <li key={s.discussion}>
              {shortSession(s.discussion)} · {s.agents} {s.agents === 1 ? "agent" : "agents"}
            </li>
          ))}
        </ul>
      ) : (
        <div className="project-card__quiet muted">
          {project.waiting === 0 ? "nothing waiting, no session today" : "no session today"}
        </div>
      )}
      <div className="project-card__last muted">
        {project.last_entry_at === null ? "no entries yet" : `last entry ${when(project.last_entry_at, today)}`}
      </div>
    </>
  );

  return (
    <li className={`project-card${broken ? " project-card--broken" : ""}${project.waiting > 0 ? " project-card--waiting" : ""}`} data-project={project.id}>
      {broken ? (
        <div className="project-card__link" aria-disabled="true">
          {body}
        </div>
      ) : (
        <a className="project-card__link" href={hrefFor({ screen: "inbox", project: project.id })} aria-label={`Open ${project.name}`}>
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
                void client.removeProject(project.id).then(changed);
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
      </div>
    </li>
  );
}

function AddProject() {
  const { client, changed } = useApp();
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await client.addProject(path);
      setPath("");
      setOpen(false);
      changed();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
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
      <input autoFocus type="text" placeholder="~/code/my-project" value={path} onChange={(e) => setPath(e.target.value)} aria-label="Repository path" />
      <button type="submit" className="button button--primary" disabled={path.trim() === ""}>
        Add
      </button>
      <button type="button" className="button button--quiet" onClick={() => setOpen(false)}>
        Cancel
      </button>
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
  const projects = useAsync((c) => c.projects(), []);
  const inbox = useAsync((c) => c.inbox(), []);

  if (projects.state === "loading") return <Loading />;
  if (projects.state === "error") return <Failed error={projects.error} />;

  const ordered = hubOrder(projects.value);
  const latest = ordered.reduce<string | null>((m, p) => (p.last_entry_at !== null && (m === null || p.last_entry_at > m) ? p.last_entry_at : m), null);
  const today = latest === null ? null : day(latest);
  const entries = inbox.state === "ok" ? inbox.value.entries : [];

  return (
    <div className="hub">
      <section className="waiting-strip" aria-labelledby="waiting-heading">
        <h2 id="waiting-heading" className="section-title">
          Waiting on you <span className="section-title__count" data-testid="hub-waiting-total">· {entries.length}</span>
        </h2>
        {entries.length === 0 ? (
          <p className="muted">Nothing is waiting on you.</p>
        ) : (
          <ul className="waiting-list">
            {entries.map(({ project, event }) => (
              <li key={event.id} className="waiting-row">
                <span className="waiting-row__project">{project}</span>
                <span className="waiting-row__who">
                  {displayName(event.author)} · {when(event.at, today)}
                </span>
                <span className="waiting-row__subject">{event.subject}</span>
                <a className="button button--small" href={hrefFor({ screen: "session", project, id: event.discussion, entry: event.id, tab: "conversation" })}>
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
          <AddProject />
        </div>
        <ul className="project-grid">
          {ordered.map((p) => (
            <ProjectCard key={p.id} project={p} today={today} />
          ))}
        </ul>
      </section>
    </div>
  );
}
