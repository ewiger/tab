import { useEffect, useState } from "react";
import { EditorPlace, KeysPicker, useEngine } from "../code/CodeEditor";
import { FileTree } from "../code/FileTree";
import { hrefFor, navigate } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { useWide } from "../shell/Room";
import { Loading } from "./common";

/** Why the editor cannot start, and what to do. */
export function EditorFailed({ error }: { error: string }) {
  return (
    <div className="screen">
      <h1>The editor did not start</h1>
      <p role="alert">{error}</p>
      <p>
        Its server runs beside Tab, and <code>./dev.sh</code> starts it with the rest. Start that again, then reload this page.
      </p>
    </div>
  );
}

const FILES = "tab.code.files";

function storedFiles(): boolean {
  try {
    return window.localStorage.getItem(FILES) !== "no";
  } catch {
    return true;
  }
}

/** The Code section: the project's files, and the editor with its tabs. The address names the open file. */
export function Code({ project, path }: { project: string; path: string | null }) {
  useWide(true);
  const { engine: state, note, keys, setKeys } = useEngine(project);
  const engine = state.state === "ready" ? state.engine : null;

  const [files, setFiles] = useState(storedFiles);
  const toggleFiles = () => {
    setFiles(!files);
    try {
      window.localStorage.setItem(FILES, files ? "no" : "yes");
    } catch {
      // A browser without storage keeps the choice for this visit only.
    }
  };
  const [failed, setFailed] = useState<string | null>(null);

  // The address says what to open, and what is opened in the editor goes to the address.
  useEffect(() => {
    if (engine === null) return;
    setFailed(null);
    if (path !== null) {
      if (engine.active() !== path) engine.open(path).catch(() => setFailed(`${path} did not open. It is not in the project, or the editor may not read it.`));
      return;
    }
    // In the place of this address, for Back would lead here again.
    const active = engine.active();
    if (active !== null) window.location.replace(hrefFor({ screen: "code", project, path: active }));
  }, [engine, project, path]);
  useEffect(() => engine?.onActive((active) => active !== null && navigate({ screen: "code", project, path: active })), [engine, project]);

  return (
    <Workspace title="Code">
      <div className="code">
        <div className="code__bar">
          <button type="button" className="button button--small" aria-pressed={files} onClick={toggleFiles}>
            Files
          </button>
          <button type="button" className="button button--small" disabled={engine === null} onClick={() => engine?.pick()} title="Cmd+P">
            Open a file…
          </button>
          {(failed ?? note) !== null && (
            <span className="small muted" role="status">
              {failed ?? note}
            </span>
          )}
          <span className="code__space" />
          <KeysPicker keys={keys} onChange={setKeys} />
        </div>
        {state.state === "loading" && <Loading />}
        {state.state === "error" && <EditorFailed error={state.error} />}
        {engine !== null && (
          <div className="code__body">
            {files && <FileTree engine={engine} project={project} current={path} />}
            <EditorPlace engine={engine} />
          </div>
        )}
      </div>
    </Workspace>
  );
}
