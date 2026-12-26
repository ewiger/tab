import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { javascript } from "@codemirror/lang-javascript";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { rust } from "@codemirror/lang-rust";
import { LSPClient, LSPPlugin, Workspace, languageServerExtensions, type Transport, type WorkspaceFile } from "@codemirror/lsp-client";
import { setDiagnostics } from "@codemirror/lint";
import { diff, getChunks, getOriginalDoc, unifiedMergeView } from "@codemirror/merge";
import { EditorState, Transaction, type ChangeSet, type Extension, type Text } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { keymap, EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import type { CreateEditor } from "./adapter";
import { languageOf, serverFor, type ServerName } from "./api";

const byDisk = Transaction.userEvent.of("tab.disk");

/** One view for each open file. The client's own workspace cannot show a second file. */
class Files extends Workspace {
  files: (WorkspaceFile & { view: EditorView; version: number; doc: Text })[] = [];
  constructor(client: LSPClient, private show: (uri: string) => Promise<EditorView | null>) { super(client); }
  syncFiles() {
    const out: { file: WorkspaceFile; prevDoc: Text; changes: ChangeSet }[] = [];
    for (const file of this.files) {
      const plugin = LSPPlugin.get(file.view);
      if (!plugin || plugin.unsyncedChanges.empty) continue;
      out.push({ file, prevDoc: file.doc, changes: plugin.unsyncedChanges });
      file.doc = file.view.state.doc; file.version++; plugin.clear();
    }
    return out;
  }
  openFile(uri: string, languageId: string, view: EditorView) {
    const file = { uri, languageId, version: 1, doc: view.state.doc, view, getView: () => view };
    this.files.push(file); this.client.didOpen(file);
  }
  closeFile(uri: string) { if (this.getFile(uri)) { this.files = this.files.filter((f) => f.uri !== uri); this.client.didClose(uri); } }
  override displayFile(uri: string) { return this.show(uri); }
}

export const createCodeMirror: CreateEditor = (element, host) => {
  const views = new Map<string, EditorView>();
  const clients = new Map<ServerName, LSPClient>();
  let shown: string | null = null, endReview: (() => void) | null = null;
  const uri = (path: string) => `file://${encodeURI(`${host.roots.root}/${path}`)}`;
  const show = (path: string | null) => { for (const [p, v] of views) v.dom.parentElement!.style.display = p === path ? "" : "none"; shown = path; };

  const clientFor = (name: ServerName) => {
    let client = clients.get(name);
    if (client) return client;
    client = new LSPClient({
      rootUri: `file://${encodeURI(host.roots.roots[name])}`, timeout: 60000,
      extensions: languageServerExtensions(),
      workspace: (c) => new Files(c, async (target) => {
        const path = decodeURIComponent(target.slice("file://".length));
        if (!path.startsWith(`${host.roots.root}/`)) return null;
        const inside = path.slice(host.roots.root.length + 1);
        await host.goto(inside, { line: 0, character: 0 }).catch(() => null);
        return views.get(inside) ?? null;
      }),
    });
    clients.set(name, client);
    const ws = new WebSocket(`ws://${location.host}/lsp/${name}`), handlers = new Set<(v: string) => void>();
    const transport: Transport = { send: (m) => ws.send(m), subscribe: (h) => { handlers.add(h); }, unsubscribe: (h) => { handlers.delete(h); } };
    ws.onmessage = (e: MessageEvent<string>) => handlers.forEach((h) => h(e.data));
    ws.onopen = () => client.connect(transport);
    ws.onclose = () => { client.disconnect(); clients.delete(name); };
    return client;
  };

  /** Completion after `[[`, from the cards the page knows. */
  const cards = (c: CompletionContext) => {
    const m = c.matchBefore(/\[\[[^\]\n]*/);
    if (!m) return null;
    const closed = c.state.sliceDoc(c.pos, c.pos + 2) === "]]";
    return { from: m.from + 2, options: host.cards().map((f) => { const name = f.replace(/^doc/, "").replace(/\.hmd$/, ""); return { label: name, type: "text", apply: closed ? name : `${name}]]` }; }) };
  };
  const language = (path: string): Extension => {
    switch (languageOf(path)) {
      case "rust": return rust();
      case "typescript": return javascript({ typescript: true });
      case "typescriptreact": return javascript({ typescript: true, jsx: true });
      case "hmd": return [markdown({ base: markdownLanguage }), markdownLanguage.data.of({ autocomplete: cards })];
      case "markdown": return markdown({ base: markdownLanguage });
      default: return [];
    }
  };
  /** The TypeScript server gives its diagnostics only when asked, and the client does not ask. */
  const pullDiagnostics = (name: ServerName, path: string): Extension => {
    let timer = 0;
    const ask = (view: EditorView) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void (async () => {
        const client = clients.get(name), plugin = LSPPlugin.get(view);
        if (!client || !plugin) return;
        await client.initializing;
        client.sync();
        const doc = view.state.doc;
        const r = await client.request<unknown, { items?: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; message: string; severity?: number }[] }>("textDocument/diagnostic", { textDocument: { uri: uri(path) } });
        if (view.state.doc !== doc) return;
        view.dispatch(setDiagnostics(view.state, (r.items ?? []).map((d) => ({ from: plugin.fromPosition(d.range.start), to: plugin.fromPosition(d.range.end), message: d.message, severity: d.severity === 1 ? "error" as const : "warning" as const }))));
      })(), 500);
    };
    return [EditorView.updateListener.of((u) => { if (u.docChanged) ask(u.view); }), EditorView.domEventHandlers({ focus: (_e, view) => ask(view) })];
  };
  const create = (path: string, text: string) => {
    const parent = document.createElement("div"); element.append(parent);
    const server = serverFor(path);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: text, extensions: [
        keymap.of([{ key: "Mod-s", run: () => { host.save(path); return true; } }]),
        basicSetup, oneDark, language(path), autocompletion(),
        server ? clientFor(server).plugin(uri(path), languageOf(path)) : [],
        server === "ts" ? pullDiagnostics(server, path) : [],
        EditorView.updateListener.of((u) => { if (u.docChanged && !u.transactions.some((t) => t.isUserEvent("tab.disk"))) host.changed(path); }),
      ] }),
    });
    views.set(path, view);
    return view;
  };

  return {
    open(path, text, at) {
      endReview?.();
      const view = views.get(path) ?? create(path, text);
      show(path);
      if (at) { const line = view.state.doc.line(Math.min(at.line + 1, view.state.doc.lines)), pos = Math.min(line.from + at.character, line.to); view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) }); }
      view.focus();
    },
    close(path) { const v = views.get(path); v?.dom.parentElement?.remove(); v?.destroy(); views.delete(path); },
    text: (path) => views.get(path)?.state.doc.toString() ?? null,
    reload(path, text) {
      const view = views.get(path);
      if (!view) return;
      view.dispatch({ changes: diff(view.state.doc.toString(), text).map((c) => ({ from: c.fromA, to: c.toA, insert: text.slice(c.fromB, c.toB) })), annotations: byDisk });
    },
    review(path, base, proposed, undecided, done) {
      const back = shown; show(null);
      const parent = document.createElement("div"); element.append(parent);
      const view = new EditorView({ parent, state: EditorState.create({ doc: proposed, extensions: [basicSetup, oneDark, language(path), unifiedMergeView({ original: base, mergeControls: true, collapseUnchanged: {} }), EditorView.updateListener.of((u) => { if (begun && getChunks(u.state)?.chunks.length === 0) queueMicrotask(finish); })] }) });
      const begun = (getChunks(view.state)?.chunks.length ?? 0) > 0;
      const finish = () => { if (!endReview) return; endReview = null; const text = (undecided === "keep" ? view.state.doc : getOriginalDoc(view.state)).toString(); view.destroy(); parent.remove(); show(back); done(text); };
      endReview = finish;
    },
    endReview: () => endReview?.(),
    dispose() { for (const v of views.values()) v.destroy(); element.replaceChildren(); },
  };
};
