import { useState } from "react";
import type { TabClient } from "../api/client";
import { useAsync } from "../lib/app";
import { displayName, hhmm, shortSession } from "../lib/format";
import { hrefFor } from "../lib/router";
import { usePopover } from "./usePopover";

interface Hit {
  key: string;
  kind: "card" | "session" | "event" | "project";
  label: string;
  detail: string;
  href: string;
  text: string;
}

/** Everything one project offers to search: its cards, sessions and events. */
async function projectIndex(client: TabClient, project: string): Promise<Hit[]> {
  const [cards, sessions] = await Promise.all([client.cards(project), client.discussions(project)]);
  const events = (await Promise.all(sessions.map((s) => client.events(project, s.id)))).flat();
  return [
    ...cards.map((c) => ({
      key: `c:${c.path}`,
      kind: "card" as const,
      label: c.title,
      detail: c.path,
      href: hrefFor({ screen: "knowledge", project, path: c.path }),
      text: `${c.title} ${c.path}`,
    })),
    ...sessions.map((s) => ({
      key: `s:${s.id}`,
      kind: "session" as const,
      label: shortSession(s.id),
      detail: s.goal ?? s.title ?? "",
      href: hrefFor({ screen: "session", project, id: s.id, entry: null, tab: "conversation" }),
      text: `${s.id} ${s.title ?? ""} ${s.goal ?? ""}`,
    })),
    ...events.map((e) => ({
      key: `e:${e.id}`,
      kind: "event" as const,
      label: e.subject,
      detail: `${displayName(e.author)} ${hhmm(e.at)} · ${shortSession(e.discussion)}`,
      href: hrefFor({ screen: "session", project, id: e.discussion, entry: e.id, tab: "conversation" }),
      text: `${e.subject} ${e.body} ${e.author}`,
    })),
  ];
}

/** On the hub view: the projects themselves. */
async function hubIndex(client: TabClient): Promise<Hit[]> {
  const projects = await client.projects();
  return projects
    .filter((p) => p.status === "ok")
    .map((p) => ({
      key: `p:${p.name}`,
      kind: "project" as const,
      label: p.name,
      detail: p.path,
      href: hrefFor({ screen: "inbox", project: p.name }),
      text: `${p.name} ${p.path}`,
    }));
}

/** The top bar's search: one project's cards, sessions and events, or every project. */
export function Search({ project }: { project: string | null }) {
  const [query, setQuery] = useState("");
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const active = query.trim().length >= 2;
  const index = useAsync((c) => (active ? (project === null ? hubIndex(c) : projectIndex(c, project)) : Promise.resolve([])), [project, active]);
  const needle = query.trim().toLowerCase();
  const hits = index.state === "ok" && active ? index.value.filter((h) => h.text.toLowerCase().includes(needle)).slice(0, 8) : [];

  return (
    <div className="search" ref={ref}>
      <input
        id="tab-search"
        type="search"
        className="search__input"
        placeholder={project === null ? "Search all projects" : "Search cards, sessions, events"}
        aria-label="Search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setQuery("");
            e.currentTarget.blur();
          }
        }}
      />
      {open && active && (
        <div className="popover search__results" role="listbox" aria-label="Search results">
          {hits.length === 0 ? (
            <p className="popover__empty muted">Nothing matches “{query.trim()}”.</p>
          ) : (
            hits.map((h) => (
              <a
                key={h.key}
                href={h.href}
                role="option"
                aria-selected="false"
                className="popover__item search__hit"
                onClick={() => {
                  setOpen(false);
                  setQuery("");
                }}
              >
                <span className={`tag tag--${h.kind}`}>{h.kind}</span>
                <span className="search__label">{h.label}</span>
                <span className="search__detail muted">{h.detail}</span>
              </a>
            ))
          )}
        </div>
      )}
    </div>
  );
}
