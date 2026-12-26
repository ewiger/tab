import { Emitter } from "@codingame/monaco-vscode-api/vscode/vs/base/common/event";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { FileChangeType, FileSystemProviderCapabilities, FileSystemProviderError, FileSystemProviderErrorCode, FileType } from "@codingame/monaco-vscode-api/vscode/vs/platform/files/common/files";
import type * as vscodeApi from "vscode";

const missing = () => FileSystemProviderError.create("not found", FileSystemProviderErrorCode.FileNotFound);
const decoder = new TextDecoder(), encoder = new TextEncoder();
async function revisionOf(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return [...hash].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The project's files over Tab's API, as the provider of `file:` for VS Code's services. */
export class ProjectFiles {
  private changes = new Emitter<{ type: FileChangeType; resource: URI }[]>();
  /** The disk text each open document started from. The last one read will not do: a search reads a file too. */
  private bases = new Map<string, string>();
  private vscode: typeof vscodeApi | null = null;
  capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive;
  onDidChangeCapabilities = new Emitter<void>().event;
  onDidChangeFile = this.changes.event;
  /** Without `follow`, Tab's shell watches the disk, and this only reads. */
  constructor(private root: string, private tree: string[], follow = true) {
    new EventSource("/api/events").onmessage = (m) => {
      const { path } = JSON.parse(m.data as string) as { path: string };
      const known = this.tree.includes(path); if (!known) this.tree.push(path);
      if (!follow) return;
      this.changes.fire([{ type: known ? FileChangeType.UPDATED : FileChangeType.ADDED, resource: URI.file(`${this.root}/${path}`) }]);
      void this.tell(path);
    };
  }
  /** Follows the open documents: one that is not edited is what the disk held. */
  follow(vscode: typeof vscodeApi): void {
    this.vscode = vscode;
    const note = (d: vscodeApi.TextDocument) => { if (d.uri.scheme === "file" && !d.isDirty) this.bases.set(d.uri.path, d.getText()); };
    vscode.workspace.textDocuments.forEach(note);
    vscode.workspace.onDidOpenTextDocument(note);
    vscode.workspace.onDidChangeTextDocument((e) => note(e.document));
  }
  /** VS Code says nothing of a change on disk to an edited file until it is saved. TAB-0012 wants it said at once. */
  private async tell(path: string) {
    const vscode = this.vscode, full = `${this.root}/${path}`, doc = vscode?.workspace.textDocuments.find((d) => d.uri.path === full && d.uri.scheme === "file");
    if (!vscode || !doc?.isDirty) return;
    const now = await this.text(path).catch(() => null);
    if (now === null || now === this.bases.get(full) || now === doc.getText()) return;
    const choice = await vscode.window.showWarningMessage(`${path} changed on disk while you were editing it.`, "Compare", "Keep mine", "Take theirs");
    if (choice === "Compare") { await vscode.window.showTextDocument(doc); await vscode.commands.executeCommand("workbench.files.action.compareWithSaved"); }
    if (choice === "Keep mine") this.bases.set(full, now);
    if (choice === "Take theirs") { await vscode.window.showTextDocument(doc); await vscode.commands.executeCommand("workbench.action.files.revert"); }
  }
  private path(r: URI) { if (r.path === this.root) return ""; if (!r.path.startsWith(`${this.root}/`)) throw missing(); return r.path.slice(this.root.length + 1); }
  private async text(path: string) {
    const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
    if (!res.ok) throw missing();
    return ((await res.json()) as { text: string }).text;
  }
  watch() { return { dispose() {} }; }
  async stat(r: URI) {
    // The disk is asked, and not the list: a file somebody has just made may not be in the list yet.
    const path = this.path(r), res = await fetch(`/api/stat?path=${encodeURIComponent(path || "doc")}`);
    if (!res.ok) throw missing();
    const s = (await res.json()) as { directory: boolean; mtime: number; ctime: number; size: number };
    return { type: s.directory ? FileType.Directory : FileType.File, mtime: s.mtime, ctime: s.ctime, size: s.size };
  }
  async readdir(r: URI): Promise<[string, FileType][]> {
    const p = this.path(r), prefix = p ? `${p}/` : "", out = new Map<string, FileType>();
    for (const f of this.tree) if (f.startsWith(prefix)) { const [name = "", ...rest] = f.slice(prefix.length).split("/"); out.set(name, rest.length ? FileType.Directory : FileType.File); }
    if (!out.size) throw missing();
    return [...out];
  }
  async readFile(r: URI) { return encoder.encode(await this.text(this.path(r))); }
  async writeFile(r: URI, content: Uint8Array) {
    const path = this.path(r), text = decoder.decode(content), base = this.bases.get(r.path);
    if (base === undefined) throw FileSystemProviderError.create("the file was not open", FileSystemProviderErrorCode.NoPermissions);
    const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ text, base: await revisionOf(base) }) });
    // The same code as at first, which the overlay swallowed.
    if (!res.ok) { void this.tell(path); throw FileSystemProviderError.create("the file changed on disk", FileSystemProviderErrorCode.Unavailable); }
    this.bases.set(r.path, text);
  }
  async mkdir() { throw missing(); } async delete() { throw missing(); } async rename() { throw missing(); }
}
