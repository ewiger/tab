// Speaks LSP to one server over stdio, and prints what it can do. No editor.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [root, file, lang, word, cmd, ...args] = process.argv.slice(2);
const t0 = performance.now();
const p = spawn(cmd, args, { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
let id = 0, buf = Buffer.alloc(0);
const wait = new Map(), notes = [];
const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); p.stdin.write(`Content-Length: ${b.length}\r\n\r\n`); p.stdin.write(b); };
const req = (method, params) => new Promise((r) => { wait.set(++id, r); send({ id, method, params }); });
p.stdout.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const h = buf.indexOf("\r\n\r\n"); if (h < 0) return;
    const n = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, h).toString())[1]);
    if (buf.length < h + 4 + n) return;
    const m = JSON.parse(buf.subarray(h + 4, h + 4 + n).toString()); buf = buf.subarray(h + 4 + n);
    if (m.method && m.id !== undefined) send({ id: m.id, result: m.method === "workspace/configuration" ? m.params.items.map(() => null) : null });
    else if (m.method) { notes.push(m); if (m.method === "textDocument/publishDiagnostics") console.log("push diagnostics", m.params.uri.split("/").pop(), m.params.diagnostics.length, JSON.stringify(m.params.diagnostics[0])?.slice(0, 200)); }
    else { wait.get(m.id)?.(m); wait.delete(m.id); }
  }
});
const uri = pathToFileURL(file).href, rootUri = pathToFileURL(root).href, text = readFileSync(file, "utf8");
const init = await req("initialize", { processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "w" }], capabilities: { workspace: { configuration: true, didChangeWatchedFiles: { dynamicRegistration: true } }, window: { workDoneProgress: true }, textDocument: { publishDiagnostics: {}, diagnostic: {}, completion: { completionItem: { snippetSupport: true } }, hover: { contentFormat: ["markdown"] } }, general: { positionEncodings: ["utf-16"] } } });
console.log("initialize ms", Math.round(performance.now() - t0), JSON.stringify(init.result?.serverInfo), Object.keys(init.result.capabilities).join(" "), "sync", JSON.stringify(init.result.capabilities.textDocumentSync));
send({ method: "initialized", params: {} });
send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: lang, version: 1, text } } });
const off = text.indexOf(word), before = text.slice(0, off).split("\n");
const position = { line: before.length - 1, character: before.at(-1).length + 1 };
for (const [name, extra] of [["definition"], ["hover"], ["completion", { context: { triggerKind: 1 } }], ["diagnostic"]]) {
  for (const t = performance.now(); ; ) {
    const r = await req(`textDocument/${name}`, { textDocument: { uri }, position, ...extra });
    const v = r.result?.items ?? r.result, empty = !v || v.length === 0;
    if (!empty || name === "diagnostic" || performance.now() - t > 1000) { console.log(name, Math.round(performance.now() - t0), r.error ? JSON.stringify(r.error) : `${v?.length ?? ""} ${JSON.stringify(v?.[0] ?? v)?.slice(0, 260)}`); break; }
    await new Promise((r) => setTimeout(r, 300));
  }
}
await new Promise((r) => setTimeout(r, 1500));
console.log("notifications", [...new Set(notes.map((n) => n.method))].join(" "));
p.kill(); process.exit();
