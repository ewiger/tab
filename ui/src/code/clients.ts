import { LanguageClient } from "vscode-languageclient/browser";
import { toSocket, WebSocketMessageReader, WebSocketMessageWriter } from "vscode-ws-jsonrpc";
import type * as vscodeApi from "vscode";
import type { CodeApi, CodeRoot } from "./api";

const selectors = { rust: [{ language: "rust" }], ts: [{ language: "typescript" }, { language: "typescriptreact" }], hmd: [{ language: "hmd" }] };
const NAMES = { rust: "Rust", ts: "TypeScript", hmd: "HyperMarkDown" };
/** VS Code's own language client, one for each server, started when a file of its kind opens; and the cards after `[[`. */
export function startServers(api: CodeApi, vscode: typeof vscodeApi, { root, roots, missing }: CodeRoot, tree: string[], note: (s: string) => void): void {
  // Where the vault is in the project: `doc/`, or nothing when the project is the vault.
  const vault = (roots["hmd"] ?? root).slice(root.length + 1);
  const cards = () => tree.filter((f) => f.startsWith(vault === "" ? "" : `${vault}/`) && f.endsWith(".hmd"));
  vscode.languages.registerCompletionItemProvider({ language: "hmd" }, {
    provideCompletionItems(doc, at) {
      const line = doc.lineAt(at).text, before = line.slice(0, at.character), start = before.lastIndexOf("[[");
      if (start < 0 || before.includes("]]", start)) return [];
      const closing = /^\]{0,2}/.exec(line.slice(at.character))?.[0].length ?? 0;
      const typed = before.slice(start + 2);
      return new vscode.CompletionList(cards().map((c) => { const name = (vault === "" ? `/${c}` : c.slice(vault.length)).replace(/\.hmd$/, ""), i = new vscode.CompletionItem(name, vscode.CompletionItemKind.File); i.range = new vscode.Range(at.line, start + 2, at.line, at.character); i.insertText = name + "]]".slice(closing); i.filterText = typed; return i; }).filter((i) => String(i.label).toLowerCase().includes(typed.toLowerCase())), true);
    },
  }, "[", "-", "/");
  const started = new Set<string>();
  const start = (doc: vscodeApi.TextDocument) => {
    const path = doc.uri.path, name = path.endsWith(".rs") ? "rust" : /\.tsx?$/.test(path) && path.startsWith(`${root}/ui/`) ? "ts" : path.endsWith(".hmd") ? "hmd" : null;
    if (!name || doc.uri.scheme !== "file" || started.has(name)) return;
    started.add(name);
    const get = missing[name];
    if (get !== undefined) return note(`No help with ${NAMES[name]} yet. To get it: ${get}`);
    const ws = api.lsp(name);
    ws.onopen = () => {
      const socket = toSocket(ws);
      const client = new LanguageClient(name, name, async () => ({ reader: new WebSocketMessageReader(socket), writer: new WebSocketMessageWriter(socket) }), {
        documentSelector: selectors[name], workspaceFolder: { uri: vscode.Uri.file(roots[name] ?? root), name, index: 0 },
      });
      void client.start().catch((e: unknown) => note(`${NAMES[name]}: ${String(e)}`));
    };
  };
  vscode.workspace.textDocuments.forEach(start);
  vscode.workspace.onDidOpenTextDocument(start);
}
