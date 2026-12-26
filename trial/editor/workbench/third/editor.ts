// The third way: the editor and the language client of VS Code from the smaller sets of the library, in Tab's own shell.
import "@codingame/monaco-vscode-theme-defaults-default-extension";
import "@codingame/monaco-vscode-rust-default-extension";
import "@codingame/monaco-vscode-typescript-basics-default-extension";
import "@codingame/monaco-vscode-markdown-basics-default-extension";
import "vscode/localExtensionHost";
import * as monaco from "@codingame/monaco-vscode-editor-api";
import { initialize } from "@codingame/monaco-vscode-api";
import { ExtensionHostKind, registerExtension } from "@codingame/monaco-vscode-api/extensions";
import bulkEdit from "@codingame/monaco-vscode-bulk-edit-service-override";
import configuration from "@codingame/monaco-vscode-configuration-service-override";
import editorService from "@codingame/monaco-vscode-editor-service-override";
import extensions from "@codingame/monaco-vscode-extensions-service-override";
import filesService, { registerCustomProvider } from "@codingame/monaco-vscode-files-service-override";
import keybindings from "@codingame/monaco-vscode-keybindings-service-override";
import languages from "@codingame/monaco-vscode-languages-service-override";
import model from "@codingame/monaco-vscode-model-service-override";
import textmate from "@codingame/monaco-vscode-textmate-service-override";
import theme from "@codingame/monaco-vscode-theme-service-override";
import type * as vscodeApi from "vscode";
import type { CreateEditor, Position } from "../../src/adapter";
import { api, languageOf, replacement, type Roots } from "../../src/api";
import { review } from "../../src/review";
import { startServers } from "../clients";
import { ProjectFiles } from "../files";

const workers: Record<string, () => Worker> = {
  editorWorkerService: () => new Worker(new URL("@codingame/monaco-vscode-editor-api/esm/vs/editor/editor.worker.js", import.meta.url), { type: "module" }),
  TextMateWorker: () => new Worker(new URL("@codingame/monaco-vscode-textmate-service-override/worker", import.meta.url), { type: "module" }),
};
Object.assign(window, { MonacoEnvironment: { getWorker: (_: string, label: string) => { const w = workers[label]; if (!w) throw new Error(`no worker ${label}`); return w(); } } });

let place: HTMLElement | null = null, roots: Roots | null = null;
let goto: (path: string, at: Position) => Promise<void> = async () => {};
/** Once for a page, before the first editor: the library cannot be started twice. */
export async function start(): Promise<void> {
  const [r, tree] = await Promise.all([api.root(), api.tree()]); roots = r;
  registerCustomProvider("file", new ProjectFiles(r.root, tree, false) as never);
  await initialize({
    ...bulkEdit(), ...configuration(), ...extensions(), ...filesService(), ...keybindings({ shouldUseGlobalKeybindings: () => place?.contains(document.activeElement) ?? false }), ...languages(), ...model(), ...textmate(), ...theme(),
    ...editorService(async (reference, options) => {
      const path = reference.object.textEditorModel.uri.path, at = (options as { selection?: { startLineNumber: number; startColumn: number } } | undefined)?.selection;
      if (path.startsWith(`${r.root}/`)) await goto(path.slice(r.root.length + 1), { line: (at?.startLineNumber ?? 1) - 1, character: (at?.startColumn ?? 1) - 1 });
      return undefined;
    }),
  }, document.body, { workspaceProvider: { trusted: true, async open() { return false; }, workspace: { folderUri: monaco.Uri.file(r.root) } }, configurationDefaults: { "workbench.colorTheme": "Default Dark Modern" } } as never);
  const tab = registerExtension({ name: "tab", publisher: "tab", version: "0.0.1", engines: { vscode: "*" }, contributes: { languages: [{ id: "hmd", extensions: [".hmd"] }, { id: "typescriptreact", extensions: [".tsx"] }] } }, ExtensionHostKind.LocalProcess);
  const vscode = (await tab.getApi()) as typeof vscodeApi;
  startServers(vscode, r.root, r.roots, tree, () => {});
}

export const createThird: CreateEditor = (element, host) => {
  const plain = document.createElement("div"), diffHost = document.createElement("div");
  element.append(plain, diffHost); diffHost.style.display = "none"; place = element; goto = host.goto;
  const editor = monaco.editor.create(plain, { model: null, automaticLayout: true, fontSize: 13, fixedOverflowWidgets: true, "semanticHighlighting.enabled": true });
  const uri = (path: string) => monaco.Uri.file(`${roots?.root}/${path}`);
  const open = new Map<string, { model: monaco.editor.ITextModel; dispose(): void }>(), states = new Map<string, monaco.editor.ICodeEditorViewState | null>();
  let shown: string | null = null, wanted: string | null = null, reloading = false, endReview: (() => void) | null = null;
  // For the checks: every text the page holds, shown in a tab or not.
  Object.assign(window, { trialModels: () => monaco.editor.getModels().map((m) => [m.uri.path, m.getValue()]) });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { if (shown) host.save(shown); });
  // A rename opens the files it changes for a moment only. One it changed is kept, and gets a tab.
  const created = monaco.editor.onDidCreateModel((m) => {
    if (m.uri.scheme !== "file" || !m.uri.path.startsWith(`${roots?.root}/`)) return;
    const path = m.uri.path.slice((roots?.root.length ?? 0) + 1), off = m.onDidChangeContent(() => {
      off.dispose(); if (open.has(path)) return;
      open.set(path, { model: m, dispose() {} });
      m.onDidChangeContent(() => { if (!reloading) host.changed(path); });
      void monaco.editor.createModelReference(m.uri).then((ref) => { open.set(path, { model: m, dispose: () => ref.dispose() }); host.touched(path); });
    });
  });
  return {
    open(path, _text, at) {
      endReview?.(); wanted = path;
      void (async () => {
        if (!open.has(path)) {
          const ref = await monaco.editor.createModelReference(uri(path)), text = ref.object.textEditorModel;
          if (!text) return;
          if (open.has(path)) ref.dispose(); else { open.set(path, { model: text, dispose: () => ref.dispose() }); text.onDidChangeContent(() => { if (!reloading) host.changed(path); }); }
        }
        if (wanted !== path) return;
        if (shown && shown !== path) states.set(shown, editor.saveViewState());
        if (shown !== path) { editor.setModel(open.get(path)?.model ?? null); editor.restoreViewState(states.get(path) ?? null); }
        shown = path;
        if (at) { const p = { lineNumber: at.line + 1, column: at.character + 1 }; editor.setPosition(p); editor.revealPositionInCenter(p); }
        editor.focus();
      })();
    },
    close(path) { open.get(path)?.dispose(); open.delete(path); },
    text: (path) => open.get(path)?.model.getValue() ?? null,
    reload(path, text) {
      const m = open.get(path)?.model; if (!m) return;
      const r = replacement(m.getValue(), text); reloading = true; m.pushStackElement();
      m.pushEditOperations(null, [{ range: monaco.Range.fromPositions(m.getPositionAt(r.from), m.getPositionAt(r.to)), text: r.insert }], () => null); m.pushStackElement(); reloading = false;
    },
    review(path, base, proposed, undecided, done) {
      plain.style.display = "none"; diffHost.style.display = "";
      endReview = review(monaco as never, diffHost, languageOf(path), path, base, proposed, undecided, (text) => { endReview = null; diffHost.style.display = "none"; plain.style.display = ""; done(text); });
    },
    endReview: () => endReview?.(),
    dispose() { created.dispose(); for (const o of open.values()) o.dispose(); editor.dispose(); element.replaceChildren(); },
  };
};
