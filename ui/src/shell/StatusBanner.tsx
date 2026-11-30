import { SET_NAME_COMMAND } from "../api/errors";
import { useApp } from "../lib/app";

/**
 * The one line under the top bar when Tab cannot work normally: the server
 * does not answer, or the person's name is not set.
 */
export function StatusBanner() {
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
          <strong>Your name is not set.</strong> Run <code>{SET_NAME_COMMAND}</code> with the name you write feedback as, then check
          again.
        </span>
        <button type="button" className="button button--small" onClick={recheck}>
          Check again
        </button>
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
