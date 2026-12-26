// What the editor asks of the server behind it, `code/server.mjs`.

const BASE = "/code";

export interface CodeRoot {
  /** The folder the server works in. */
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
  const res = await fetch(BASE + path, init);
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || body === null) throw new CodeError(res.status, body?.error ?? "The editor's server does not answer.");
  return body;
}

const at = (path: string) => `?path=${encodeURIComponent(path)}`;

export const codeApi = {
  root: () => ask<CodeRoot>("/root"),
  tree: () => ask<string[]>("/tree"),
  stat: (path: string) => ask<FileStat>(`/stat${at(path)}`),
  read: (path: string) => ask<FileText>(`/file${at(path)}`),
  save: (path: string, text: string, base: string) => ask<{ revision: string }>(`/file${at(path)}`, { method: "PUT", body: JSON.stringify({ text, base }) }),
  events: () => new EventSource(`${BASE}/events`),
  lsp: (name: string) => new WebSocket(`${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}${BASE}/lsp/${name}`),
};
