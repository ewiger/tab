import { useState, type FormEvent } from "react";
import { localMinute } from "../api/derive";
import { errorMessage } from "../api/errors";
import { useApp, useAsync } from "../lib/app";
import { day, when, shortSession } from "../lib/format";
import { useLive } from "../lib/live";
import { hrefFor, navigate } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

/**
 * Creates a session, as `tab discussion new` does: the folder, its
 * `index.hmd`, an empty summary and `feedback/`. Then opens it; the
 * server's warnings stay in view above the screen until dismissed.
 */
function NewSession({ project, onClose }: { project: string; onClose: () => void }) {
  const { client, changed, setNotice, now } = useApp();
  const [slug, setSlug] = useState("");
  const [goal, setGoal] = useState("");
  const [orchestrator, setOrchestrator] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const ready = slug.trim() !== "" && goal.trim() !== "" && !saving;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      const created = await client.createDiscussion(project, {
        slug: slug.trim(),
        goal: goal.trim(),
        ...(orchestrator.trim() === "" ? {} : { orchestrator: orchestrator.trim() }),
        ...(title.trim() === "" ? {} : { title: title.trim() }),
      });
      setNotice(created.warnings.length === 0 ? null : { title: `${created.folder} was created, with a warning`, items: created.warnings });
      changed();
      navigate({ screen: "session", project, id: created.id, entry: null, tab: "conversation" });
    } catch (err: unknown) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <form className="new-session" onSubmit={submit} aria-label="New session">
      <h2 className="section-title">New session</h2>
      <div className="form-row">
        <label htmlFor="new-session-slug-input" className="field__label">
          Slug
        </label>
        <input
          id="new-session-slug-input"
          type="text"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder="ui-shell"
          autoFocus
          aria-describedby="new-session-slug"
        />
        <span id="new-session-slug" className="muted small">
          The folder takes today's date, the slug and a counter, such as <code>{localMinute(now()).slice(0, 10)}-ui-shell-01</code>.
        </span>
      </div>
      <label className="form-row">
        <span className="field__label">Goal</span>
        <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={3} placeholder="What the session is for, in one paragraph." />
      </label>
      <div className="form-row form-row--pair">
        <label>
          <span className="field__label">Orchestrator</span>
          <input type="text" value={orchestrator} onChange={(e) => setOrchestrator(e.target.value)} placeholder="optional, such as alice" />
        </label>
        <label>
          <span className="field__label">Title</span>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="optional; from the slug otherwise" />
        </label>
      </div>
      <div className="form-actions">
        <button type="submit" className="button button--primary" disabled={!ready}>
          Create
        </button>
        <button type="button" className="button button--quiet" onClick={onClose}>
          Cancel
        </button>
        {error !== null && (
          <span className="form-error" role="alert">
            {error}
          </span>
        )}
      </div>
    </form>
  );
}

/** The project's collaboration sessions, newest first. */
export function Sessions({ project }: { project: string }) {
  const live = useLive();
  const sessions = useAsync((c) => c.discussions(project), [project, live.revision]);
  const [creating, setCreating] = useState(false);

  if (sessions.state === "loading") return <Workspace title="Sessions"><Loading /></Workspace>;
  if (sessions.state === "error") return <Workspace title="Sessions"><Failed error={sessions.error} /></Workspace>;

  const latest = sessions.value.reduce<string | null>((m, s) => (s.last_entry_at !== null && (m === null || s.last_entry_at > m) ? s.last_entry_at : m), null);
  const today = latest === null ? null : day(latest);

  return (
    <Workspace title="Sessions">
      <div className="screen">
        <header className="screen__head screen__head--actions">
          <div>
            <h1>Sessions</h1>
            <p className="muted">Each session is a discussion folder: the agents' files, your feedback, a summary and a plan.</p>
          </div>
          {!creating && (
            <button type="button" className="button button--primary" onClick={() => setCreating(true)}>
              New session
            </button>
          )}
        </header>
        {creating && <NewSession project={project} onClose={() => setCreating(false)} />}
        {sessions.value.length === 0 ? (
          <p className="muted">No sessions yet.</p>
        ) : (
          <ul className="session-list">
            {sessions.value.map((s) => (
              <li key={s.id}>
                <a className="session-row" href={hrefFor({ screen: "session", project, id: s.id, entry: null, tab: "conversation" })}>
                  <div className="session-row__main">
                    <span className="session-row__name">{shortSession(s.id)}</span>
                    <span className="session-row__date muted">{s.id.slice(0, 10)}</span>
                    <span className="session-row__goal">{s.goal ?? s.title ?? ""}</span>
                  </div>
                  <div className="session-row__side">
                    <span className="session-row__who">{s.participants.map((p) => p.name).join(", ")}</span>
                    <span className="muted small">{s.last_entry_at === null ? "no entries" : `last entry ${when(s.last_entry_at, today)}`}</span>
                  </div>
                  <div className="session-row__count">
                    {s.waiting !== null && s.waiting > 0 && (
                      <span className="count count--strong" aria-label={`${s.waiting} waiting on you`}>
                        {s.waiting}
                      </span>
                    )}
                  </div>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Workspace>
  );
}
