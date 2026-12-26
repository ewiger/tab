export interface FileText { text: string; revision: string }
export interface Hit { path: string; line: number; text: string }
export interface Roots { root: string; roots: Record<ServerName, string> }
export type ServerName = "rust" | "ts" | "hmd";

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok && r.status !== 409) throw new Error(`${r.status} ${url}`);
  return (await r.json()) as T;
}
const at = (path: string) => encodeURIComponent(path);
export const api = {
  root: () => json<Roots>("/api/root"),
  tree: () => json<string[]>("/api/tree"),
  search: (q: string) => json<Hit[]>(`/api/search?q=${at(q)}`),
  head: (path: string) => json<{ text: string }>(`/api/head?path=${at(path)}`),
  read: (path: string) => json<FileText>(`/api/file?path=${at(path)}`),
  /** Saves over the revision `base`. When the disk holds another, nothing is written and that version comes back. */
  async save(path: string, text: string, base: string): Promise<{ ok: true; revision: string } | { ok: false; theirs: FileText }> {
    const r = await fetch(`/api/file?path=${at(path)}`, { method: "PUT", body: JSON.stringify({ text, base }) });
    if (r.status === 409) return { ok: false, theirs: (await r.json()) as FileText };
    if (!r.ok) throw new Error(`${r.status}`);
    return { ok: true, revision: ((await r.json()) as FileText).revision };
  },
  onDisk(listener: (path: string) => void): () => void {
    const s = new EventSource("/api/events");
    s.onmessage = (m) => listener((JSON.parse(m.data as string) as { path: string }).path);
    return () => s.close();
  },
};

export const serverFor = (path: string): ServerName | null =>
  path.endsWith(".rs") ? "rust" : /\.(ts|tsx)$/.test(path) && path.startsWith("ui/") ? "ts" : path.endsWith(".hmd") ? "hmd" : null;
export const languageOf = (path: string): string =>
  ({ rs: "rust", ts: "typescript", tsx: "typescriptreact", hmd: "hmd", md: "markdown", css: "css", json: "json", html: "html" })[path.split(".").pop() ?? ""] ?? "plaintext";

/** The parts of `from` and `to` that differ, as one replacement. */
export function replacement(from: string, to: string): { from: number; to: number; insert: string } {
  let a = 0;
  while (a < from.length && a < to.length && from[a] === to[a]) a++;
  let b = 0;
  while (b < from.length - a && b < to.length - a && from[from.length - 1 - b] === to[to.length - 1 - b]) b++;
  return { from: a, to: from.length - b, insert: to.slice(a, to.length - b) };
}
