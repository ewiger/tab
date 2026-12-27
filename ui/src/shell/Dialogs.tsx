import { useEffect, type ReactNode } from "react";
import { SET_NAME_COMMAND } from "../api/errors";
import { useApp } from "../lib/app";
import { HIVE_ENABLED } from "../lib/features";
import { displayName } from "../lib/format";

export const SHORTCUTS: { keys: string[]; does: string }[] = [
  { keys: ["/"], does: "Search" },
  { keys: ["g", "h"], does: "The hub view" },
  { keys: ["g", "b"], does: "Boards" },
  { keys: ["g", "k"], does: "Knowledge" },
  { keys: ["g", "c"], does: "Code" },
  { keys: ["g", "s"], does: "Sessions" },
  { keys: ["g", "i"], does: "Inbox" },
  { keys: ["g", "t"], does: "Status" },
  { keys: ["g", "a"], does: "The log of activity, in Status" },
  { keys: ["g", "g"], does: "Genome" },
  { keys: ["g", "v"], does: "Hive" },
  { keys: ["⌘", "B"], does: "Fold or open the menu" },
  { keys: ["⌘", "⌥", "B"], does: "Fold or open the chat" },
  { keys: ["⌘", "Enter"], does: "Send feedback from the composer" },
  { keys: ["?"], does: "This list" },
  { keys: ["Esc"], does: "Close a menu or a dialog" },
].filter((s) => HIVE_ENABLED || s.does !== "Hive");

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__head">
          <h2>{title}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal__body">{children}</div>
      </div>
    </div>
  );
}

function Settings() {
  const { person, theme, setTheme } = useApp();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <dl className="settings">
      <dt>Name</dt>
      <dd>{person === null ? "not set" : displayName(person)}</dd>
      <dt>Writes feedback as</dt>
      <dd>
        <code>{person ?? "—"}</code>
        <p className="muted small">
          The file under feedback/, and the name agents address. Change it with <code>{SET_NAME_COMMAND}</code>.
        </p>
      </dd>
      <dt>Theme</dt>
      <dd className="settings__theme">
        {(["light", "dark"] as const).map((t) => (
          <label key={t}>
            <input type="radio" name="theme" value={t} checked={theme === t} onChange={() => setTheme(t)} /> {t}
          </label>
        ))}
      </dd>
      <dt>Time zone of entries</dt>
      <dd>{zone}</dd>
    </dl>
  );
}

function Shortcuts() {
  return (
    <table className="shortcuts">
      <tbody>
        {SHORTCUTS.map((s) => (
          <tr key={s.does}>
            <td>
              {s.keys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </td>
            <td>{s.does}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Dialogs() {
  const { dialog, setDialog } = useApp();
  const close = () => setDialog(null);
  if (dialog === "settings") {
    return (
      <Modal title="Settings" onClose={close}>
        <Settings />
      </Modal>
    );
  }
  if (dialog === "shortcuts") {
    return (
      <Modal title="Keyboard shortcuts" onClose={close}>
        <Shortcuts />
      </Modal>
    );
  }
  return null;
}
