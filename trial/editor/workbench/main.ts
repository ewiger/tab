// VS Code's whole workbench in Tab's own page.
import banner from "@codingame/monaco-vscode-view-banner-service-override";
import statusBar from "@codingame/monaco-vscode-view-status-bar-service-override";
import titleBar from "@codingame/monaco-vscode-view-title-bar-service-override";
import workbench from "@codingame/monaco-vscode-workbench-service-override";
import { startCode } from "./setup";

const place = document.getElementById("workbench")!;
await startCode({ ...banner(), ...statusBar(), ...titleBar(), ...workbench() }, place, (e) => place.contains(e), (s) => { document.getElementById("note")!.textContent = s; });
