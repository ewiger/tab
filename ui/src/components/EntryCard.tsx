import type { Event } from "../api/types";
import { displayName, entryName, when } from "../lib/format";
import { Markdown } from "./Markdown";

/** A stable colour slot per participant, so each agent keeps its colour. */
export function whoClass(author: string): string {
  let h = 0;
  for (const ch of author) h = (h * 131 + ch.charCodeAt(0)) >>> 0;
  return `who-${h % 6}`;
}

interface Props {
  event: Event;
  /** The entry this one answers, when `re` resolved and it is loaded. */
  answers: Event | null;
  today: string | null;
  highlighted?: boolean;
  onReply?: (event: Event) => void;
  onJump?: (id: string) => void;
}

/**
 * One entry of a conversation. An agent entry and a person's feedback are
 * drawn differently on purpose: the human line sits on the other side, in
 * its own colour, labelled with its kind, so it is never read as an agent's.
 */
export function EntryCard({ event, answers, today, highlighted = false, onReply, onJump }: Props) {
  const human = event.line === "human";
  const reLabel = answers !== null ? entryName(answers) : event.re_text;
  const classes = ["entry", human ? "entry--human" : "entry--agent", human ? "" : whoClass(event.author), highlighted ? "entry--highlighted" : ""]
    .filter((c) => c !== "")
    .join(" ");

  return (
    <article className={classes} data-line={event.line} data-id={event.id} id={`entry-${event.id}`} aria-label={`${displayName(event.author)} ${when(event.at, today)}: ${event.subject}`}>
      <header className="entry__meta">
        <span className="entry__author">{displayName(event.author)}</span>
        <span className="entry__time">{when(event.at, today)}</span>
        {human && event.kind !== null && <span className={`kind kind--${event.kind}`}>{event.kind}</span>}
        <span className="entry__to">to {event.to.length === 0 ? "nobody" : event.to.join(", ")}</span>
        {reLabel !== null &&
          (answers !== null && onJump !== undefined ? (
            <button type="button" className="entry__re link-button" onClick={() => onJump(answers.id)}>
              re {reLabel}
            </button>
          ) : (
            <span className="entry__re">re {reLabel}</span>
          ))}
      </header>
      <h3 className="entry__subject">{event.subject}</h3>
      <div className="entry__body">
        <Markdown source={event.body} />
      </div>
      {onReply !== undefined && (
        <footer className="entry__actions">
          <button type="button" className="button button--quiet" onClick={() => onReply(event)} aria-label={`Reply to ${entryName(event)}`}>
            Reply
          </button>
        </footer>
      )}
    </article>
  );
}
