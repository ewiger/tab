// VS Code's parts, each in an element of Tab's own React layout: no title bar, no icons at the side, no status bar of its own.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type * as vscodeApi from "vscode";
import views, { attachPart } from "@codingame/monaco-vscode-views-service-override";
import { Parts } from "@codingame/monaco-vscode-api/vscode/vs/workbench/services/layout/browser/layoutService";
import { reinitializeWorkspace } from "@codingame/monaco-vscode-configuration-service-override";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { startCode } from "../setup";
import "./parts.css";

type Attach = { side: HTMLElement; editor: HTMLElement; panel: HTMLElement };
let started: Promise<typeof vscodeApi> | null = null;
/** The parts live as long as the page. React only gives them their places, and gives them back after a visit elsewhere. */
const holders: Attach = { side: document.createElement("div"), editor: document.createElement("div"), panel: document.createElement("div") };
const start = (note: (s: string) => void) => (started ??= startCode(views(), document.body, (e) => Object.values(holders).some((h) => h.contains(e)), note, () => {
  attachPart(Parts.SIDEBAR_PART, holders.side); attachPart(Parts.EDITOR_PART, holders.editor); attachPart(Parts.PANEL_PART, holders.panel);
}));

function Place({ part }: { part: keyof Attach }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const e = ref.current, h = holders[part]; e?.append(h); return () => h.remove(); }, [part]);
  return <div className={`place ${part}`} ref={ref} />;
}
function App() {
  const [note, setNote] = useState(""), [screen, setScreen] = useState<"code" | "board">("code");
  const run = (command: string) => void started?.then((v) => v.commands.executeCommand(command));
  useEffect(() => { void start(setNote); }, []);
  return (
    <div className="app">
      <header id="tab"><b>Tab</b><button onClick={() => setScreen("code")}>Code</button><button onClick={() => setScreen("board")}>Board</button>
        {screen === "code" && <><button onClick={() => run("workbench.view.explorer")}>Files</button><button onClick={() => run("workbench.view.search")}>Search</button><button onClick={() => run("workbench.actions.view.problems")}>Problems</button></>}<span id="note">{note}</span></header>
      {screen === "code" ? <main><Place part="side" /><section><Place part="editor" /><Place part="panel" /></section><aside>Here the chat would be.<textarea /></aside></main> : <p>Tab's board would be here.</p>}
    </div>
  );
}
// For the check: another folder without loading the page again.
Object.assign(window, { openFolder: (path: string) => reinitializeWorkspace({ id: path, uri: URI.file(path) }) });
createRoot(document.getElementById("root")!).render(<App />);
