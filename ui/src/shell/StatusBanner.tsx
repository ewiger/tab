import { useState, type FormEvent } from "react";
import { SET_NAME_COMMAND, errorMessage } from "../api/errors";
import { useApp } from "../lib/app";

/** Sets the person's name through `PUT /api/settings`, as the command does. */
export function SetNameForm() {
  const { client, recheck } = useApp();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const name = value.trim();
    if (name === "") return;
    setSaving(true);
    setError(null);
    try {
      await client.saveSettings({ name });
      recheck();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="set-name-form" onSubmit={submit} aria-label="Set your name">
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="jo"
        aria-label="Your name"
        autoComplete="off"
        spellCheck={false}
      />
      <button type="submit" className="button button--primary button--small" disabled={value.trim() === "" || saving}>
        Set name
      </button>
      {error !== null && (
        <span className="form-error small" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

/** The warnings the server answered a write with, kept until dismissed. */
function NoticeBanner() {
  const { notice, setNotice } = useApp();
  if (notice === null) return null;
  return (
    <div className="status-banner status-banner--warning" role="alert" aria-label={notice.title}>
      <span>
        <strong>{notice.title}</strong>
        <ul className="status-banner__items">
          {notice.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </span>
      <button type="button" className="button button--small" onClick={() => setNotice(null)}>
        Dismiss
      </button>
    </div>
  );
}

/**
 * The lines under the top bar when Tab cannot work normally: the server
 * does not answer, or the person's name is not set; and what the server
 * warned about after a write.
 */
export function StatusBanner() {
  return (
    <>
      <Condition />
      <NoticeBanner />
    </>
  );
}

function Condition() {
  const { server, name, recheck } = useApp();

  if (server.state === "down") {
    return (
      <div className="status-banner status-banner--error" role="alert">
        <span>
          <strong>The Tab server is not reachable.</strong> {server.reason}
        </span>
        <button type="button" className="button button--small" onClick={recheck}>
          Try again
        </button>
      </div>
    );
  }
  if (name.state === "unset") {
    return (
      <div className="status-banner status-banner--warning" role="alert">
        <span>
          <strong>Your name is not set.</strong> Enter the name you write feedback as, in lowercase, or run <code>{SET_NAME_COMMAND}</code> and
          check again.
        </span>
        <span className="status-banner__actions">
          <SetNameForm />
          <button type="button" className="button button--quiet button--small" onClick={recheck}>
            Check again
          </button>
        </span>
      </div>
    );
  }
  if (name.state === "error") {
    return (
      <div className="status-banner status-banner--error" role="alert">
        <span>
          <strong>Tab's settings cannot be read.</strong> {name.error}
        </span>
        <button type="button" className="button button--small" onClick={recheck}>
          Try again
        </button>
      </div>
    );
  }
  return null;
}
