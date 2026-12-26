import type { Event } from "../api/types";

/** `alice` is shown as `Alice`. */
export function displayName(author: string): string {
  return author.charAt(0).toUpperCase() + author.slice(1);
}

/** `HH:MM` of a `YYYY-MM-DDTHH:MM` time. */
export function hhmm(at: string): string {
  return at.slice(11, 16);
}

/** The day of a `YYYY-MM-DDTHH:MM` time. */
export function day(at: string): string {
  return at.slice(0, 10);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `22:31` when on `today`, `28 Nov 22:31` otherwise. */
export function when(at: string, today: string | null): string {
  if (today !== null && day(at) === today) return hhmm(at);
  const month = MONTHS[Number(at.slice(5, 7)) - 1] ?? at.slice(5, 7);
  return `${Number(at.slice(8, 10))} ${month} ${hhmm(at)}`;
}

/** How an entry is named in a `Re:` line: `Alice 22:31`. */
export function entryName(event: Event): string {
  return `${displayName(event.author)} ${hhmm(event.at)}`;
}

/** The first lines of a body, as plain text for a preview. */
export function preview(body: string, max = 160): string {
  const text = body
    .replace(/[`*_>#]/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The short name of a session: `2026-11-30-ui-shell-01` is `ui-shell-01`. */
export function shortSession(id: string): string {
  return /^\d{4}-\d{2}-\d{2}-/.test(id) ? id.slice(11) : id;
}

/** The longest subject taken from a text. */
const SUBJECT_MAX = 60;

/**
 * A subject for a text written without one: its first line that says
 * something, without Markdown's leading marks, cut at a word. Empty when the
 * text holds none.
 */
export function subjectFrom(body: string): string {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw
      .replace(/^[\s>#*+-]+/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    const chars = [...line];
    if (chars.length <= SUBJECT_MAX) return line;
    const cut = chars.slice(0, SUBJECT_MAX - 1).join("");
    const space = cut.lastIndexOf(" ");
    return `${(space > SUBJECT_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
  }
  return "";
}
