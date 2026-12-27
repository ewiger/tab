import { Emitter } from "@codingame/monaco-vscode-api/vscode/vs/base/common/event";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { FileChangeType, FileSystemProviderCapabilities, FileSystemProviderError, FileSystemProviderErrorCode, FileType } from "@codingame/monaco-vscode-api/vscode/vs/platform/files/common/files";
import type * as vscodeApi from "vscode";
import type { CodeApi } from "./api";

const missing = () => FileSystemProviderError.create("not found", FileSystemProviderErrorCode.FileNotFound);
const refused = () => FileSystemProviderError.create("Tab's editor does not make, move or remove files", FileSystemProviderErrorCode.NoPermissions);
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();

/** A text as VS Code holds it: with no mark at its start, and one kind of line end. */
const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

async function revisionOf(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The project's files over the editor's server, as the provider of `file:` for VS Code's services. */
export class ProjectFiles {
  private changes = new Emitter<{ type: FileChangeType; resource: URI }[]>();
  /** The disk text each open document started from. The last one read will not do: a search reads a file too. */
  private bases = new Map<string, string>();
  /** The last texts read of each file, the newest first. */
  private reads = new Map<string, string[]>();
  /** The texts on their way to the disk, of which the disk may tell before the server answers. */
  private writing = new Map<string, string>();
  /** The files the person is being asked about, so that saving by itself does not ask again and again. */
  private asking = new Set<string>();
  private vscode: typeof vscodeApi | null = null;
  capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive;
  onDidChangeCapabilities = new Emitter<void>().event;
  onDidChangeFile = this.changes.event;

  private listing: number | undefined;

  constructor(
    private api: CodeApi,
    private root: string,
    private tree: string[],
    private saved: (path: string) => void,
    private listed: () => void,
  ) {
    api.events().onmessage = (m) => {
      const { path, gone } = JSON.parse(m.data as string) as { path: string; gone: boolean };
      const known = tree.includes(path);
      this.changes.fire([{ type: gone ? FileChangeType.DELETED : known ? FileChangeType.UPDATED : FileChangeType.ADDED, resource: URI.file(`${root}/${path}`) }]);
      if (gone === known) this.list();
      if (!gone) void this.tell(path);
    };
  }

  /** Asks for the list of files again, for only Git knows whether a new one belongs in it. Many changes at once ask once. */
  private list(): void {
    window.clearTimeout(this.listing);
    this.listing = window.setTimeout(() => {
      this.api.tree().then(
        (now) => {
          if (now.length === this.tree.length && now.every((p, i) => p === this.tree[i])) return;
          // In place, for the editor's other parts hold the same list.
          this.tree.length = 0;
          for (const p of now) this.tree.push(p);
          this.listed();
        },
        () => undefined,
      );
    }, 300);
  }

  /**
   * Follows the open documents: one that is not edited is what the disk held. A document may say so for a
   * moment after its first edit too, so its text has to be the one read last; or, when it has just been opened, one of the last.
   */
  follow(vscode: typeof vscodeApi): void {
    this.vscode = vscode;
    const note = (d: vscodeApi.TextDocument) => {
      if (d.uri.scheme !== "file" || d.isDirty) return;
      const text = plain(d.getText());
      const reads = this.reads.get(d.uri.path) ?? [];
      const read = (this.bases.has(d.uri.path) ? reads.slice(0, 1) : reads).find((r) => plain(r) === text);
      if (read !== undefined) this.bases.set(d.uri.path, read);
    };
    vscode.workspace.textDocuments.forEach(note);
    vscode.workspace.onDidOpenTextDocument(note);
    vscode.workspace.onDidChangeTextDocument((e) => note(e.document));
  }

  /** Whether the disk holds something else than this page read or wrote last. */
  private async differs(path: string): Promise<boolean> {
    const full = `${this.root}/${path}`;
    const now = await this.api.read(path).then((f) => f.text, () => null);
    return now !== null && now !== this.bases.get(full) && now !== this.writing.get(full);
  }

  /** VS Code says nothing of a change on disk to an edited file until it is saved. Tab says it at once. */
  private async tell(path: string): Promise<void> {
    const vscode = this.vscode;
    const full = `${this.root}/${path}`;
    const doc = vscode?.workspace.textDocuments.find((d) => d.uri.path === full && d.uri.scheme === "file");
    if (vscode === null || !doc?.isDirty || this.asking.has(path)) return;
    // Twice, for a save of our own may end between the reading and the comparing.
    if (!(await this.differs(path)) || !(await this.differs(path))) return;
    const { text } = await this.api.read(path);
    // The same edit was made on both sides, so there is nothing to choose.
    if (plain(text) === plain(doc.getText())) return void this.bases.set(full, text);
    if (this.asking.has(path)) return;
    this.asking.add(path);
    try {
      for (;;) {
        const choice = await vscode.window.showWarningMessage(`${path} changed on disk while you were editing it. It is not saved until you choose.`, "Compare", "Keep mine", "Take theirs");
        if (choice === "Compare") {
          await vscode.window.showTextDocument(doc);
          await vscode.commands.executeCommand("workbench.files.action.compareWithSaved");
          continue;
        }
        if (choice === "Take theirs") {
          await vscode.window.showTextDocument(doc);
          await vscode.commands.executeCommand("workbench.action.files.revert");
        }
        if (choice === "Keep mine") {
          // Over what is there now, and not over what was there when the question was put. VS Code would refuse
          // to write a file that is newer than what it read, so it is written here and then read again.
          const theirs = (await this.api.read(path)).text;
          const mine = (theirs.startsWith("\uFEFF") ? "\uFEFF" : "") + doc.getText();
          this.writing.set(full, mine);
          try {
            await this.api.save(path, mine, await revisionOf(theirs));
          } finally {
            this.writing.delete(full);
          }
          this.bases.set(full, mine);
          this.saved(path);
          await vscode.window.showTextDocument(doc);
          await vscode.commands.executeCommand("workbench.action.files.revert");
        }
        return;
      }
    } finally {
      this.asking.delete(path);
    }
  }

  /** One word about a file that was not saved: the question, when it changed on disk, and else the reason. */
  async notSaved(uri: URI, why: string): Promise<void> {
    const path = this.path(uri);
    if (await this.differs(path)) return this.tell(path);
    void this.vscode?.window.showErrorMessage(`${path} is not saved. ${why}`);
  }

  private path(r: URI): string {
    if (r.path === this.root) return "";
    if (!r.path.startsWith(`${this.root}/`)) throw missing();
    return r.path.slice(this.root.length + 1);
  }

  /** VS Code looks for a project's settings for it at every start, and few projects have any. */
  private notThere(path: string): boolean {
    return /^\.vscode(\/|$)/.test(path) && !this.tree.some((f) => f === path || f.startsWith(`${path}/`));
  }

  watch() {
    return { dispose() {} };
  }

  async stat(r: URI) {
    // The disk is asked, and not the list: a file somebody has just made may not be in the list yet.
    const path = this.path(r);
    if (this.notThere(path)) throw missing();
    const s = await this.api.stat(path === "" ? "." : path).catch(() => {
      throw missing();
    });
    return { type: s.directory ? FileType.Directory : FileType.File, mtime: s.mtime, ctime: s.ctime, size: s.size };
  }

  async readdir(r: URI): Promise<[string, FileType][]> {
    const path = this.path(r);
    const prefix = path === "" ? "" : `${path}/`;
    const out = new Map<string, FileType>();
    for (const f of this.tree) {
      if (!f.startsWith(prefix)) continue;
      const [name = "", ...rest] = f.slice(prefix.length).split("/");
      out.set(name, rest.length > 0 ? FileType.Directory : FileType.File);
    }
    if (out.size === 0) throw missing();
    return [...out];
  }

  async readFile(r: URI): Promise<Uint8Array> {
    if (this.notThere(this.path(r))) throw missing();
    const file = await this.api.read(this.path(r)).catch(() => {
      throw missing();
    });
    this.reads.set(r.path, [file.text, ...(this.reads.get(r.path) ?? [])].slice(0, 3));
    return encoder.encode(file.text);
  }

  async writeFile(r: URI, content: Uint8Array): Promise<void> {
    const path = this.path(r);
    const text = decoder.decode(content);
    const base = this.bases.get(r.path);
    if (base === undefined) throw FileSystemProviderError.create("the file was not open", FileSystemProviderErrorCode.NoPermissions);
    if (this.asking.has(path)) throw FileSystemProviderError.create("the file changed on disk, and waits for your choice", FileSystemProviderErrorCode.NoPermissions);
    this.writing.set(r.path, text);
    try {
      await this.api.save(path, text, await revisionOf(base));
      this.bases.set(r.path, text);
      this.reads.set(r.path, [text]);
    } catch (e: unknown) {
      // Not "unavailable": for that one the library writes to a file system in memory and shows the file as saved.
      throw FileSystemProviderError.create(e instanceof Error ? e.message : String(e), FileSystemProviderErrorCode.NoPermissions);
    } finally {
      this.writing.delete(r.path);
    }
    this.saved(path);
  }

  async mkdir(): Promise<void> {
    throw refused();
  }
  async delete(): Promise<void> {
    throw refused();
  }
  async rename(): Promise<void> {
    throw refused();
  }
}
