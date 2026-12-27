import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { splitFrontmatter } from "../api/derive";
import type { Card, CardListItem, GitState } from "../api/types";
import { HyperCard, topLineOf } from "../hyper/HyperCard";
import { useVault } from "../hyper/vault";
import { useApp, useAsync } from "../lib/app";
import { dirname } from "../lib/paths";
import { hrefFor, navigate } from "../lib/router";
import { CodeCard, codePath } from "../code/CodeCard";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  cards: CardListItem[];
}

/** The vault's folders and cards, as a tree. */
export function buildTree(cards: readonly CardListItem[]): Folder {
  const root: Folder = { name: "", path: "", folders: [], cards: [] };
  for (const card of cards) {
    const parts = card.path.split("/");
    parts.pop();
    let node = root;
    for (const part of parts) {
      const path = node.path === "" ? part : `${node.path}/${part}`;
      let next = node.folders.find((f) => f.name === part);
      if (next === undefined) {
        next = { name: part, path, folders: [], cards: [] };
        node.folders.push(next);
      }
      node = next;
    }
    node.cards.push(card);
  }
  const sort = (f: Folder) => {
    f.folders.sort((a, b) => a.name.localeCompare(b.name));
    f.cards.sort((a, b) => a.path.localeCompare(b.path));
    f.folders.forEach(sort);
  };
  sort(root);
  return root;
}

function changedIn(folder: Folder): boolean {
  return folder.cards.some((c) => c.git !== undefined && c.git !== "clean") || folder.folders.some(changedIn);
}

function fileName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.hmd$/, "");
}

const GIT_LABEL: Record<GitState, string> = { clean: "clean", modified: "modified", new: "new, not committed" };

function Tree({ folder, project, selected, open, toggle }: { folder: Folder; project: string; selected: string; open: Set<string>; toggle: (path: string) => void }) {
  return (
    <ul className="tree__list">
      {folder.folders.map((f) => {
        const isOpen = open.has(f.path);
        return (
          <li key={f.path} className="tree__folder">
            <button type="button" className="tree__toggle" aria-expanded={isOpen} onClick={() => toggle(f.path)}>
              <span className="tree__caret" aria-hidden="true">
                {isOpen ? "▾" : "▸"}
              </span>
              {f.name}
              {!isOpen && changedIn(f) && <span className="git-dot" aria-label="has changes" />}
            </button>
            {isOpen && <Tree folder={f} project={project} selected={selected} open={open} toggle={toggle} />}
          </li>
        );
      })}
      {folder.cards.map((c) => (
        <li key={c.path}>
          <a
            className={`tree__card${c.path === selected ? " is-current" : ""}`}
            href={hrefFor({ screen: "knowledge", project, path: c.path })}
            aria-current={c.path === selected ? "page" : undefined}
            title={c.title}
          >
            {c.git !== undefined && c.git !== "clean" ? (
              <span className={`git-dot git-dot--${c.git}`} aria-label={GIT_LABEL[c.git]} />
            ) : (
              <span className="git-dot git-dot--none" aria-hidden="true" />
            )}
            {fileName(c.path)}
          </a>
        </li>
      ))}
    </ul>
  );
}

function CardPanel({ card, project, titles }: { card: Card; project: string; titles: Map<string, string> }) {
  const entries = splitFrontmatter(card.source).frontmatter;
  const sources = [...new Set(card.backlinks.map((b) => b.source))];
  return (
    <div className="card-panel">
      <h3 className="panel-heading">Backlinks</h3>
      {sources.length === 0 ? (
        <p className="muted small">No card links here.</p>
      ) : (
        <ul className="backlinks">
          {sources.map((source) => (
            <li key={source}>
              <a href={hrefFor({ screen: "knowledge", project, path: source })}>{titles.get(source) ?? source}</a>
              <span className="muted small"> {source}</span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="panel-heading">Frontmatter</h3>
      {entries.length === 0 ? (
        <p className="muted small">—</p>
      ) : (
        <dl className="frontmatter">
          {entries.map(([k, v], i) => (
            <div key={`${i}:${k}`}>
              <dt>{k}</dt>
              <dd className="frontmatter__value">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {card.git !== undefined && (
        <>
          <h3 className="panel-heading">Git</h3>
          <p className={`git-state git-state--${card.git}`}>
            <span className={`git-dot git-dot--${card.git}`} aria-hidden="true" /> {GIT_LABEL[card.git]}
          </p>
        </>
      )}
    </div>
  );
}

function CardView({ project, path, at, titles }: { project: string; path: string; at: string | undefined; titles: Map<string, string> }) {
  const { client, changed } = useApp();
  const card = useAsync((c) => c.card(project, path), [project, path]);
  const vault = useVault(project);
  // The line at the top of the card, kept from its text to its source and back.
  const line = useRef(1);
  const scroller = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Where the vault is in the project, while the card's text is in the code editor. It stays there from card to card.
  const [vaultAt, setVaultAt] = useState<string | null>(null);
  const inEditor = vaultAt === null ? null : vaultAt + path;
  const editorFailed = useCallback((why: string) => {
    setVaultAt(null);
    setError(`The editor did not open the card. ${why}`);
  }, []);

  useEffect(() => {
    setEditing(false);
    setError(null);
    line.current = 1;
    scroller.current?.scrollTo?.(0, 0);
  }, [path]);

  if (card.state === "loading") return <Workspace title="Card"><Loading /></Workspace>;
  if (card.state === "error") return <Workspace title="Card"><Failed error={card.error} /></Workspace>;
  const c = card.value;
  const body = splitFrontmatter(c.source).body;

  /** In the code editor when its server has the card, and else in a plain field. */
  async function edit() {
    setError(null);
    const vault = (await client.projects().catch(() => [])).find((p) => p.name === project)?.vault ?? null;
    const at = await codePath(project, vault, path);
    line.current = scroller.current === null ? 1 : topLineOf(scroller.current);
    if (at !== null) return setVaultAt(at.slice(0, at.length - path.length));
    setSource(c.source);
    setEditing(true);
  }

  /** Follows a link out of the text: to a card here, and to any other file in Code. */
  function leaveFor(file: string) {
    const card = vaultAt !== null && file.startsWith(vaultAt) && file.endsWith(".hmd");
    navigate(card ? { screen: "knowledge", project, path: file.slice(vaultAt.length) } : { screen: "code", project, path: file });
  }

  async function save() {
    setError(null);
    try {
      await client.saveCard(project, path, source);
      setEditing(false);
      changed();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Workspace title="Card" panel={<CardPanel card={c} project={project} titles={titles} />}>
      <article className={`card-view${inEditor === null ? "" : " card-view--source"}`}>
        <header className="card-view__head">
          <div>
            <p className="card-view__path muted">{c.path}</p>
            {!/^#\s/m.test(body) && <h1 className="card-view__title">{c.title}</h1>}
          </div>
          <div className="card-view__actions">
            {editing ? (
              <>
                <button type="button" className="button button--quiet" onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <button type="button" className="button button--primary" onClick={() => void save()}>
                  Save
                </button>
              </>
            ) : (
              <button type="button" className="button" onClick={() => (inEditor === null ? void edit() : setVaultAt(null))}>
                {inEditor === null ? "Edit" : "Preview"}
              </button>
            )}
          </div>
        </header>
        {error !== null && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {inEditor !== null ? (
          <CodeCard project={project} path={inEditor} line={line} onFailed={editorFailed} onLeft={changed} onOther={leaveFor} />
        ) : editing ? (
          <textarea className="card-editor" aria-label="Card source" value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false} />
        ) : (
          <div className="card-view__body" ref={scroller}>
            <HyperCard project={project} card={c} vault={vault} at={at} line={line} />
          </div>
        )}
      </article>
    </Workspace>
  );
}

/** The project's vault: the tree, a card, and its backlinks. */
export function Knowledge({ project, path, at }: { project: string; path: string | null; at?: string | undefined }) {
  const cards = useAsync((c) => c.cards(project), [project]);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const list = useMemo(() => (cards.state === "ok" ? cards.value : []), [cards]);
  const titles = useMemo(() => new Map(list.map((c) => [c.path, c.title])), [list]);
  const anyGit = list.some((c) => c.git !== undefined);
  const selected = path ?? list.find((c) => c.path === "index.hmd")?.path ?? list[0]?.path ?? null;

  useEffect(() => {
    if (selected === null) return;
    setOpen((prev) => {
      const next = new Set(prev);
      let dir = dirname(selected);
      while (dir !== "") {
        next.add(dir);
        dir = dirname(dir);
      }
      return next;
    });
  }, [selected]);

  const toggle = (p: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  return (
    <div className="knowledge">
      <nav className="tree" aria-label="Vault">
        {cards.state === "loading" && <Loading />}
        {cards.state === "error" && <Failed error={cards.error} />}
        {cards.state === "ok" && (
          <>
            <Tree folder={buildTree(list)} project={project} selected={selected ?? ""} open={open} toggle={toggle} />
            {anyGit && (
              <p className="tree__legend muted small">
                <span className="git-dot git-dot--modified" aria-hidden="true" /> changed since the last commit
              </p>
            )}
          </>
        )}
      </nav>
      {selected === null ? (
        <Workspace title="Card">
          <p className="muted">This vault has no cards.</p>
        </Workspace>
      ) : (
        <CardView project={project} path={selected} at={at} titles={titles} />
      )}
    </div>
  );
}
