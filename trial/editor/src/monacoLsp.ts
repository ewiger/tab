import * as monaco from "monaco-editor/editor/editor.api";
import { MonacoLspClient, WebSocketTransport } from "#monaco-lsp";
import { serverFor, type ServerName } from "./api";

interface Message { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }
interface Diagnostic { message: string; range: { start: { line: number; character: number } }; code?: unknown; source?: string; data?: unknown }
interface Files { path(uri: monaco.Uri): string | null; load(path: string): Promise<void>; closed(): void }

/**
 * Monaco 0.58's own language client, with what it gets wrong mended between it and the socket:
 * it sends lower-case file names, offers every open file to every server, names no project,
 * drops a definition in a file that is not open, hides that it can complete imports, leaves what was
 * typed in front of a completion, throws an answer the server withdrew, and sends edits to a server that asked for whole
 * texts, as hmd-lsp does.
 */
export function connectMonaco(server: ServerName, root: string, files: Files): void {
  const ws = new WebSocket(`ws://${location.host}/lsp/${server}`);
  const waiting = new Map<number | string, Message>();
  const given = new Map<string, Diagnostic[]>();
  let wholeTexts = false;
  const real = (uri: string) => monaco.editor.getModels().find((m) => m.uri.toString(true).toLowerCase() === uri.toLowerCase())?.uri ?? null;
  const ours = (uri: string) => { const u = real(uri), path = u && files.path(u); return u && path && serverFor(path) === server ? u : null; };
  const socket = {
    onmessage: null as ((m: { data: string }) => void) | null,
    onclose: null as ((e: unknown) => void) | null,
    close: () => ws.close(),
    send(data: string) {
      const m = JSON.parse(data) as Message;
      if (m.method === "initialize") {
        const uri = monaco.Uri.file(root).toString();
        Object.assign(m.params ?? {}, { rootUri: uri, workspaceFolders: [{ uri, name: "project" }] });
        // The client can do these and does not say so. Without them no server offers a name that is not imported yet.
        const item = (m.params as { capabilities: { textDocument: { completion: { completionItem: Record<string, unknown> } } } }).capabilities.textDocument.completion.completionItem;
        Object.assign(item, { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] } });
      }
      const doc = m.params?.["textDocument"] as { uri: string } | undefined;
      if (doc) {
        const uri = ours(doc.uri);
        if (!uri) { if (m.id !== undefined) this.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "textDocument/diagnostic" ? { kind: "full", items: [] } : null }) }); return; }
        doc.uri = uri.toString();
        if (wholeTexts && m.method === "textDocument/didChange" && m.params) m.params["contentChanges"] = [{ text: monaco.editor.getModel(uri)?.getValue() ?? "" }];
      }
      // Without its code a server does not know which diagnostic a fix is wanted for.
      if (m.method === "textDocument/codeAction") for (const d of (m.params as { context: { diagnostics: Diagnostic[] } }).context.diagnostics) Object.assign(d, given.get(doc?.uri ?? "")?.find((g) => g.message === d.message && g.range.start.line === d.range.start.line && g.range.start.character === d.range.start.character));
      if (m.id !== undefined && m.method) waiting.set(m.id, m);
      ws.send(JSON.stringify(m));
    },
  };
  ws.onmessage = async (e: MessageEvent<string>) => {
    const m = JSON.parse(e.data) as Message;
    const question = m.method === undefined && m.id !== undefined ? waiting.get(m.id) : undefined, asked = question?.method;
    if (m.method === undefined && m.id !== undefined) waiting.delete(m.id);
    // rust-analyzer gives up an answer when the text has changed, and says so. The client throws it into the page.
    const code = (m.error as { code?: number } | undefined)?.code;
    if (code === -32801 || code === -32802 || code === -32800) { delete m.error; m.result = null; }
    if (asked === "initialize") {
      const sync = (m.result as { capabilities?: { textDocumentSync?: number | { change?: number } } }).capabilities?.textDocumentSync;
      wholeTexts = (typeof sync === "object" ? sync.change : sync) === 1;
    }
    if (asked && /\/(definition|declaration|typeDefinition|implementation|references)$/.test(asked) && m.result) {
      const all = (Array.isArray(m.result) ? m.result : [m.result]) as { uri?: string; targetUri?: string }[], kept = [];
      for (const l of all) {
        const path = files.path(monaco.Uri.parse(l.uri ?? l.targetUri ?? ""));
        if (path) try { await files.load(path); kept.push(l); } catch { /* not a file the server gives out */ }
      }
      m.result = kept;
    }
    const about = (question?.params?.["textDocument"] as { uri: string } | undefined)?.uri;
    if (asked === "textDocument/diagnostic" && about && m.result) given.set(about, structuredClone((m.result as { items?: Diagnostic[] }).items ?? []));
    if (m.method === "textDocument/publishDiagnostics") { const p = m.params as unknown as { uri: string; diagnostics: Diagnostic[] }; given.set(p.uri, structuredClone(p.diagnostics)); }
    // The client gives up a whole rename when one of its files is not open, and says nothing.
    const edits = [asked === "codeAction/resolve" || asked === "textDocument/rename" ? m.result : null, asked === "codeAction/resolve" ? (m.result as { edit?: unknown } | null)?.edit : null, m.method === "workspace/applyEdit" ? m.params?.["edit"] : null] as ({ changes?: Record<string, unknown>; documentChanges?: { textDocument?: { uri: string } }[] } | null | undefined)[];
    for (const e of edits) for (const uri of [...Object.keys(e?.changes ?? {}), ...(e?.documentChanges ?? []).flatMap((c) => c.textDocument?.uri ?? [])]) { const path = files.path(monaco.Uri.parse(uri)); if (path) await files.load(path); }
    if (asked === "textDocument/completion" && m.result) complete(m.result, question?.params);
    decode(m);
    socket.onmessage?.({ data: JSON.stringify(m) });
  };
  ws.onclose = (e) => { socket.onclose?.(e); files.closed(); };
  ws.onopen = () => new MonacoLspClient(WebSocketTransport.fromWebSocket(socket));
}

/** An item with no range of its own replaces the word at the caret. The client puts it after what was typed. */
function complete(result: unknown, params: Record<string, unknown> | undefined): void {
  const { textDocument, position } = params as { textDocument: { uri: string }; position: { line: number; character: number } };
  const items = (Array.isArray(result) ? result : (result as { items: unknown[] }).items) as { label: string; insertText?: string; textEdit?: unknown }[];
  const word = monaco.editor.getModel(monaco.Uri.parse(textDocument.uri))?.getWordUntilPosition({ lineNumber: position.line + 1, column: position.character + 1 });
  if (!word) return;
  for (const i of items) i.textEdit ??= { newText: i.insertText ?? i.label, range: { start: { line: position.line, character: word.startColumn - 1 }, end: position } };
}

/** The client looks files up by their name without percent signs, and servers send it with them. */
function decode(value: unknown): void {
  if (!value || typeof value !== "object") return;
  const v = value as Record<string, unknown>;
  for (const k of Object.keys(v)) {
    if ((k === "uri" || k === "targetUri") && typeof v[k] === "string") v[k] = monaco.Uri.parse(v[k]).toString(true);
    else decode(v[k]);
  }
}
