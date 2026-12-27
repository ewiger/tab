import { useEffect, useRef, type RefObject } from "react";
import { errorMessage } from "../api/errors";
import { EditorPlace, KeysPicker, useEngine } from "./CodeEditor";
import { codeApi } from "./api";
import type { Engine } from "./engine";

/** The path of a card from the project's folder, or null when that does not hold it. */
export function pathInRoot(root: string, vault: string, card: string): string | null {
  const full = `${vault}/${card}`;
  return full.startsWith(`${root}/`) ? full.slice(root.length + 1) : null;
}

/** The card's path for the editor; null when its server does not answer. */
export async function codePath(project: string, vault: string | null, card: string): Promise<string | null> {
  if (vault === null) return null;
  try {
    return pathInRoot((await codeApi(project).root()).root, vault, card);
  } catch {
    return null;
  }
}

function leave(engine: Engine, left: () => void): void {
  engine.save().then(left, left);
}

/** A card's source in the code editor, in the place of the card. */
export function CodeCard({ project, path, line, onFailed, onLeft, onOther }: { project: string; path: string; /** The line at the top, kept up to date for whoever shows the card next. */ line: RefObject<number>; onFailed: (error: string) => void; onLeft: () => void; onOther: (path: string) => void }) {
  const { engine: state, note, keys, setKeys } = useEngine(project);
  const engine = state.state === "ready" ? state.engine : null;
  const other = useRef(onOther);
  other.current = onOther;
  useEffect(() => {
    engine?.setInline(true);
    return () => engine?.setInline(false);
  }, [engine]);
  useEffect(() => {
    if (engine === null) return;
    let live = true;
    let stop = () => {};
    engine.open(path).then(
      () => {
        if (live && line.current > 1) engine.goTo(line.current);
        // A link that was followed from the text leads to another card or file. Nothing else leaves the card.
        const acted = () => navigator.userActivation?.isActive === true && document.activeElement?.closest("[data-editor]") != null;
        if (live) stop = engine.onActive((active) => active !== null && active !== path && acted() && other.current(active));
      },
      (e: unknown) => live && onFailed(errorMessage(e)),
    );
    return () => {
      live = false;
      stop();
    };
  }, [engine, path, line, onFailed]);
  useEffect(() => {
    if (engine === null) return;
    return () => {
      line.current = engine.topLine();
    };
  }, [engine, line]);
  // What is typed and not saved yet is saved on the way out, and then the card is read again.
  const left = useRef(onLeft);
  left.current = onLeft;
  useEffect(() => (engine === null ? undefined : () => leave(engine, left.current)), [engine]);
  useEffect(() => {
    if (state.state === "error") onFailed(state.error);
  }, [state, onFailed]);
  return (
    <div className="code code--card">
      {engine === null ? <p className="muted">Loading the editor…</p> : <EditorPlace engine={engine} />}
      <div className="code__bar">
        <span className="small muted">{note ?? "Saved as you type."}</span>
        <span className="code__space" />
        <KeysPicker keys={keys} onChange={setKeys} />
      </div>
    </div>
  );
}
