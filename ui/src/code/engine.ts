// VS Code's editor and its services, with none of its screen: no title, no side
// bar, no terminal, no status bar. Loaded only when a file is first opened.
//
// VS Code can be started once in a page. So there is one editor, which keeps its
// tabs while the person is elsewhere, and `CodeEditor` gives it a place.
import "@codingame/monaco-vscode-theme-defaults-default-extension";
import "@codingame/monaco-vscode-theme-seti-default-extension";
import "./languages";
import "vscode/localExtensionHost";
import { getService, initialize, ITextFileService } from "@codingame/monaco-vscode-api";
import { ExtensionHostKind, registerExtension } from "@codingame/monaco-vscode-api/extensions";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { Parts } from "@codingame/monaco-vscode-api/vscode/vs/workbench/services/layout/browser/layoutService";
import accessibility from "@codingame/monaco-vscode-accessibility-service-override";
import bulkEdit from "@codingame/monaco-vscode-bulk-edit-service-override";
import configuration, { updateUserConfiguration } from "@codingame/monaco-vscode-configuration-service-override";
import dialogs from "@codingame/monaco-vscode-dialogs-service-override";
import environment from "@codingame/monaco-vscode-environment-service-override";
import explorer from "@codingame/monaco-vscode-explorer-service-override";
import extensions from "@codingame/monaco-vscode-extensions-service-override";
import filesService, { registerCustomProvider } from "@codingame/monaco-vscode-files-service-override";
import host from "@codingame/monaco-vscode-host-service-override";
import keybindings, { updateUserKeybindings } from "@codingame/monaco-vscode-keybindings-service-override";
import languages from "@codingame/monaco-vscode-languages-service-override";
import lifecycle from "@codingame/monaco-vscode-lifecycle-service-override";
import log from "@codingame/monaco-vscode-log-service-override";
import markers from "@codingame/monaco-vscode-markers-service-override";
import model from "@codingame/monaco-vscode-model-service-override";
import notifications from "@codingame/monaco-vscode-notifications-service-override";
import output from "@codingame/monaco-vscode-output-service-override";
import preferences from "@codingame/monaco-vscode-preferences-service-override";
import quickaccess from "@codingame/monaco-vscode-quickaccess-service-override";
import search from "@codingame/monaco-vscode-search-service-override";
import snippets from "@codingame/monaco-vscode-snippets-service-override";
import storage from "@codingame/monaco-vscode-storage-service-override";
import textmate from "@codingame/monaco-vscode-textmate-service-override";
import theme from "@codingame/monaco-vscode-theme-service-override";
import views, { attachPart } from "@codingame/monaco-vscode-views-service-override";
import workingCopies from "@codingame/monaco-vscode-working-copy-service-override";
import type * as vscodeApi from "vscode";
import { codeApi } from "./api";
import { startServers } from "./clients";
import { ProjectFiles } from "./files";
import sublime from "./keys/sublime.json";

export type Keys = "vscode" | "sublime";
export type Look = "light" | "dark";

export interface Engine {
  /** The element that holds the editor. Whoever shows it puts it in its place. */
  element: HTMLElement;
  /** Opens a file by its path from the project's root. */
  open(path: string): Promise<void>;
  /** The open file's path, or null. */
  active(): string | null;
  onActive(listener: (path: string | null) => void): () => void;
  onSaved(listener: (path: string) => void): () => void;
  /** The paths of the project's files, as Git lists them, and word of a change to the list. */
  files(): string[];
  onFiles(listener: () => void): () => void;
  /** Saves every open file that can be saved. */
  save(): Promise<void>;
  /** Asks for a file by name. */
  pick(): void;
  setLook(look: Look): void;
  /** In a card's place it shows the text alone: no tabs, no path, no line numbers. */
  setInline(inline: boolean): void;
  /** The first line in view, from 1. */
  topLine(): number;
  /** Brings a line to the top of the view. */
  goTo(line: number): void;
  setKeys(keys: Keys): void;
}

const workers: Record<string, () => Worker> = {
  editorWorkerService: () => new Worker(new URL("@codingame/monaco-vscode-editor-api/esm/vs/editor/editor.worker.js", import.meta.url), { type: "module" }),
  TextMateWorker: () => new Worker(new URL("@codingame/monaco-vscode-textmate-service-override/worker", import.meta.url), { type: "module" }),
  OutputLinkDetectionWorker: () => new Worker(new URL("@codingame/monaco-vscode-output-service-override/worker", import.meta.url), { type: "module" }),
  LocalFileSearchWorker: () => new Worker(new URL("@codingame/monaco-vscode-search-service-override/worker", import.meta.url), { type: "module" }),
};

/** Keys of VS Code's for what is not here: search in files, the panel, the terminal, Git, extensions. */
const NOT_HERE = [
  ["cmd+shift+f", "workbench.action.findInFiles"],
  ["cmd+shift+f", "workbench.view.search"],
  ["cmd+shift+h", "workbench.action.replaceInFiles"],
  ["cmd+j", "workbench.action.togglePanel"],
  ["cmd+b", "workbench.action.toggleSidebarVisibility"],
  ["cmd+shift+e", "workbench.view.explorer"],
  ["cmd+shift+m", "workbench.actions.view.problems"],
  ["cmd+shift+u", "workbench.action.output.toggleOutput"],
].map(([key, command]) => ({ key, command: `-${command}` }));

/** What the person's look and the place of the editor decide. */
const changing = (look: Look, inline: boolean) => ({
  "workbench.colorTheme": look === "dark" ? "Dark Modern" : "Light Modern",
  "workbench.editor.showTabs": inline ? "none" : "multiple",
  "breadcrumbs.enabled": !inline,
  "editor.lineNumbers": inline ? "off" : "on",
  "editor.folding": !inline,
  "editor.stickyScroll.enabled": !inline,
  // In a card's place its text starts where the card's does, on the page's own ground (`.card-view`).
  "editor.glyphMargin": !inline,
  "editor.lineDecorationsWidth": inline ? 38 : 10,
  "editor.padding.top": inline ? 16 : 0,
  "editor.fontSize": inline ? 14 : 12,
  "editor.lineHeight": inline ? 1.6 : 0,
  "editor.renderLineHighlight": inline ? "none" : "line",
  "workbench.colorCustomizations": inline ? { "editor.background": look === "dark" ? "#1b1d20" : "#f5f2eb", "editorGutter.background": look === "dark" ? "#1b1d20" : "#f5f2eb" } : {},
});

const settings = (look: Look) => ({
  ...changing(look, false),
  "[hmd]": { "editor.wordWrap": "on" },
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "security.workspace.trust.enabled": false,
  "files.autoSave": "afterDelay",
  "files.autoSaveDelay": 800,
  "diffEditor.codeLens": true,
  "editor.minimap.enabled": false,
});

async function start(project: string, look: Look, note: (words: string) => void): Promise<Engine> {
  const api = codeApi(project);
  const [root, tree] = await Promise.all([api.root(), api.tree()]);
  (window as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
    getWorker: (_: string, label: string) => {
      const worker = workers[label];
      if (worker === undefined) throw new Error(`no worker ${label}`);
      return worker();
    },
  };

  // Lists, pickers and messages float here, over Tab's page and apart from its styles.
  const over = document.createElement("div");
  over.className = "code-over";
  over.dataset.editor = "";
  document.body.append(over);
  const element = document.createElement("div");
  element.className = "code-editor";
  element.dataset.editor = "";

  const saved = new Set<(path: string) => void>();
  const listed = new Set<() => void>();
  const files = new ProjectFiles(api, root.root, tree, (path) => saved.forEach((l) => l(path)), () => listed.forEach((l) => l()));
  // The project is all there is under `file:`. An overlay has a file system in memory beneath it, which takes a write we refuse.
  registerCustomProvider("file", files as never);
  await initialize(
    {
      ...accessibility(), ...bulkEdit(), ...configuration(), ...dialogs(), ...environment(), ...explorer(), ...extensions(), ...filesService(), ...host(),
      ...languages(), ...lifecycle(), ...log(), ...markers(), ...model(), ...notifications(), ...output(), ...preferences(),
      ...quickaccess({ shouldUseGlobalPicker: () => true }), ...search(), ...snippets(), ...storage(), ...textmate(), ...theme(), ...views(),
      // What is not saved yet. Without it nothing saves by itself.
      ...workingCopies({ storage: "memory" }),
      // Last, for the views' own set takes every key of the page.
      ...keybindings({ shouldUseGlobalKeybindings: () => document.activeElement?.closest("[data-editor]") != null }),
    },
    over,
    {
      workspaceProvider: { trusted: true, open: () => Promise.resolve(false), workspace: { folderUri: URI.file(root.root) } },
      configurationDefaults: settings(look),
      productConfiguration: { nameShort: "Tab", nameLong: "Tab" },
    } as never,
  );
  attachPart(Parts.EDITOR_PART, element);
  // VS Code's styles hang on the classes of its own frame, which name the theme too.
  const dress = () => {
    element.className = `code-editor ${[...over.classList].filter((c) => c !== "code-over").join(" ")}`;
  };
  dress();
  new MutationObserver(dress).observe(over, { attributes: true, attributeFilter: ["class"] });

  const tab = registerExtension({ name: "tab", publisher: "tab", version: "0.0.1", engines: { vscode: "*" } }, ExtensionHostKind.LocalProcess);
  const vscode = (await tab.getApi()) as typeof vscodeApi;
  await updateUserKeybindings(JSON.stringify(NOT_HERE));
  files.follow(vscode);
  // In the place of VS Code's own word, which offers to write as the superuser.
  (await getService(ITextFileService)).files.saveErrorHandler = { onSaveError: (error, model) => void files.notSaved(model.resource, error.message) };
  startServers(api, vscode, root, tree, note);

  const inProject = (uri: vscodeApi.Uri | undefined) => (uri?.scheme === "file" && uri.path.startsWith(`${root.root}/`) ? uri.path.slice(root.root.length + 1) : null);
  let shown = { look, inline: false };
  const show = (next: Partial<typeof shown>) => {
    shown = { ...shown, ...next };
    void updateUserConfiguration(JSON.stringify(changing(shown.look, shown.inline)));
  };
  let sublimeKeys: { dispose(): Promise<void> } | null = null;
  return {
    element,
    async open(path) {
      await vscode.window.showTextDocument(vscode.Uri.file(`${root.root}/${path}`), { preview: false });
    },
    active: () => inProject(vscode.window.activeTextEditor?.document.uri),
    onActive(listener) {
      const l = vscode.window.onDidChangeActiveTextEditor((e) => listener(inProject(e?.document.uri)));
      return () => void l.dispose();
    },
    onSaved(listener) {
      saved.add(listener);
      return () => void saved.delete(listener);
    },
    files: () => [...tree],
    onFiles(listener) {
      listed.add(listener);
      return () => void listed.delete(listener);
    },
    async save() {
      await vscode.workspace.saveAll(false);
    },
    pick() {
      void vscode.commands.executeCommand("workbench.action.quickOpen");
    },
    topLine: () => (vscode.window.activeTextEditor?.visibleRanges[0]?.start.line ?? 0) + 1,
    goTo(line) {
      const at = new vscode.Position(line - 1, 0);
      vscode.window.activeTextEditor?.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.AtTop);
    },
    setLook: (next) => show({ look: next }),
    setInline: (inline) => show({ inline }),
    setKeys(keys) {
      if (keys === "sublime") {
        sublimeKeys ??= registerExtension({ name: "sublime-keys", publisher: "tab", version: "0.0.1", engines: { vscode: "*" }, contributes: { keybindings: sublime as never } }, ExtensionHostKind.LocalProcess);
      } else {
        void sublimeKeys?.dispose();
        sublimeKeys = null;
      }
    },
  };
}

let engine: { project: string; started: Promise<Engine> } | null = null;

/**
 * The one editor of the page, started when it is first asked for. It belongs to one project, and VS Code
 * cannot be started again, so for another project what is open is saved and the page is loaded anew.
 */
export function startEngine(project: string, look: Look, note: (words: string) => void): Promise<Engine> {
  if (engine !== null && engine.project !== project) {
    const again = () => window.location.reload();
    engine.started.then((e) => e.save()).then(again, again);
    return new Promise(() => undefined);
  }
  engine ??= {
    project,
    started: start(project, look, note).catch((e: unknown) => {
      // Before anything of VS Code ran, such as when its server did not answer, it can be tried again.
      if (document.querySelector(".code-over") === null) engine = null;
      throw e;
    }),
  };
  return engine.started;
}
