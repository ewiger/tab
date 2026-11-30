import { SET_NAME_COMMAND } from "../api/errors";
import { useApp } from "../lib/app";
import { SetNameForm } from "../shell/StatusBanner";

export function Loading() {
  return (
    <p className="state state--loading" role="status">
      Loading…
    </p>
  );
}

/** A read that failed, with the server's own message. */
export function Failed({ error }: { error: string }) {
  return (
    <p className="state state--error" role="alert">
      Could not load this: {error}
    </p>
  );
}

/** What to do when Tab does not know the person's name yet. */
export function SetNamePrompt({ compact = false }: { compact?: boolean }) {
  const { recheck } = useApp();
  if (compact) {
    return (
      <p className="muted" role="note">
        Set your name to see what is waiting on you: <code>{SET_NAME_COMMAND}</code>.
      </p>
    );
  }
  return (
    <div className="set-name" role="note">
      <p>
        Tab does not know your name yet, so it cannot tell what is waiting on you or write your feedback. Set it here, or run{" "}
        <code>{SET_NAME_COMMAND}</code> with the name you write feedback as, such as <code>tab settings set name jo</code>.
      </p>
      <SetNameForm />
      <button type="button" className="button button--quiet button--small" onClick={recheck}>
        Check again
      </button>
    </div>
  );
}
