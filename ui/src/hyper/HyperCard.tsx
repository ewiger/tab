import type { Block, CellBlock, DocumentIR, EmbedBlock } from "@hypermarkdown/core";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { splitFrontmatter } from "../api/derive";
import type { Card } from "../api/types";
import { Markdown } from "../components/Markdown";
import { useApp, type Async } from "../lib/app";
import { hrefFor } from "../lib/router";
import { Loading } from "../screens/common";
import { fitHtml, type Links } from "./html";
import { Diagram } from "./Diagram";
import { runCell } from "./run";
import { lineOf, renderCard, type OpenVault } from "./vault";

const LinksContext = createContext<Links | null>(null);

/** Runs a cell of the card on show, by its place in it, and says what went wrong, or null. */
interface Runs {
  card: string;
  run: (index: number) => Promise<string | null>;
}
const RunContext = createContext<Runs | null>(null);

const Html = memo(function Html({ html, from }: { html: string; from: string }) {
  const links = useContext(LinksContext);
  const fitted = useMemo(() => (links === null ? "" : fitHtml(html, from, links)), [html, from, links]);
  // The renderer escapes the card's own HTML, so all of this is the renderer's.
  return <div className="hyper-block" dangerouslySetInnerHTML={{ __html: fitted }} />;
});

/** The part of a card another card shows, under a link to where it is written. */
function Embed({ block }: { block: EmbedBlock }) {
  const links = useContext(LinksContext);
  const [open, setOpen] = useState(true);
  const { target, resolution, document } = block;
  const fragment = target.fragment === null ? null : target.fragment.kind === "block" ? `^${target.fragment.value}` : target.fragment.value;
  const path = resolution.path;
  const name = `${path === null ? target.page : path.replace(/\.hmd$/, "")}${fragment === null ? "" : `#${fragment}`}`;
  return (
    <section className="hyper-embed" aria-label={`From ${name}`}>
      <header className="hyper-embed__head">
        {document !== null && (
          <button type="button" className="hyper-embed__toggle" aria-expanded={open} aria-label={open ? "Fold" : "Unfold"} onClick={() => setOpen(!open)}>
            {open ? "▾" : "▸"}
          </button>
        )}
        {path === null || links === null ? <span>{name}</span> : <a href={links.href(path, fragment ?? undefined)}>{name}</a>}
      </header>
      {document === null ? <p className="hyper-embed__failure">{block.failure}</p> : open && <Blocks blocks={document.blocks} from={document.path} />}
    </section>
  );
}

/** What there is to say about a cell's saved output, or null when it is as it should be. */
function stateOf({ output }: CellBlock): { text: string; tone: "stale" | "error" | "none" } | null {
  if (output === null) return { text: "no output saved", tone: "none" };
  if (!output.current) return { text: "stale: the code has changed since", tone: "stale" };
  if (output.status === "error") return { text: "failed", tone: "error" };
  if (output.status === "skipped") return { text: "skipped", tone: "none" };
  return null;
}

/** An HQL cell: the output saved in the card, and its code when asked for. It runs when Run is pressed and at no other time. */
function Cell({ block, from }: { block: CellBlock; from: string }) {
  const [code, setCode] = useState(false);
  const [running, setRunning] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const runs = useContext(RunContext);
  if (block.hidden) return null;
  // The cell of an embedded card is run where it is written.
  const canRun = runs !== null && runs.card === from;
  async function run() {
    setRunning(true);
    setTrouble(null);
    setTrouble((await runs?.run(block.index)) ?? null);
    setRunning(false);
  }
  const state = stateOf(block);
  return (
    <section className={`hyper-cell${state === null ? "" : ` hyper-cell--${state.tone}`}`} aria-label={`HQL cell ${block.id ?? block.index + 1}`} data-line={block.span.line}>
      <header className="hyper-cell__bar">
        <span className="hyper-cell__kind">
          {block.language}
          {block.id !== null && ` ${block.id}`}
        </span>
        {state !== null && <span className="hyper-cell__state">{state.text}</span>}
        <button type="button" className="button button--small button--quiet" aria-expanded={code} onClick={() => setCode(!code)}>
          {code ? "Hide code" : "Code"}
        </button>
        {canRun && (
          <button
            type="button"
            className="button button--small"
            disabled={running}
            title="Runs in a sandbox: it can read this project, but cannot write files, use the network or start programs. Tab saves the output in the card."
            onClick={() => void run()}
          >
            {running ? "Running…" : "Run"}
          </button>
        )}
      </header>
      {trouble !== null && (
        <p className="form-error hyper-cell__trouble" role="alert">
          {trouble}
        </p>
      )}
      {code && (
        <pre className="hyper-cell__source">
          <code>{block.source}</code>
        </pre>
      )}
      {block.output !== null && <Blocks blocks={block.output.blocks} from={from} />}
    </section>
  );
}

function Blocks({ blocks, from }: { blocks: readonly Block[]; from: string }) {
  return (
    <div className="hyper-blocks">
      {blocks.map((block) => {
        switch (block.kind) {
          case "html":
            return <Html key={block.key} html={block.html} from={from} />;
          case "embed":
            return <Embed key={block.key} block={block} />;
          case "cell":
            return <Cell key={block.key} block={block} from={from} />;
          case "diagram":
            return <Diagram key={block.key} block={block} />;
        }
      })}
    </div>
  );
}

/** Goes to the other end of a footnote: the nearest after its mark, and the nearest before its text. */
function followFootnote(e: MouseEvent<HTMLElement>): void {
  const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#fn"]');
  if (link === null) return;
  // The address after the `#` is Tab's route, so the browser must not take it.
  e.preventDefault();
  const id = (link.getAttribute("href") ?? "").slice(1);
  const ends = [...e.currentTarget.querySelectorAll("[id]")].filter((el) => el.id === id);
  const after = ends.filter((el) => (link.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  const end = id.startsWith("fnref") ? ends.filter((el) => !after.includes(el)).pop() : after[0];
  end?.scrollIntoView({ block: "center" });
}

/** The block a line of the card is in, embedded cards left out: their lines are their own. */
function elementAt(root: HTMLElement, line: number): Element | null {
  let found: Element | null = null;
  for (const el of root.querySelectorAll<HTMLElement>("[data-line]")) {
    if (el.closest(".hyper-embed") !== null || el.classList.contains("hmd-link")) continue;
    if (Number(el.dataset.line) > line) break;
    found = el;
  }
  return found;
}

/** The line of the card at the top of what scrolls it, or 1 at its beginning. */
export function topLineOf(scroller: HTMLElement): number {
  if (scroller.scrollTop < 8) return 1;
  const top = scroller.getBoundingClientRect().top;
  for (const el of scroller.querySelectorAll<HTMLElement>("[data-line]")) {
    if (el.closest(".hyper-embed") === null && el.getBoundingClientRect().bottom > top + 4) return Number(el.dataset.line);
  }
  return 1;
}

interface Shown {
  project: string;
  card: Card;
  /** The place in the card that the address names. */
  at?: string | undefined;
  /** The line to start at, for a card shown again after its source was. */
  line?: RefObject<number> | undefined;
}

function Rendered({ vault, card, project, at, line }: Shown & { vault: OpenVault }) {
  const { client, changed } = useApp();
  const root = useRef<HTMLDivElement>(null);
  const links = useMemo<Links>(
    () => ({
      href: (path, place) => hrefFor({ screen: "knowledge", project, path, ...(place === undefined ? {} : { at: place }) }),
      has: (path) => vault.workspace.documents.has(path),
    }),
    [vault, project],
  );
  const document = useMemo<DocumentIR | null>(() => {
    try {
      return renderCard(vault, card.path, card.source);
    } catch {
      return null;
    }
  }, [vault, card.path, card.source]);

  // Once for each place asked for, and not again when the card is read again.
  const went = useRef<string | null>(null);
  useEffect(() => {
    const place = at === undefined ? null : `${card.path}#${at}`;
    if (place === went.current) return;
    went.current = place;
    const line = at === undefined ? null : lineOf(vault, card.path, at);
    if (line !== null && root.current !== null) elementAt(root.current, line)?.scrollIntoView({ block: "start" });
  }, [vault, card.path, at]);

  useLayoutEffect(() => {
    if (root.current !== null && line !== undefined && line.current > 1) elementAt(root.current, line.current)?.scrollIntoView({ block: "start" });
  }, [line]);

  const runs = useMemo<Runs>(
    () => ({
      card: card.path,
      async run(index) {
        const trouble = await runCell(client, vault.core, project, card, index);
        if (trouble === null) changed();
        return trouble;
      },
    }),
    [client, changed, vault, project, card],
  );

  if (document === null) return <Plain card={card} project={project} />;
  return (
    <LinksContext value={links}>
    <RunContext value={runs}>
      <div className="markdown hyper" ref={root} onClick={followFootnote}>
        <Blocks blocks={document.blocks} from={document.path} />
      </div>
    </RunContext>
    </LinksContext>
  );
}

/** The card as plain Markdown, for when the vault cannot be read whole. */
function Plain({ card, project }: { card: Card; project: string }) {
  return (
    <Markdown
      source={splitFrontmatter(card.source).body}
      cardPath={card.path}
      references={card.references}
      cardHref={(path) => hrefFor({ screen: "knowledge", project, path })}
    />
  );
}

/**
 * A card as HyperMarkDown: with the cards it embeds, its maths, its diagrams,
 * its callouts and the saved outputs of its HQL cells.
 */
export function HyperCard({ vault, ...shown }: Shown & { vault: Async<OpenVault> }) {
  if (vault.state === "loading") return <Loading />;
  if (vault.state === "error") return <Plain card={shown.card} project={shown.project} />;
  return <Rendered vault={vault.value} {...shown} />;
}
