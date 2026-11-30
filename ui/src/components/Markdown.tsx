import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Reference } from "../api/types";
import { isExternal, resolveCardLink } from "../lib/paths";

interface Props {
  source: string;
  /** The card the source belongs to, so its relative links resolve. */
  cardPath?: string;
  /** The in-app address of a card the source links to. */
  cardHref?: (path: string) => string;
  /** The card's references as the server resolved them, such as `[[wiki/events]]`. */
  references?: readonly Reference[];
}

const CARD = "#tab-card/";
const UNRESOLVED = "#tab-unresolved/";

/** The text a `[[page|label]]` reference shows. */
function labelOf(raw: string): string {
  const inner = raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  const bar = inner.indexOf("|");
  return (bar < 0 ? inner : inner.slice(bar + 1)).replace(/[[\]]/g, "");
}

/**
 * Turns each reference the server resolved into a Markdown link Tab knows,
 * so a reference renders as a link to its card, and one that leads nowhere
 * as unresolved. Markdown has no syntax for them of its own.
 */
export function linkReferences(source: string, references: readonly Reference[]): string {
  let out = source;
  const seen = new Set<string>();
  for (const ref of references) {
    if (seen.has(ref.raw) || !/^!?\[\[/.test(ref.raw)) continue;
    seen.add(ref.raw);
    const href = ref.target.kind === "card" ? `${CARD}${encodeURI(ref.target.path)}` : `${UNRESOLVED}${ref.target.kind}`;
    out = out.split(ref.raw).join(`[${labelOf(ref.raw)}](${href})`);
  }
  return out;
}

/**
 * Renders untrusted HyperMarkDown. Raw HTML is dropped, never rendered. A
 * link to another card opens it in Tab; any other link opens outside Tab, in
 * a new window, only when the person follows it.
 */
export function Markdown({ source, cardPath, cardHref, references = [] }: Props) {
  const components: Components = {
    a({ href, children }) {
      const target = href ?? "";
      const fromReference = target.startsWith(CARD) ? decodeURI(target.slice(CARD.length)) : null;
      const card = fromReference ?? (cardPath === undefined ? null : resolveCardLink(cardPath, target));
      if (card !== null && cardHref !== undefined) {
        return (
          <a href={cardHref(card)} className="card-link">
            {children}
          </a>
        );
      }
      if (isExternal(target) && /^(https?|mailto):/i.test(target)) {
        return (
          <a href={target} target="_blank" rel="noopener noreferrer" className="external-link" title={target}>
            {children}
          </a>
        );
      }
      const why = target.startsWith(UNRESOLVED) ? `no single card: ${target.slice(UNRESOLVED.length)}` : target;
      return (
        <span className="unresolved-link" title={why}>
          {children}
        </span>
      );
    },
  };

  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {references.length === 0 ? source : linkReferences(source, references)}
      </ReactMarkdown>
    </div>
  );
}
