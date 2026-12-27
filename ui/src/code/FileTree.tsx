import { useEffect, useMemo, useRef, useState } from "react";
import { hrefFor } from "../lib/router";
import type { Engine } from "./engine";

export interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: { name: string; path: string }[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** The project's files as folders, each with its folders first and by name. */
export function buildFolders(paths: readonly string[]): Folder {
  const root: Folder = { name: "", path: "", folders: [], files: [] };
  const known = new Map<string, Folder>([["", root]]);
  const folder = (path: string): Folder => {
    const have = known.get(path);
    if (have !== undefined) return have;
    const cut = path.lastIndexOf("/");
    const made: Folder = { name: path.slice(cut + 1), path, folders: [], files: [] };
    known.set(path, made);
    folder(path.slice(0, Math.max(cut, 0))).folders.push(made);
    return made;
  };
  for (const path of paths) {
    const cut = path.lastIndexOf("/");
    folder(path.slice(0, Math.max(cut, 0))).files.push({ name: path.slice(cut + 1), path });
  }
  for (const f of known.values()) {
    f.folders.sort(byName);
    f.files.sort(byName);
  }
  return root;
}

/** The folders that hold a file, from the outermost. */
export function foldersOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

function Level({ folder, project, current, open, toggle }: { folder: Folder; project: string; current: string | null; open: ReadonlySet<string>; toggle: (path: string) => void }) {
  return (
    <ul className="tree__list">
      {folder.folders.map((f) => (
        <li key={f.path}>
          <button type="button" className="tree__toggle" aria-expanded={open.has(f.path)} onClick={() => toggle(f.path)}>
            <span className="tree__caret" aria-hidden="true">
              {open.has(f.path) ? "▾" : "▸"}
            </span>
            {f.name}
          </button>
          {open.has(f.path) && <Level folder={f} project={project} current={current} open={open} toggle={toggle} />}
        </li>
      ))}
      {folder.files.map((f) => (
        <li key={f.path}>
          <a
            className={`tree__card${f.path === current ? " is-current" : ""}`}
            href={hrefFor({ screen: "code", project, path: f.path })}
            aria-current={f.path === current ? "page" : undefined}
            title={f.path}
          >
            <span className="tree__caret" aria-hidden="true" />
            {f.name}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The project's files beside the editor. The folders of the open file are opened for it. */
export function FileTree({ engine, project, current }: { engine: Engine; project: string; current: string | null }) {
  const [paths, setPaths] = useState(engine.files);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const place = useRef<HTMLElement>(null);
  const root = useMemo(() => buildFolders(paths), [paths]);
  useEffect(() => {
    setPaths(engine.files());
    return engine.onFiles(() => setPaths(engine.files()));
  }, [engine]);
  useEffect(() => {
    if (current !== null) setOpen((was) => new Set([...was, ...foldersOf(current)]));
  }, [current]);
  useEffect(() => {
    place.current?.querySelector(".is-current")?.scrollIntoView?.({ block: "nearest" });
  }, [current, open]);
  const toggle = (path: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  return (
    <nav className="tree code__files" aria-label="Files" ref={place}>
      <Level folder={root} project={project} current={current} open={open} toggle={toggle} />
    </nav>
  );
}
