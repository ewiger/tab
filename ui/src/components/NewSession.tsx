import { useState, type FormEvent } from "react";
import { localMinute } from "../api/derive";
import { errorMessage } from "../api/errors";
import { useApp } from "../lib/app";
import { navigate } from "../lib/router";

/** What a new session's form starts with. */
export interface SessionDraft {
  slug?: string;
  goal?: string;
  title?: string;
}

/**
 * Creates a session, as `tab discussion new` does: the folder, its
 * `index.hmd`, an empty summary and `feedback/`. Then opens it; the
 * server's warnings stay in view above the screen until dismissed. `initial`
 * is only what the form starts with; the person can change all of it.
 */
export function NewSession({ project, initial = {}, onClose }: { project: string; initial?: SessionDraft; onClose: () => void }) {
  const { client, changed, setNotice, now } = useApp();
  const [slug, setSlug] = useState(initial.slug ?? "");
  const [goal, setGoal] = useState(initial.goal ?? "");
  const [orchestrator, setOrchestrator] = useState("");
  const [title, setTitle] = useState(initial.title ?? "");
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
