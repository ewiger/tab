// VS Code's services over the trial server's files and language servers, for the whole workbench and for its parts alone.
import "@codingame/monaco-vscode-theme-defaults-default-extension";
import "@codingame/monaco-vscode-theme-seti-default-extension";
import "@codingame/monaco-vscode-rust-default-extension";
import "@codingame/monaco-vscode-typescript-basics-default-extension";
import "@codingame/monaco-vscode-markdown-basics-default-extension";
import "vscode/localExtensionHost";
import { initialize } from "@codingame/monaco-vscode-api";
import { ExtensionHostKind, registerExtension } from "@codingame/monaco-vscode-api/extensions";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import accessibility from "@codingame/monaco-vscode-accessibility-service-override";
import bulkEdit from "@codingame/monaco-vscode-bulk-edit-service-override";
import configuration from "@codingame/monaco-vscode-configuration-service-override";
import dialogs from "@codingame/monaco-vscode-dialogs-service-override";
import environment from "@codingame/monaco-vscode-environment-service-override";
import explorer from "@codingame/monaco-vscode-explorer-service-override";
import extensions from "@codingame/monaco-vscode-extensions-service-override";
import filesService, { registerCustomProvider } from "@codingame/monaco-vscode-files-service-override";
import host from "@codingame/monaco-vscode-host-service-override";
import keybindings from "@codingame/monaco-vscode-keybindings-service-override";
import languages from "@codingame/monaco-vscode-languages-service-override";
import lifecycle from "@codingame/monaco-vscode-lifecycle-service-override";
import log from "@codingame/monaco-vscode-log-service-override";
import markers from "@codingame/monaco-vscode-markers-service-override";
import model from "@codingame/monaco-vscode-model-service-override";
import notifications from "@codingame/monaco-vscode-notifications-service-override";
import outline from "@codingame/monaco-vscode-outline-service-override";
import output from "@codingame/monaco-vscode-output-service-override";
import preferences from "@codingame/monaco-vscode-preferences-service-override";
import quickaccess from "@codingame/monaco-vscode-quickaccess-service-override";
import scm from "@codingame/monaco-vscode-scm-service-override";
import search from "@codingame/monaco-vscode-search-service-override";
import snippets from "@codingame/monaco-vscode-snippets-service-override";
import storage from "@codingame/monaco-vscode-storage-service-override";
import terminal from "@codingame/monaco-vscode-terminal-service-override";
import textmate from "@codingame/monaco-vscode-textmate-service-override";
import theme from "@codingame/monaco-vscode-theme-service-override";
import { startServers } from "./clients";
import { reviewInWorkbench } from "./review";
import { ProjectFiles } from "./files";
import type * as vscodeApi from "vscode";

const workers: Record<string, () => Worker> = {
  editorWorkerService: () => new Worker(new URL("@codingame/monaco-vscode-editor-api/esm/vs/editor/editor.worker.js", import.meta.url), { type: "module" }),
  TextMateWorker: () => new Worker(new URL("@codingame/monaco-vscode-textmate-service-override/worker", import.meta.url), { type: "module" }),
  OutputLinkDetectionWorker: () => new Worker(new URL("@codingame/monaco-vscode-output-service-override/worker", import.meta.url), { type: "module" }),
  LocalFileSearchWorker: () => new Worker(new URL("@codingame/monaco-vscode-search-service-override/worker", import.meta.url), { type: "module" }),
};
(window as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: (_: string, label: string) => { const w = workers[label]; if (!w) throw new Error(`no worker ${label}`); return w(); } };

type Services = Parameters<typeof initialize>[0];
/** Once for a page. `screen` is the set that draws: all of the workbench, or single parts where the page puts them. */
export async function startCode(screen: Services, container: HTMLElement, takesKeys: (e: Element | null) => boolean, note: (s: string) => void, before?: () => void): Promise<typeof vscodeApi> {
  const { root, roots } = (await (await fetch("/api/root")).json()) as { root: string; roots: Record<string, string> };
  const tree = (await (await fetch("/api/tree")).json()) as string[];
  const files = new ProjectFiles(root, tree);
  // The project is all there is under `file:`. An overlay has a file system in memory beneath it, which takes a write we refuse.
  registerCustomProvider("file", files as never);
  await initialize({
    ...accessibility(), ...bulkEdit(), ...configuration(), ...dialogs(), ...environment(), ...explorer(), ...extensions(), ...filesService(), ...host(), ...languages(), ...lifecycle(), ...log(),
    ...markers(), ...model(), ...notifications(), ...outline(), ...output(), ...preferences(), ...quickaccess({ shouldUseGlobalPicker: () => true }), ...scm(), ...search(), ...snippets(), ...storage(),
    ...terminal(), ...textmate(), ...theme(), ...screen,
    // After the screen's own set, which takes every key of the page.
    ...keybindings({ shouldUseGlobalKeybindings: () => takesKeys(document.activeElement) }),
  }, container, {
    workspaceProvider: { trusted: true, async open() { return false; }, workspace: { folderUri: URI.file(root) } },
    configurationDefaults: { "workbench.colorTheme": "Default Dark Modern", "workbench.startupEditor": "none", "security.workspace.trust.enabled": false, "files.autoSave": "off", "diffEditor.codeLens": true },
    productConfiguration: { nameShort: "Tab", nameLong: "Tab" },
  } as never);

  before?.();
  const tab = registerExtension({ name: "tab", publisher: "tab", version: "0.0.1", engines: { vscode: "*" }, contributes: { languages: [{ id: "hmd", extensions: [".hmd"] }, { id: "typescriptreact", extensions: [".tsx"] }] } }, ExtensionHostKind.LocalProcess);
  const vscode = (await tab.getApi()) as typeof vscodeApi;
  startServers(vscode, root, roots, tree, note);
  files.follow(vscode);
  Object.assign(window, { vscode, review: (path: string, base: string, proposed: string) => reviewInWorkbench(vscode, vscode.Uri.file(`${root}/${path}`), base, proposed) });
  const first = new URLSearchParams(location.search).get("file");
  if (first) await vscode.window.showTextDocument(vscode.Uri.file(`${root}/${first}`));
  return vscode;
}
