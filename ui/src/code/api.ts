// What the editor asks of the server behind it, `code/server.mjs`.

/** The server works on every project that Tab knows, and each has its own address there. */
const base = (project: string) => `/code/p/${encodeURIComponent(project)}`;

export interface CodeRoot {
  /** The project's folder. */
  root: string;
  /** Where each language server looks for its project. */
  roots: Record<string, string>;
  /** The language servers that are not installed, each with how to get it. */
  missing: Record<string, string>;
}

export interface FileText {
  text: string;
  revision: string;
}

export interface FileStat {
  directory: boolean;
  mtime: number;
  ctime: number;
  size: number;
}

export class CodeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function ask<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || body === null) throw new CodeError(res.status, body?.error ?? "The editor's server does not answer.");
  return body;
}

const at = (path: string) => `?path=${encodeURIComponent(path)}`;

export type CodeApi = ReturnType<typeof codeApi>;

export function codeApi(project: string) {
  const to = base(project);
  return {
    root: () => ask<CodeRoot>(`${to}/root`),
    tree: () => ask<string[]>(`${to}/tree`),
    stat: (path: string) => ask<FileStat>(`${to}/stat${at(path)}`),
    read: (path: string) => ask<FileText>(`${to}/file${at(path)}`),
    save: (path: string, text: string, base: string) => ask<{ revision: string }>(`${to}/file${at(path)}`, { method: "PUT", body: JSON.stringify({ text, base }) }),
    events: () => new EventSource(`${to}/events`),
    lsp: (name: string) => new WebSocket(`${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}${to}/lsp/${name}`),
  };
}
