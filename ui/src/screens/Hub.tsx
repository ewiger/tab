import { useState, type FormEvent } from "react";
import { localMinute, projectProblem } from "../api/derive";
import { errorMessage, isNameUnset } from "../api/errors";
import type { Project } from "../api/types";
import { useApp, useAsync } from "../lib/app";
import { day, displayName, shortSession, when } from "../lib/format";
import { usePoll } from "../lib/live";
import { hrefFor } from "../lib/router";
import { Loading, Failed, SetNamePrompt } from "./common";

/**
 * How often the hub reads `/api/projects` and `/api/inbox` again. The hub
 * polls rather than opening each project's stream: one request answers
 * every project's count, latest entry and recent sessions, while a stream
 * per project would hold one of the browser's few connections to the
 * server each (six over HTTP/1.1) and starve the hub's own requests once a
 * handful of projects are registered.
 */
export const HUB_POLL_MS = 5000;

/** Waiting first, then by the time of the last entry. */
export function hubOrder(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) => {
    const wa = (a.waiting ?? 0) > 0 ? 1 : 0;
    const wb = (b.waiting ?? 0) > 0 ? 1 : 0;
    if (wa !== wb) return wb - wa;
    return (b.last_entry_at ?? "").localeCompare(a.last_entry_at ?? "");
  });
}

function ProjectCard({ project, now }: { project: Project; now: string }) {
  const { client, changed } = useApp();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = projectProblem(project.status);
  const waiting = project.waiting ?? 0;
  const recent = project.recent_sessions;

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
      ) : recent.length > 0 ? (
        <ul className="project-card__sessions">
          {recent.map((s) => (
            <li key={s.id} title={s.title ?? undefined}>
              {shortSession(s.id)} · {s.agents} {s.agents === 1 ? "agent" : "agents"}
            </li>
          ))}
        </ul>
      ) : (
        <div className="project-card__quiet muted">{waiting === 0 ? "nothing waiting, no session today" : "no session today"}</div>
      )}
      {problem === null && (
        <div className="project-card__last muted">
          {project.last_entry_at === null ? "no entries yet" : `last entry ${when(project.last_entry_at, day(now))}`}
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
  const tick = usePoll(HUB_POLL_MS);
  const projects = useAsync((c) => c.projects(), [tick]);
  const inbox = useAsync((c) => c.inbox(), [tick]);
  const lists = useAsync((c) => c.waiting(), [tick]);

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
        {lists.state === "ok" && lists.value.length > 0 && (
          <div className="waiting-strip__summaries">
            <h3 className="panel-heading">From the summaries</h3>
            <ul className="summary-waiting summary-waiting--compact">
              {lists.value.map((w) => (
                <li key={`${w.project}/${w.discussion}`}>
                  <a href={hrefFor({ screen: "session", project: w.project, id: w.discussion, entry: null, tab: "summary" })} className="summary-waiting__source">
                    {w.project} · {shortSession(w.discussion)}
                  </a>
                  <ol>
                    {w.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ol>
                </li>
              ))}
            </ul>
          </div>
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
              <ProjectCard key={p.name} project={p} now={current} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
