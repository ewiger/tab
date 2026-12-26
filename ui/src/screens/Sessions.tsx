import { useState } from "react";
import { NewSession } from "../components/NewSession";
import { useAsync } from "../lib/app";
import { day, when, shortSession } from "../lib/format";
import { useLive } from "../lib/live";
import { hrefFor } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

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
