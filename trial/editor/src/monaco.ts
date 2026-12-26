import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/features/register.all";
import "monaco-editor/languages/definitions/rust/register";
import "monaco-editor/languages/definitions/typescript/register";
import "monaco-editor/languages/definitions/markdown/register";
import "monaco-editor/languages/definitions/css/register";
import "monaco-editor/languages/definitions/html/register";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import type { CreateEditor, Position } from "./adapter";
import { api, languageOf, replacement, serverFor, type ServerName } from "./api";
import { connectMonaco } from "./monacoLsp";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

let ready: Promise<void> | null = null;
/** Languages Monaco has no name for: TSX, and cards with their references. */
function languages(): Promise<void> {
  return (ready ??= (async () => {
    monaco.languages.register({ id: "typescriptreact" });
    monaco.languages.register({ id: "hmd" });
    const ts = await import("monaco-editor/languages/definitions/typescript/typescript");
    monaco.languages.setMonarchTokensProvider("typescriptreact", ts.language);
    monaco.languages.setLanguageConfiguration("typescriptreact", ts.conf);
    const md = await import("monaco-editor/languages/definitions/markdown/markdown");
    const tokenizer = md.language["tokenizer"] as Record<string, unknown[]>;
    monaco.languages.setMonarchTokensProvider("hmd", { ...md.language, tokenizer: { ...tokenizer, root: [[/!?\[\[[^\]\n]*\]\]/, "type.identifier"], ...(tokenizer["root"] ?? [])] } } as monaco.languages.IMonarchLanguage);
    monaco.languages.setLanguageConfiguration("hmd", md.conf);
    monaco.editor.defineTheme("tab", { base: "vs-dark", inherit: true, colors: {}, rules: [{ token: "unresolved", foreground: "e5a00d" }] });
  })());
}

export const createMonaco: CreateEditor = (element, host) => {
  const plain = document.createElement("div"), diffHost = document.createElement("div");
  element.append(plain, diffHost); diffHost.style.display = "none";
  const editor = monaco.editor.create(plain, { model: null, automaticLayout: true, theme: "vs-dark", fontSize: 13, "semanticHighlighting.enabled": true, fixedOverflowWidgets: true });
  const uri = (path: string) => monaco.Uri.file(`${host.roots.root}/${path}`);
  const pathOf = (u: monaco.Uri) => (u.scheme === "file" && u.path.startsWith(`${host.roots.root}/`) ? u.path.slice(host.roots.root.length + 1) : null);
  const states = new Map<string, monaco.editor.ICodeEditorViewState | null>();
  const opened = new Set<string>();
  const connected = new Set<ServerName>();
  let shown: string | null = null, reloading = false, endReview: (() => void) | null = null;

  const modelFor = async (path: string, text?: string) => {
    await languages();
    const found = monaco.editor.getModel(uri(path));
    if (found) return found;
    const model = monaco.editor.createModel(text ?? (await api.read(path)).text, languageOf(path), uri(path));
    model.onDidChangeContent(() => { if (!reloading && opened.has(path)) host.changed(path); });
    return model;
  };
  const cards = monaco.languages.registerCompletionItemProvider("hmd", {
    triggerCharacters: ["[", "-", "/", " "],
    provideCompletionItems(model, at) {
      const before = model.getLineContent(at.lineNumber).slice(0, at.column - 1), start = before.lastIndexOf("[[");
      if (start < 0 || before.includes("]]", start)) return { suggestions: [] };
      const range = new monaco.Range(at.lineNumber, start + 3, at.lineNumber, at.column);
      const closing = /^\]{0,2}/.exec(model.getLineContent(at.lineNumber).slice(at.column - 1))?.[0].length ?? 0;
      const typed = before.slice(start + 2).toLowerCase();
      // The list does not narrow past a `-` or a `/`, which end a word: it is asked for again at each key, and narrowed here.
      return { incomplete: true, suggestions: host.cards().map((c) => { const name = c.replace(/^doc/, "").replace(/\.hmd$/, ""); return { label: name, kind: monaco.languages.CompletionItemKind.File, insertText: name + "]]".slice(closing), filterText: before.slice(start + 2), range }; }).filter((c) => c.label.toLowerCase().includes(typed)) };
    },
  });
  const opener = monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, at) {
      const path = pathOf(resource);
      if (!path) return false;
      const p = at && ("startLineNumber" in at ? { line: at.startLineNumber - 1, character: at.startColumn - 1 } : { line: at.lineNumber - 1, character: at.column - 1 });
      void host.goto(path, p ?? { line: 0, character: 0 });
      return true;
    },
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { if (shown) host.save(shown); });

  return {
    open(path, text, at?: Position) {
      endReview?.();
      void modelFor(path, text).then((model) => {
        if (shown && shown !== path) states.set(shown, editor.saveViewState());
        opened.add(path);
        if (shown !== path) { editor.setModel(model); editor.restoreViewState(states.get(path) ?? null); }
        shown = path;
        if (at) { const p = { lineNumber: at.line + 1, column: at.character + 1 }; editor.setPosition(p); editor.revealPositionInCenter(p); }
        editor.focus();
        const server = serverFor(path);
        if (server && !connected.has(server)) {
          connected.add(server);
          connectMonaco(server, host.roots.roots[server], { path: pathOf, load: async (p) => { await modelFor(p); }, closed: () => connected.delete(server) });
        }
      });
    },
    close(path) { opened.delete(path); monaco.editor.getModel(uri(path))?.dispose(); },
    text: (path) => (opened.has(path) ? monaco.editor.getModel(uri(path))?.getValue() ?? null : null),
    reload(path, text) {
      const model = monaco.editor.getModel(uri(path));
      if (!model) return;
      const r = replacement(model.getValue(), text), a = model.getPositionAt(r.from), b = model.getPositionAt(r.to);
      reloading = true;
      model.pushStackElement();
      model.pushEditOperations(null, [{ range: monaco.Range.fromPositions(a, b), text: r.insert }], () => null);
      model.pushStackElement();
      reloading = false;
    },
    review(path, base, proposed, undecided, done) {
      plain.style.display = "none"; diffHost.style.display = "";
      const original = monaco.editor.createModel(base, languageOf(path), monaco.Uri.parse(`review:/base/${path}`));
      const modified = monaco.editor.createModel(proposed, languageOf(path), monaco.Uri.parse(`review:/proposed/${path}`));
      const diff = monaco.editor.createDiffEditor(diffHost, { automaticLayout: true, theme: "vs-dark", fontSize: 13, originalEditable: false, renderSideBySide: true, hideUnchangedRegions: { enabled: true } });
      diff.setModel({ original, modified });
      const right = diff.getModifiedEditor();
      let buttons: { line: number; node: HTMLElement }[] = [];
      const place = () => { for (const b of buttons) b.node.style.top = `${right.getTopForLineNumber(b.line) - right.getScrollTop()}px`; };
      // Monaco can revert a change, and has no notion of accepting one: copying it to the other side is ours.
      const copy = (from: monaco.editor.ITextModel, a: number, aEnd: number, to: monaco.editor.ITextModel, b: number, bEnd: number) => {
        const taken = aEnd === 0 ? [] : from.getLinesContent().slice(a - 1, aEnd), lines = to.getLinesContent();
        lines.splice(bEnd === 0 ? b : b - 1, bEnd === 0 ? 0 : bEnd - b + 1, ...taken);
        const r = replacement(to.getValue(), lines.join("\n"));
        to.pushEditOperations(null, [{ range: monaco.Range.fromPositions(to.getPositionAt(r.from), to.getPositionAt(r.to)), text: r.insert }], () => null);
      };
      const finish = () => { endReview = null; const text = (undecided === "keep" ? modified : original).getValue(); buttons.forEach((b) => b.node.remove()); diff.dispose(); original.dispose(); modified.dispose(); diffHost.style.display = "none"; plain.style.display = ""; done(text); };
      let begun = false;
      diff.onDidUpdateDiff(() => {
        buttons.forEach((b) => b.node.remove()); buttons = [];
        const changes = diff.getLineChanges() ?? [];
        if (!changes.length && begun) { finish(); return; }
        begun ||= changes.length > 0;
        for (const c of changes) {
          const node = document.createElement("div"); node.className = "verdict";
          const button = (label: string, act: () => void) => { const b = document.createElement("button"); b.textContent = label; b.onclick = act; node.append(b); };
          button("Accept", () => copy(modified, c.modifiedStartLineNumber, c.modifiedEndLineNumber, original, c.originalStartLineNumber, c.originalEndLineNumber));
          button("Reject", () => copy(original, c.originalStartLineNumber, c.originalEndLineNumber, modified, c.modifiedStartLineNumber, c.modifiedEndLineNumber));
          diffHost.append(node); buttons.push({ line: Math.max(1, c.modifiedStartLineNumber), node });
        }
        place();
      });
      right.onDidScrollChange(place);
      endReview = finish;
    },
    endReview: () => endReview?.(),
    dispose() { cards.dispose(); opener.dispose(); editor.dispose(); monaco.editor.getModels().forEach((m) => m.dispose()); element.replaceChildren(); },
  };
};
