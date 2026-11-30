import { useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../api/errors";
import { useApp } from "../lib/app";

type Copied = "idle" | "copied" | "selected";

/**
 * Copies `text`: the Clipboard API where the page may use it, otherwise the
 * old `execCommand` on the selected box. Answers whether the text reached
 * the clipboard; when it did not, the box is left selected for the person.
 */
async function copy(text: string, box: HTMLTextAreaElement | null): Promise<boolean> {
  try {
    // `navigator.clipboard` exists only in a secure context, which
    // localhost is.
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (no permission, or the page is not focused): fall back.
  }
  if (box === null) return false;
  box.focus();
  box.select();
  try {
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  }
}

/**
 * Brings a new agent into the session: Tab cannot start one, so it makes
 * the join prompt, `GET .../join`, for the person to paste into a new
 * runtime session. Nothing is written until the agent writes its first entry.
 */
export function InviteAgent({ project, id }: { project: string; id: string }) {
  const { client } = useApp();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [prompt, setPrompt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<Copied>("idle");
  const box = useRef<HTMLTextAreaElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim() === "" || role.trim() === "") return;
    setError(null);
    setCopied("idle");
    try {
      setPrompt((await client.joinPrompt(project, id, name.trim(), role.trim())).prompt);
    } catch (err: unknown) {
      setPrompt(null);
      setError(errorMessage(err));
    }
  }

  async function onCopy() {
    if (prompt === null) return;
    setCopied((await copy(prompt, box.current)) ? "copied" : "selected");
  }

  if (!open) {
    return (
      <button type="button" className="button button--small invite__open" onClick={() => setOpen(true)}>
        Invite agent
      </button>
    );
  }

  return (
    <div className="invite">
      <h3 className="panel-heading">Invite an agent</h3>
      <form className="invite__form" onSubmit={submit} aria-label="Invite an agent">
        <label className="invite__field">
          <span className="field__label">Name</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="dave" autoComplete="off" spellCheck={false} />
        </label>
        <label className="invite__field">
          <span className="field__label">Role</span>
          <input type="text" value={role} onChange={(e) => setRole(e.target.value)} placeholder="the event parser" />
        </label>
        <div className="invite__actions">
          <button type="submit" className="button button--primary button--small" disabled={name.trim() === "" || role.trim() === ""}>
            Get the join prompt
          </button>
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => {
              setOpen(false);
              setPrompt(null);
              setError(null);
            }}
          >
            Close
          </button>
        </div>
        {error !== null && (
          <p className="form-error small" role="alert">
            {error}
          </p>
        )}
      </form>
      {prompt !== null && (
        <div className="invite__prompt">
          <p className="muted small">
            Paste this into a new Claude Code or Codex session, started in the repository. The agent reads the session's files, writes its first entry in
            its own file, and the orchestrator adds it to the roster.
          </p>
          <textarea ref={box} readOnly value={prompt} rows={10} aria-label="Join prompt" onFocus={(e) => e.currentTarget.select()} />
          <div className="invite__actions">
            <button type="button" className="button button--small" onClick={onCopy}>
              Copy
            </button>
            <span className="muted small" aria-live="polite">
              {copied === "copied" ? "Copied." : copied === "selected" ? "Selected: press Ctrl+C or ⌘C to copy." : ""}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
