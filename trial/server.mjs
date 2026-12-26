// The trial's server: loopback only, a token of its own, Host and Origin
// checked on every request and on every WebSocket.
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, realpathSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { ClaudeAgent } from "./agents/claude.mjs";
import { Session } from "./agents/session.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const run = join(here, ".run"), store = join(run, "sessions.json");
mkdirSync(run, { recursive: true, mode: 0o700 });
const port = Number(process.env.PORT ?? 7420);
const token = randomBytes(32).toString("base64url");

const kinds = { claude: ClaudeAgent };
let hooked;
if (existsSync(join(here, "agents/acp.mjs"))) { const acp = await import("./agents/acp.mjs"); Object.assign(kinds, acp.kinds); hooked = acp.hooked; }

// The only folder sessions run in: a repository made for the trial.
const work = join(run, "playground");
if (!existsSync(join(work, ".git"))) {
  mkdirSync(work, { recursive: true });
  const git = (...a) => execFileSync("git", ["-C", work, "-c", "user.name=trial", "-c", "user.email=trial@localhost", ...a]);
  git("init", "-q");
  writeFileSync(join(work, "greet.py"), 'def greet(name):\n    print("Helo, " + name)\n\n\ngreet("world")\n');
  git("add", "greet.py"); git("commit", "-qm", "A small program");
}
const cwd = realpathSync(work);

const sessions = new Map(), sockets = new Set();
const tellAll = (m) => { for (const s of sockets) s.send(JSON.stringify(m)); };
const changed = () => {
  writeFileSync(store, JSON.stringify([...sessions.values()].filter((s) => s.native).map((s) => s.record()), null, 1), { mode: 0o600 });
  tellAll({ type: "sessions", sessions: [...sessions.values()].map((s) => s.view()) });
};
const add = (r) => { const s = new Session(kinds, r, changed); if (r.created) s.created = r.created; sessions.set(s.id, s); return s; };
if (existsSync(store)) for (const r of JSON.parse(readFileSync(store, "utf8"))) if (kinds[r.agent]) add(r);

const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const okHost = (req) => hosts.has(req.headers.host);
const okOrigin = (req, must) => req.headers.origin ? hosts.has(req.headers.origin.replace(/^http:\/\//, "")) && req.headers.origin.startsWith("http://") : !must;
const okToken = (given) => { const a = Buffer.from(given ?? ""), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b); };

const files = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/style.css": ["style.css", "text/css"] };
const server = createServer(async (req, res) => {
  const say = (code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  if (!okHost(req) || !okOrigin(req, false)) return say(403, { error: "foreign Host or Origin" });
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && files[url.pathname]) {
    const [name, type] = files[url.pathname];
    res.writeHead(200, { "content-type": type + "; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    return res.end(readFileSync(join(here, "public", name)));
  }
  if (url.pathname === "/hook" && req.method === "POST") {
    // Claude Code calls here, with its session's own key and never the page's
    // token. A browser sends Origin, and has no business here.
    const agent = req.headers.origin ? undefined : hooked?.get(req.headers["x-tab-hook"]);
    if (!agent) return say(403, { error: "no session" });
    let body = ""; for await (const c of req) if ((body += c).length > 5e6) return say(413, {});
    const answer = await agent.hook(JSON.parse(body), (gone) => res.on("close", gone));
    return res.destroyed ? undefined : say(200, answer ?? {});
  }
  if (!okToken(req.headers.authorization?.replace(/^Bearer /, ""))) return say(401, { error: "no token" });
  let body = "";
  for await (const c of req) if ((body += c).length > 1e6) return say(413, { error: "too long" });
  try { say(200, (await act(url.pathname, body ? JSON.parse(body) : {}, req.method)) ?? { ok: true }); }
  catch (e) { say(400, { error: String(e.message ?? e) }); }
});

/** Sessions use the owner's allowance, so the trial asks for the small model. */
const frugal = (s, b) => ({ ...b, model: b.model ?? (s.agent.startsWith("claude") ? process.env.TRIAL_MODEL ?? "haiku" : undefined) });

/** The one list of what a page, a command or a test can do. */
async function act(path, b, method) {
  const [, api, kind, id, verb] = path.split("/");
  if (api !== "api") throw new Error("no such path");
  if (method === "GET" && kind === "sessions" && !id) return [...sessions.values()].map((s) => s.view());
  if (method === "GET" && kind === "kinds") return Object.entries(kinds).map(([id, k]) => ({ id, title: k.title, can: k.can }));
  if (method === "GET" && kind === "past") return kinds[id]?.list?.(cwd) ?? [];
  if (method === "GET" && kind === "sessions" && verb === "events") return sessions.get(id).since(0);
  if (method !== "POST") throw new Error("POST only");
  if (kind === "start") { const s = add({ agent: b.agent ?? "claude", cwd, native: b.native, title: b.title }); changed(); await s.start(frugal(s, b)); return s.view(); }
  if (kind === "stop-all") return Object.fromEntries(await Promise.all([...sessions.values()].filter((s) => s.driver).map(async (s) => [s.id, await s.stop()])));
  const s = sessions.get(id);
  if (!s) throw new Error("no such session");
  switch (verb) {
    case "say": return void s.say(String(b.text));
    case "answer": return { answered: s.answer(b.ask, b) };
    case "stop": return s.stop();
    case "end": return void (await s.end());
    case "resume": await s.start(frugal(s, b)); return s.view();
    case "release": return void s.release();
    case "drop": return void s.drop(b.message);
    case "mode": if (!s.modes?.includes(b.mode)) throw new Error("mode not offered"); return void (await s.driver.setMode(b.mode));
    case "model": return void (await s.driver.setModel(b.model));
    case "programs": return (await s.programs()).map(({ pid, pgid, command }) => ({ pid, pgid, command: command.slice(0, 200) }));
  }
  throw new Error("no such action");
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1e6, handleProtocols: () => "tab" });
server.on("upgrade", (req, socket, head) => {
  const refuse = (line) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`);
  // A browser always sends Origin here, so one without it is refused too.
  if (!okHost(req) || !okOrigin(req, true)) return refuse("403 Forbidden");
  const given = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim()).find((s) => s.startsWith("token."));
  if (!okToken(given?.slice(6))) return refuse("401 Unauthorized");
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets.add(ws);
    let watched, listen;
    const leave = () => watched?.listeners.delete(listen);
    ws.on("close", () => { sockets.delete(ws); leave(); });
    ws.send(JSON.stringify({ type: "sessions", sessions: [...sessions.values()].map((s) => s.view()) }));
    // The socket only listens: it carries which session to follow, and actions go through HTTP.
    ws.on("message", (m) => {
      let q; try { q = JSON.parse(m); } catch { return; }
      const s = sessions.get(q.follow); if (!s) return;
      leave(); watched = s;
      listen = (e) => ws.send(JSON.stringify({ type: "event", session: s.id, event: e }));
      ws.send(JSON.stringify({ type: "events", session: s.id, events: s.since(q.since ?? 0) }));
      s.listeners.add(listen);
    });
  });
});

server.listen(port, "127.0.0.1", () => {
  const address = `http://127.0.0.1:${port}/#${token}`;
  writeFileSync(join(run, `url-${port}`), address + "\n", { mode: 0o600 });
  console.log(`Open ${address}`);
});
const quit = async () => { await Promise.all([...sessions.values()].map((s) => s.end())); process.exit(0); };
process.on("SIGINT", quit); process.on("SIGTERM", quit);
