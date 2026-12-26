// VS Code's workbench in Tab's own page, over the trial server's files and language servers.
import "@codingame/monaco-vscode-theme-defaults-default-extension";
import "@codingame/monaco-vscode-theme-seti-default-extension";
import "@codingame/monaco-vscode-rust-default-extension";
import "@codingame/monaco-vscode-typescript-basics-default-extension";
import "@codingame/monaco-vscode-markdown-basics-default-extension";
import "vscode/localExtensionHost";
import { initialize } from "@codingame/monaco-vscode-api";
import { ExtensionHostKind, registerExtension } from "@codingame/monaco-vscode-api/extensions";
import { Emitter } from "@codingame/monaco-vscode-api/vscode/vs/base/common/event";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { FileChangeType, FileSystemProviderCapabilities, FileSystemProviderError, FileSystemProviderErrorCode, FileType } from "@codingame/monaco-vscode-api/vscode/vs/platform/files/common/files";
import accessibility from "@codingame/monaco-vscode-accessibility-service-override";
import configuration from "@codingame/monaco-vscode-configuration-service-override";
import dialogs from "@codingame/monaco-vscode-dialogs-service-override";
import environment from "@codingame/monaco-vscode-environment-service-override";
import explorer from "@codingame/monaco-vscode-explorer-service-override";
import extensions from "@codingame/monaco-vscode-extensions-service-override";
import filesService, { registerFileSystemOverlay } from "@codingame/monaco-vscode-files-service-override";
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
import banner from "@codingame/monaco-vscode-view-banner-service-override";
import statusBar from "@codingame/monaco-vscode-view-status-bar-service-override";
import titleBar from "@codingame/monaco-vscode-view-title-bar-service-override";
import workbench from "@codingame/monaco-vscode-workbench-service-override";
import { toSocket, WebSocketMessageReader, WebSocketMessageWriter } from "vscode-ws-jsonrpc";
import type * as vscodeApi from "vscode";

const note = (s: string) => { document.getElementById("note")!.textContent = s; };
const workers: Record<string, () => Worker> = {
  editorWorkerService: () => new Worker(new URL("@codingame/monaco-vscode-editor-api/esm/vs/editor/editor.worker.js", import.meta.url), { type: "module" }),
  TextMateWorker: () => new Worker(new URL("@codingame/monaco-vscode-textmate-service-override/worker", import.meta.url), { type: "module" }),
  OutputLinkDetectionWorker: () => new Worker(new URL("@codingame/monaco-vscode-output-service-override/worker", import.meta.url), { type: "module" }),
  LocalFileSearchWorker: () => new Worker(new URL("@codingame/monaco-vscode-search-service-override/worker", import.meta.url), { type: "module" }),
};
(window as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: (_: string, label: string) => { const w = workers[label]; if (!w) throw new Error(`no worker ${label}`); return w(); } };

const { root, roots } = (await (await fetch("/api/root")).json()) as { root: string; roots: Record<string, string> };
const missing = () => FileSystemProviderError.create("not found", FileSystemProviderErrorCode.FileNotFound);
/** The project's files over Tab's API, where `file:` is the project itself. */
class ProjectFiles {
  private changes = new Emitter<{ type: FileChangeType; resource: URI }[]>();
  private revisions = new Map<string, string>();
  capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive;
  onDidChangeCapabilities = new Emitter<void>().event;
  onDidChangeFile = this.changes.event;
  constructor(private tree: string[]) {
    new EventSource("/api/events").onmessage = (m) => {
      const { path } = JSON.parse(m.data as string) as { path: string };
      const known = this.tree.includes(path); if (!known) this.tree.push(path);
      this.changes.fire([{ type: known ? FileChangeType.UPDATED : FileChangeType.ADDED, resource: URI.file(`${root}/${path}`) }]);
    };
  }
  private path(r: URI) { if (r.path === root) return ""; if (!r.path.startsWith(`${root}/`)) throw missing(); return r.path.slice(root.length + 1); }
  watch() { return { dispose() {} }; }
  async stat(r: URI) {
    const path = this.path(r), res = path === "" || this.tree.some((f) => f === path || f.startsWith(`${path}/`)) ? await fetch(`/api/stat?path=${encodeURIComponent(path || "doc")}`) : null;
    if (!res?.ok) throw missing();
    const s = (await res.json()) as { directory: boolean; mtime: number; ctime: number; size: number };
    return { type: s.directory ? FileType.Directory : FileType.File, mtime: s.mtime, ctime: s.ctime, size: s.size };
  }
  async readdir(r: URI): Promise<[string, FileType][]> {
    const p = this.path(r), prefix = p ? `${p}/` : "", out = new Map<string, FileType>();
    for (const f of this.tree) if (f.startsWith(prefix)) { const [name, ...rest] = f.slice(prefix.length).split("/"); out.set(name!, rest.length ? FileType.Directory : FileType.File); }
    if (!out.size) throw missing();
    return [...out];
  }
  async readFile(r: URI) {
    const path = this.path(r), res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
    if (!res.ok) throw missing();
    const f = (await res.json()) as { text: string; revision: string }; this.revisions.set(path, f.revision);
    return new TextEncoder().encode(f.text);
  }
  async writeFile(r: URI, content: Uint8Array) {
    const path = this.path(r), res = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ text: new TextDecoder().decode(content), base: this.revisions.get(path) }) });
    // Not `Unavailable`, `NoPermissions` or `FileNotFound`: for those the library writes the text to a
    // file system in memory instead, and the editor shows the file as saved.
    if (!res.ok) throw FileSystemProviderError.create(res.status === 409 ? "the file changed on disk" : "refused", FileSystemProviderErrorCode.Unknown);
    this.revisions.set(path, ((await res.json()) as { revision: string }).revision);
  }
  async mkdir() { throw missing(); } async delete() { throw missing(); } async rename() { throw missing(); }
}
registerFileSystemOverlay(1, new ProjectFiles((await (await fetch("/api/tree")).json()) as string[]) as never);

await initialize({
  ...accessibility(), ...configuration(), ...dialogs(), ...environment(), ...explorer(), ...extensions(), ...filesService(), ...host(), ...keybindings(), ...languages(), ...lifecycle(), ...log(),
  ...markers(), ...model(), ...notifications(), ...outline(), ...output(), ...preferences(), ...quickaccess({ shouldUseGlobalPicker: () => true }), ...scm(), ...search(), ...snippets(), ...storage(),
  ...terminal(), ...textmate(), ...theme(), ...banner(), ...statusBar(), ...titleBar(), ...workbench(),
}, document.getElementById("workbench")!, {
  workspaceProvider: { trusted: true, async open() { return false; }, workspace: { folderUri: URI.file(root) } },
  configurationDefaults: { "workbench.colorTheme": "Default Dark Modern", "workbench.startupEditor": "none", "security.workspace.trust.enabled": false, "files.autoSave": "off" },
  productConfiguration: { nameShort: "Tab", nameLong: "Tab" },
} as never);

const tab = registerExtension({ name: "tab", publisher: "tab", version: "0.0.1", engines: { vscode: "*" }, contributes: { languages: [{ id: "hmd", extensions: [".hmd"] }, { id: "typescriptreact", extensions: [".tsx"] }] } }, ExtensionHostKind.LocalProcess);
const vscode = (await tab.getApi()) as typeof vscodeApi;
const { LanguageClient } = await import("vscode-languageclient/browser");
const cards = ((await (await fetch("/api/tree")).json()) as string[]).filter((f) => f.startsWith("doc/") && f.endsWith(".hmd"));
vscode.languages.registerCompletionItemProvider({ language: "hmd" }, {
  provideCompletionItems(doc, at) {
    const before = doc.lineAt(at).text.slice(0, at.character), start = before.lastIndexOf("[[");
    if (start < 0 || before.includes("]]", start)) return [];
    return cards.map((c) => { const name = c.replace(/^doc/, "").replace(/\.hmd$/, ""), i = new vscode.CompletionItem(name, vscode.CompletionItemKind.File); i.range = new vscode.Range(at.line, start + 2, at.line, at.character); i.insertText = name; return i; });
  },
}, "[");
const started = new Set<string>();
const start = (doc: vscodeApi.TextDocument) => {
  const path = doc.uri.path, name = path.endsWith(".rs") ? "rust" : /\.tsx?$/.test(path) && path.startsWith(`${root}/ui/`) ? "ts" : path.endsWith(".hmd") ? "hmd" : null;
  if (!name || doc.uri.scheme !== "file" || started.has(name)) return;
  started.add(name);
  const ws = new WebSocket(`ws://${location.host}/lsp/${name}`);
  ws.onopen = () => {
    const socket = toSocket(ws);
    const client = new LanguageClient(name, name, async () => ({ reader: new WebSocketMessageReader(socket), writer: new WebSocketMessageWriter(socket) }), {
      documentSelector: { rust: [{ language: "rust" }], ts: [{ language: "typescript" }, { language: "typescriptreact" }], hmd: [{ language: "hmd" }] }[name]!,
      workspaceFolder: { uri: vscode.Uri.file(roots[name]!), name, index: 0 },
    } as never);
    void client.start().then(() => note(`${name} started`));
  };
};
vscode.workspace.textDocuments.forEach(start);
vscode.workspace.onDidOpenTextDocument(start);
Object.assign(window, { vscode });
const first = new URLSearchParams(location.search).get("file");
if (first) await vscode.window.showTextDocument(vscode.Uri.file(`${root}/${first}`));
