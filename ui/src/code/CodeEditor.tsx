import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../api/errors";
import { useApp } from "../lib/app";
import type { Engine, Keys } from "./engine";

const KEYS = "tab.code.keys";

function storedKeys(): Keys {
  try {
    return window.localStorage.getItem(KEYS) === "sublime" ? "sublime" : "vscode";
  } catch {
    return "vscode";
  }
}

export type EngineState = { state: "loading" } | { state: "ready"; engine: Engine } | { state: "error"; error: string };

/** The page's one editor, loaded when a screen first needs it; and what it has to say. */
export function useEngine(project: string): { engine: EngineState; note: string | null; keys: Keys; setKeys: (keys: Keys) => void } {
  const { theme } = useApp();
  const [engine, setEngine] = useState<EngineState>({ state: "loading" });
  const [note, setNote] = useState<string | null>(null);
  const [keys, setKeysState] = useState<Keys>(storedKeys);
  const look = useRef(theme);

  useEffect(() => {
    let live = true;
    import("./engine")
      .then((m) => m.startEngine(project, look.current, setNote))
      .then(
        (e) => live && setEngine({ state: "ready", engine: e }),
        (e: unknown) => live && setEngine({ state: "error", error: errorMessage(e) }),
      );
    return () => {
      live = false;
    };
  }, [project]);

  const ready = engine.state === "ready" ? engine.engine : null;
  useEffect(() => ready?.setLook(theme), [ready, theme]);
  useEffect(() => ready?.setKeys(keys), [ready, keys]);

  const setKeys = (k: Keys) => {
    setKeysState(k);
    try {
      window.localStorage.setItem(KEYS, k);
    } catch {
      // A browser without storage keeps the choice for this visit only.
    }
  };
  return { engine, note, keys, setKeys };
}

/** Which keys the editor listens to. */
export function KeysPicker({ keys, onChange }: { keys: Keys; onChange: (keys: Keys) => void }) {
  return (
    <label className="small muted">
      Keys{" "}
      <select value={keys} onChange={(e) => onChange(e.target.value === "sublime" ? "sublime" : "vscode")}>
        <option value="vscode">VS Code</option>
        <option value="sublime">Sublime Text</option>
      </select>
    </label>
  );
}

/** The place of the editor on a screen. The editor outlives it, with its tabs and what is typed. */
export function EditorPlace({ engine }: { engine: Engine }) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    place.current?.append(engine.element);
    return () => engine.element.remove();
  }, [engine]);
  return <div className="code-place" ref={place} />;
}
