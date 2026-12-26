import { useState } from "react";
import { FEEDBACK_KINDS, type Event, type FeedbackKind } from "../api/types";
import { entryName, subjectFrom } from "../lib/format";

/** What the composer holds before it is sent. */
export interface Draft {
  /** A participant's name, or `all`. */
  to: string;
  /** The identifier of the answered entry, or null. */
  re: string | null;
  kind: FeedbackKind;
  subject: string;
  body: string;
}

export function emptyDraft(to: string): Draft {
  return { to, re: null, kind: "note", subject: "", body: "" };
}

interface Props {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onSend: (draft: Draft) => Promise<void>;
  /** The names the person can address. */
  addressees: string[];
  /** The entries the person can answer. */
  answerable: Event[];
  /** The name the feedback is written as. */
  writesAs: string;
  /** Keep `To` and `Re` fixed, as when answering one inbox item. */
  fixedAddress?: boolean;
  onCancel?: () => void;
}

/** Writes the person's feedback: To, Re, Kind, Subject and the text. */
export function Composer({ draft, onChange, onSend, addressees, answerable, writesAs, fixedAddress = false, onCancel }: Props) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A subject left empty is taken from the text, so a quick message needs none.
  const subject = draft.subject.trim() === "" ? subjectFrom(draft.body) : draft.subject;
  const ready = subject !== "" && draft.body.trim() !== "" && draft.to !== "" && !sending;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });

  async function submit(e: { preventDefault(): void }) {
    e.preventDefault();
    if (!ready) return;
    setSending(true);
    setError(null);
    try {
      await onSend({ ...draft, subject });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  const toOptions = addressees.includes(draft.to) || draft.to === "" ? addressees : [draft.to, ...addressees];

  return (
    <form className="composer" onSubmit={submit} aria-label="Write feedback">
      <div className="composer__fields">
        <label className="field">
          <span className="field__label">To</span>
          <select value={draft.to} onChange={(e) => set({ to: e.target.value })} disabled={fixedAddress}>
            {toOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Re</span>
          <select value={draft.re ?? ""} onChange={(e) => set({ re: e.target.value === "" ? null : e.target.value })} disabled={fixedAddress}>
            <option value="">—</option>
            {answerable.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {entryName(ev)} · {ev.subject}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Kind</span>
          <select value={draft.kind} onChange={(e) => set({ kind: FEEDBACK_KINDS.find((k) => k === e.target.value) ?? "note" })} className={`kind-select kind-select--${draft.kind}`}>
            {FEEDBACK_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className="field field--grow">
          <span className="field__label">Subject</span>
          <input type="text" value={draft.subject} onChange={(e) => set({ subject: e.target.value })} placeholder={subject === "" ? "Optional: the first line is used" : subject} />
        </label>
      </div>
      <div className="composer__write">
        <textarea
          aria-label="Feedback text"
          value={draft.body}
          onChange={(e) => set({ body: e.target.value })}
          placeholder="Write feedback…"
          rows={3}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submit(e);
            }
          }}
        />
        <div className="composer__send">
          <span className="composer__as">as {writesAs}</span>
          {onCancel !== undefined && (
            <button type="button" className="button button--quiet" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="button button--primary" disabled={!ready} title={ready || sending ? undefined : "Write a message first"}>
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
      {error !== null && (
        <p className="composer__error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
