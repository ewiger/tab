// The trial's server: files with revisions, changes on disk, and a bridge from a WebSocket to
// language servers over stdio. Loopback only. In Tab this would be axum; nothing here is to be kept.
//   node server.mjs [port] [dist]
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";

const here = dirname(fileURLToPath(import.meta.url));
const root = realpathSync(resolve(here, "../.."));
const port = Number(process.argv[2] ?? 7410);
const dist = resolve(here, process.argv[3] ?? "dist");
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const origins = new Set([...hosts].map((h) => `http://${h}`));
const revision = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** The real path of a file of the worktree, or null when it is outside, hidden from the page, or no file. */
function inside(path) {
  const wanted = resolve(root, path);
  let real;
  try { real = realpathSync(wanted); } catch { return null; }
  if (!real.startsWith(root + sep)) return null;
  const parts = real.slice(root.length + 1).split(sep);
  if (parts.some((p) => p === ".git" || p === ".env" || p === "feedback")) return null;
  return real;
}

const git = (...args) => new Promise((ok, no) => execFile("git", ["-C", root, ...args], { maxBuffer: 64e6 }, (e, out) => (e && e.code !== 1 ? no(e) : ok(out))));

/** One entry per server. `rootDir` is where it looks for the project. */
const servers = {
  rust: { rootDir: root, cmd: join(here, ".tools/rust-analyzer"), args: [] },
  ts: { rootDir: join(root, "ui"), cmd: join(root, "ui/node_modules/.bin/tsc"), args: ["--lsp", "--stdio"] },
  hmd: { rootDir: join(root, "doc"), cmd: join(here, ".tools/hmd-lsp"), args: [] },
};

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".woff": "font/woff" };
const watchers = new Set(), bridges = new Set();
watch(root, { recursive: true }, (_event, name) => {
  if (!name || /(^|\/)(\.git|target|node_modules|dist|\.tools)(\/|$)|\.tab-tmp$/.test(name)) return;
  const full = join(root, name), stat = statSync(full, { throwIfNoEntry: false });
  // Neither editor tells a server about a file it has not open, so the bridge does.
  const type = !stat ? 3 : Date.now() - stat.birthtimeMs < 1000 ? 1 : 2;
  for (const notify of bridges) notify({ jsonrpc: "2.0", method: "workspace/didChangeWatchedFiles", params: { changes: [{ uri: pathToFileURL(full).href, type }] } });
  for (const res of watchers) res.write(`data: ${JSON.stringify({ path: name })}\n\n`);
});

const server = createServer(async (req, res) => {
  const send = (status, body, type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
  try {
    if (!hosts.has(req.headers.host)) return send(403, { error: "host" });
    if (req.method !== "GET" && !origins.has(req.headers.origin)) return send(403, { error: "origin" });
    const url = new URL(req.url, "http://x");
    const q = url.searchParams;
    if (url.pathname === "/api/root") return send(200, { root, roots: Object.fromEntries(Object.entries(servers).map(([k, s]) => [k, s.rootDir])) });
    if (url.pathname === "/api/tree") return send(200, (await git("ls-files", "-co", "--exclude-standard")).trim().split("\n"));
    if (url.pathname === "/api/search") {
      const out = await git("grep", "-nIF", "--untracked", "-m", "20", "-e", q.get("q"));
      return send(200, out.split("\n").filter(Boolean).slice(0, 500).map((l) => { const [, path, line, text] = /^([^:]*):(\d+):(.*)$/.exec(l); return { path, line: Number(line), text: text.slice(0, 300) }; }));
    }
    if (url.pathname === "/api/head") return send(200, { text: await git("show", `HEAD:${q.get("path")}`) });
    if (url.pathname === "/api/stat") {
      const file = inside(q.get("path") ?? "");
      if (!file) return send(404, {});
      const st = statSync(file);
      return send(200, { directory: st.isDirectory(), mtime: st.mtimeMs, ctime: st.ctimeMs, size: st.size });
    }
    if (url.pathname === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      res.write(":\n\n"); watchers.add(res); req.on("close", () => watchers.delete(res)); return;
    }
    if (url.pathname === "/api/file") {
      const file = inside(q.get("path") ?? "");
      if (!file) return send(404, { error: "no such file in the project" });
      if (req.method === "GET") { const bytes = readFileSync(file); return send(200, { text: bytes.toString("utf8"), revision: revision(bytes) }); }
      if (req.method === "PUT") {
        const chunks = []; for await (const c of req) chunks.push(c);
        const { text, base } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        // The whole save is here, and the new text on disk beside the file, before the file is looked at. From the
        // look to the rename nothing else of this server runs, so two saves through it cannot cross. A program that
        // writes the file itself can still fall between the two lines. Exchanging the two files (renameat2,
        // renamex_np) and looking at what came out should catch most of that; it was not tried.
        writeFileSync(`${file}.tab-tmp`, text);
        const bytes = readFileSync(file), now = revision(bytes);
        if (base !== now) { rmSync(`${file}.tab-tmp`); return send(409, { text: bytes.toString("utf8"), revision: now }); }
        renameSync(`${file}.tab-tmp`, file);
        return send(200, { revision: revision(Buffer.from(text)) });
      }
      return send(405, {});
    }
    const file = resolve(dist, "." + (url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname));
    if (!file.startsWith(dist + sep) || !existsSync(file)) return send(404, "not found", "text/plain");
    res.setHeader("cross-origin-opener-policy", "same-origin"); res.setHeader("cross-origin-embedder-policy", "credentialless");
    send(200, readFileSync(file), types[extname(file)] ?? "application/octet-stream");
  } catch (e) { if (!res.headersSent) send(500, { error: String(e) }); }
});

const wss = new WebSocketServer({ noServer: true });
let rust = null;
server.on("upgrade", (req, socket, head) => {
  const name = /^\/lsp\/(\w+)$/.exec(req.url)?.[1];
  const spec = name && Object.hasOwn(servers, name) ? servers[name] : null;
  if (!hosts.has(req.headers.host) || !origins.has(req.headers.origin) || !spec) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (name === "rust") rust?.close();
    const child = spawn(spec.cmd, spec.args, { cwd: spec.rootDir, stdio: ["pipe", "pipe", "ignore"] });
    if (name === "rust") rust = ws;
    console.log(name, "started", child.pid);
    child.on("error", (e) => { console.log(name, String(e)); ws.close(); });
    child.on("exit", () => { console.log(name, "ended", child.pid); ws.close(); });
    const write = (data) => { child.stdin.write(`Content-Length: ${data.length}\r\n\r\n`); child.stdin.write(data); };
    let ready = false;
    const notify = (m) => { if (ready) write(Buffer.from(JSON.stringify(m))); };
    bridges.add(notify);
    ws.on("close", () => { bridges.delete(notify); child.kill(); });
    ws.on("message", (data) => { ready ||= data.includes('"method":"initialized"'); write(data); });
    let buf = Buffer.alloc(0);
    child.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const h = buf.indexOf("\r\n\r\n"); if (h < 0) return;
        const n = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, h).toString())[1]);
        if (buf.length < h + 4 + n) return;
        ws.send(buf.subarray(h + 4, h + 4 + n).toString()); buf = buf.subarray(h + 4 + n);
      }
    });
  });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { for (const c of wss.clients) c.close(); setTimeout(() => process.exit(), 200); });
if (!existsSync(dist)) mkdirSync(dist);
server.listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/  serving ${dist}, files of ${root}`));
