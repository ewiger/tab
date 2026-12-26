import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Hit, type Roots } from "./api";
import type { CreateEditor, Editor, Position } from "./adapter";
import "./shell.css";

interface Tab { path: string; revision: string; dirty: boolean; theirs: { text: string; revision: string } | null }

export function Shell({ create, name }: { create: CreateEditor; name: string }) {
  const element = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [note, setNote] = useState("");
  const latest = useRef({ files, tabs, active });
  latest.current = { files, tabs, active };
  const patch = useCallback((path: string, change: Partial<Tab>) => setTabs((all) => all.map((t) => (t.path === path ? { ...t, ...change } : t))), []);

  // What the disk held when a tab last agreed with it. A tab is edited when its text is not this one, whatever has
  // happened since a save was sent. Kept outside the state, so that an answer never judges by an older screen.
  const disk = useRef(new Map<string, { text: string; revision: string }>());
  const queue = useRef(new Map<string, Promise<void>>());
  const settle = useCallback((path: string) => patch(path, { dirty: editor.current?.text(path) !== disk.current.get(path)?.text }), [patch]);
  /** Saves and changes on disk of one file are taken one after the other. */
  const inTurn = useCallback((path: string, work: () => Promise<void>) => {
    const next = (queue.current.get(path) ?? Promise.resolve()).then(work).catch((e: unknown) => setNote(String(e)));
    queue.current.set(path, next); return next;
  }, []);

  const open = useCallback(async (path: string, at?: Position) => {
    const held = editor.current?.text(path);
    const file = held == null ? await api.read(path) : null;
    if (file) disk.current.set(path, file);
    editor.current?.open(path, held ?? file?.text ?? "", at);
    if (file) setTabs((all) => [...all.filter((t) => t.path !== path), { path, revision: file.revision, dirty: false, theirs: null }]);
    setActive(path);
  }, []);
  const save = useCallback((path: string) => inTurn(path, async () => {
    const text = editor.current?.text(path), base = disk.current.get(path);
    if (!base || text == null || text === base.text) return;
    const r = await api.save(path, text, base.revision);
    if (r.ok) { disk.current.set(path, { text, revision: r.revision }); patch(path, { revision: r.revision, theirs: null }); settle(path); setNote(`saved ${path}`); }
    else { patch(path, { theirs: r.theirs }); setNote("not saved: the file changed on disk"); }
  }), [inTurn, patch, settle]);

  useEffect(() => {
    let gone = false;
    void Promise.all([api.root(), api.tree()]).then(([roots, tree]: [Roots, string[]]) => {
      if (gone || !element.current) return;
      setFiles(tree);
      editor.current = create(element.current, {
        roots, cards: () => latest.current.files.filter((f) => f.startsWith("doc/") && f.endsWith(".hmd")),
        changed: settle,
        touched: (path) => void inTurn(path, async () => {
          if (disk.current.has(path)) return;
          const file = await api.read(path); disk.current.set(path, file);
          setTabs((all) => [...all, { path, revision: file.revision, dirty: false, theirs: null }]); settle(path);
        }),
        save: (path) => void save(path), goto: open,
      });
      Object.assign(window, { trial: { open, editor: editor.current } });
      const first = new URLSearchParams(location.search).get("file");
      if (first) void open(first);
    });
    const off = api.onDisk((path) => void inTurn(path, async () => {
      if (!disk.current.has(path)) return;
      const file = await api.read(path).catch(() => null), base = disk.current.get(path);
      if (!file || !base || file.revision === base.revision) return;
      if (editor.current?.text(path) !== base.text) { patch(path, { theirs: file }); setNote("changed on disk while you were editing"); return; }
      disk.current.set(path, file); editor.current?.reload(path, file.text);
      patch(path, { revision: file.revision, dirty: false, theirs: null }); setNote(`${path} changed on disk, and was reloaded`);
    }));
    return () => { gone = true; off(); editor.current?.dispose(); };
  }, [create, open, patch, save, inTurn, settle]);

  const tab = tabs.find((t) => t.path === active);
  const startReview = (base: string, proposed: string, undecided: "keep" | "drop", after: (text: string) => void) => {
    if (!active) return;
    setReview(true);
    editor.current?.review(active, base, proposed, undecided, (text) => { setReview(false); after(text); });
  };
  const conflict = () => {
    if (!tab?.theirs || !active) return;
    const theirs = tab.theirs;
    startReview(theirs.text, editor.current?.text(active) ?? "", "keep", (text) => { editor.current?.reload(active, text); disk.current.set(active, theirs); patch(active, { revision: theirs.revision, theirs: null }); settle(active); });
  };
  const git = async () => { if (active) startReview((await api.head(active)).text, editor.current?.text(active) ?? "", "keep", (text) => { editor.current?.reload(active, text); settle(active); }); };
  const propose = async () => {
    // Stands in for an agent: two changes to the open file that are not on disk.
    if (!active) return;
    const text = editor.current?.text(active) ?? "", lines = text.split("\n");
    lines.splice(1, 0, active.endsWith(".hmd") ? "<!-- proposed one -->" : "// proposed one"); lines.push(active.endsWith(".hmd") ? "<!-- proposed two -->" : "// proposed two");
    startReview(text, lines.join("\n"), "drop", (result) => { editor.current?.reload(active, result); settle(active); });
  };
  const shown = useMemo(() => files.filter((f) => f.toLowerCase().includes(filter.toLowerCase())).slice(0, 400), [files, filter]);

  return (
    <div className="shell">
      <aside>
        <b>{name}</b>
        <input placeholder="Filter files; Enter searches in them" value={filter} onChange={(e) => { setFilter(e.target.value); setHits(null); }}
          onKeyDown={(e) => { if (e.key === "Enter" && filter) void api.search(filter).then(setHits); }} />
        <ul>
          {hits ? hits.map((h, i) => <li key={i}><button onClick={() => void open(h.path, { line: h.line - 1, character: 0 })}>{h.path}:{h.line}<small>{h.text}</small></button></li>)
            : shown.map((f) => <li key={f}><button className={f === active ? "on" : ""} onClick={() => void open(f)}>{f}</button></li>)}
        </ul>
      </aside>
      <main>
        <nav>{tabs.map((t) => <button key={t.path} className={t.path === active ? "on" : ""} onClick={() => void open(t.path)}>{t.path.split("/").slice(-2).join("/")}{t.dirty ? " •" : ""}</button>)}</nav>
        <div className="bar">
          <button disabled={!active || review} onClick={() => active && void save(active)}>Save</button>
          <button disabled={!active || review} onClick={() => void git()}>Changes since the last commit</button>
          <button disabled={!active || review} onClick={() => void propose()}>Show a proposed change</button>
          {review && <button onClick={() => { editor.current?.endReview(); }}>Done reviewing</button>}
          {tab?.theirs && !review && <button className="warn" onClick={conflict}>The file changed on disk: compare</button>}
          <span id="note">{note}</span>
        </div>
        <div className="editor" ref={element} />
      </main>
    </div>
  );
}
