import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isExternal, resolveCardLink } from "../lib/paths";

interface Props {
  source: string;
  /** The card the source belongs to, so its relative links resolve. */
  cardPath?: string;
  /** The in-app address of a card the source links to. */
  cardHref?: (path: string) => string;
}

/**
 * Renders untrusted HyperMarkDown. Raw HTML is dropped, never rendered. A
 * link to another card opens it in Tab; any other link opens outside Tab, in
 * a new window, only when the person follows it.
 */
export function Markdown({ source, cardPath, cardHref }: Props) {
  const components: Components = {
    a({ href, children }) {
      const target = href ?? "";
      const card = cardPath === undefined ? null : resolveCardLink(cardPath, target);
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
      return (
        <span className="unresolved-link" title={target}>
          {children}
        </span>
      );
    },
  };

  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
