// The files and the language servers behind Tab's code editor. An experiment
// (issue 0025): what stays of it moves into `tab`.
//
// Loopback only, for one page and one folder. It reads and writes files that are
// there already, and starts a language server when a file needs one. It runs no
// shell, and it makes, moves and removes no file.
//
//   node code/server.mjs [FOLDER]     PORT (7343) and TAB_PAGE say where
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";

const here = dirname(fileURLToPath(import.meta.url));
const root = realpathSync(process.argv[2] ?? join(here, ".."));
const port = Number(process.env.PORT ?? 7343);
const page = process.env.TAB_PAGE ?? "http://localhost:5173";
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const MAX = 8 * 1024 * 1024;

const revision = (bytes) => createHash("sha256").update(bytes).digest("hex");
const CLOSED = new Set([".git", "feedback", ".run"]);
/** Whether a path of the project is kept from the page: Git's own files, secrets, and people's feedback. */
const closed = (path) => path.split("/").some((p) => CLOSED.has(p) || p === ".env" || p.startsWith(".env."));

/** The real path of a file of the project, or null when it is outside, closed, or not there. */
function inside(path) {
  let real;
  try { real = realpathSync(resolve(root, path)); } catch { return null; }
  if (real === root) return real;
  return real.startsWith(root + sep) && !closed(real.slice(root.length + 1)) ? real : null;
}

const git = (...args) => new Promise((ok, no) => execFile("git", ["-C", root, ...args], { maxBuffer: 64e6 }, (e, out) => (e ? no(e) : ok(out))));

/** A program by the first of: a variable, the PATH, a place where it is known to be. */
function program(variable, name, ...places) {
  const named = process.env[variable];
  if (named) return named;
  for (const at of [...(process.env.PATH ?? "").split(":").map((d) => join(d, name)), ...places]) {
    // rustup leaves a stand-in for rust-analyzer that starts nothing: a link to itself, by one name or another.
    if (existsSync(at) && !(name === "rust-analyzer" && /^rustup/.test(basename(realpathSync(at))))) return at;
  }
  return null;
}
const extensions = join(homedir(), ".vscode/extensions");
const bundled = (prefix, inner) => (existsSync(extensions) ? readdirSync(extensions).filter((d) => d.startsWith(prefix)).sort().reverse().map((d) => join(extensions, d, inner)) : []);

const at = (folder) => (existsSync(join(root, folder)) ? join(root, folder) : root);
const servers = {
  rust: { rootDir: root, args: [], find: () => program("TAB_RUST_ANALYZER", "rust-analyzer", ...bundled("rust-lang.rust-analyzer", "server/rust-analyzer")), get: "rustup component add rust-analyzer" },
  ts: { rootDir: at("ui"), args: ["--lsp", "--stdio"], find: () => { const tsc = join(at("ui"), "node_modules/.bin/tsc"); return existsSync(tsc) ? tsc : null; }, get: "npm ci, in ui/" },
  hmd: { rootDir: at("doc"), args: [], find: () => program("TAB_HMD_LSP", "hmd-lsp", ...bundled("hypermarkdown.hmd", "toolchain/bin/hmd-lsp")), get: "cargo install hypermarkdown-lsp" },
};

const watchers = new Set(), bridges = new Set();
watch(root, { recursive: true }, (_event, name) => {
  if (!name || closed(name) || /(^|\/)(target|node_modules|dist)(\/|$)|\.tab-[0-9a-f-]+$/.test(name)) return;
  const full = join(root, name), stat = statSync(full, { throwIfNoEntry: false });
  // The editor does not tell a language server about a file that is not open.
  const type = !stat ? 3 : Date.now() - stat.birthtimeMs < 1000 ? 1 : 2;
  for (const notify of bridges) notify({ jsonrpc: "2.0", method: "workspace/didChangeWatchedFiles", params: { changes: [{ uri: pathToFileURL(full).href, type }] } });
  for (const res of watchers) res.write(`data: ${JSON.stringify({ path: name, gone: !stat })}\n\n`);
});

const server = createServer(async (req, res) => {
  const say = (status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  try {
    const from = req.headers.origin, site = req.headers["sec-fetch-site"];
    if (!hosts.has(req.headers.host)) return say(403, { error: "foreign Host" });
    if ((from ? from !== page : req.method !== "GET") || (site && site !== "same-origin")) return say(403, { error: "only for Tab's own page" });
    const url = new URL(req.url, "http://x"), path = url.searchParams.get("path") ?? "";
    switch (`${req.method} ${url.pathname}`) {
      case "GET /root":
        return say(200, { root, roots: Object.fromEntries(Object.entries(servers).map(([k, s]) => [k, s.rootDir])), missing: Object.fromEntries(Object.entries(servers).filter(([, s]) => !s.find()).map(([k, s]) => [k, s.get])) });
      case "GET /tree":
        return say(200, (await git("ls-files", "-co", "-z", "--exclude-standard")).split("\0").filter((p) => p && !closed(p)));
      case "GET /events":
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        res.write(":\n\n"); watchers.add(res); req.on("close", () => watchers.delete(res)); return;
      case "GET /stat": {
        const file = inside(path);
        if (!file) return say(404, { error: "no such file in the project" });
        const s = statSync(file);
        return say(200, { directory: s.isDirectory(), mtime: s.mtimeMs, ctime: s.ctimeMs, size: s.size });
      }
      case "GET /file": {
        const file = inside(path);
        if (!file || !statSync(file).isFile()) return say(404, { error: "no such file in the project" });
        if (statSync(file).size > MAX) return say(413, { error: "the file is larger than 8 MiB" });
        const bytes = readFileSync(file);
        return say(200, { text: bytes.toString("utf8"), revision: revision(bytes) });
      }
      case "PUT /file": {
        const file = inside(path);
        if (!file || !statSync(file).isFile()) return say(404, { error: "no such file in the project" });
        const chunks = []; let size = 0;
        for await (const c of req) { if ((size += c.length) > 2 * MAX) return say(413, { error: "the text is too long" }); chunks.push(c); }
        const { text, base } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (typeof text !== "string" || typeof base !== "string") return say(400, { error: "text and base are needed" });
        // The whole text is on disk beside the file before the file is looked at. From the look to the rename
        // nothing else of this server runs. A program that writes the file itself can still fall between the two.
        const beside = `${file}.tab-${randomUUID()}`;
        writeFileSync(beside, text, { mode: statSync(file).mode }); chmodSync(beside, statSync(file).mode);
        const now = revision(readFileSync(file));
        if (base !== now) { rmSync(beside); return say(409, { error: "the file changed on disk", revision: now }); }
        renameSync(beside, file);
        return say(200, { revision: revision(Buffer.from(text)) });
      }
    }
    say(404, { error: "no such path" });
  } catch (e) { if (!res.headersSent) say(500, { error: String(e.message ?? e) }); }
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const name = /^\/lsp\/(\w+)$/.exec(req.url)?.[1], spec = name && Object.hasOwn(servers, name) ? servers[name] : null, cmd = spec?.find();
  if (!hosts.has(req.headers.host) || req.headers.origin !== page || !cmd) return void socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  wss.handleUpgrade(req, socket, head, (ws) => {
    const child = spawn(cmd, spec.args, { cwd: spec.rootDir, stdio: ["pipe", "pipe", "ignore"] });
    child.on("error", () => ws.close());
    child.on("exit", () => ws.close());
    child.stdin.on("error", () => {});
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
server.listen(port, "127.0.0.1", () => console.log(`The editor's server listens on http://127.0.0.1:${port} for ${page}, and works in ${root}`));
