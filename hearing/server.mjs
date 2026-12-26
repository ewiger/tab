// Tab's hearing, for the prototype: Cohere Transcribe, on this machine.
//
//   node server.mjs SOCKET      a Unix socket, which only this user can open
//
// One WebSocket is one recording: the page sends sound while the person speaks,
// then "stop" or "cancel". While it comes in, about the newest 20 seconds are
// written once a second and sent as `live`, to be shown as provisional. After
// "stop" the whole is written once more and sent as `final`. The sound is held
// in memory only, and let go when the recording ends, in whatever way. Nothing
// said is logged.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { RATE, corrector, hasSpeech, quietest } from "./sound.mjs";
import { hear } from "../session/phrases.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const socket = process.argv[2];
if (!socket?.includes("/")) { console.error("server.mjs SOCKET"); process.exit(2); }
const page = process.env.TAB_PAGE ?? "http://127.0.0.1:7450";
const model = process.env.TAB_HEARING_MODEL ?? `${here}../../trial-hearing/trial/hearing/models/cohere-transcribe-2.0-Q8_0.gguf`;
const correct = corrector(JSON.parse(readFileSync(`${here}names.json`, "utf8")));

const LONGEST_S = 300, WINDOW_S = 20, EVERY_MS = 1000, SHORTEST = RATE * 0.5, UNLOAD_MS = 10 * 60 * 1000;

/** The model, loaded when somebody first speaks and let go after ten idle minutes. */
const writer = {
  child: null, waiting: [], timer: undefined,
  start() {
    clearTimeout(this.timer);
    if (this.child) return this.ready;
    const child = (this.child = spawn(`${here}cohere`, [model], { stdio: ["pipe", "pipe", "inherit"] }));
    this.ready = new Promise((yes, no) => {
      child.on("error", no);
      child.on("exit", () => {
        no(new Error("the speech model ended"));
        if (this.child === child) this.child = null;
        for (const w of this.waiting.splice(0)) w.no(new Error("the speech model ended"));
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (line === "ready") return yes();
        const [, status, ms, text] = /^(\d+) (\d+) (.*)$/.exec(line);
        const w = this.waiting.shift();
        if (status === "0") w.yes({ text: text.trim(), ms: Number(ms) });
        else w.no(new Error(`the speech model says: ${text}`));
      });
    });
    this.ready.catch(() => {});
    child.stdin.on("error", () => {});
    return this.ready;
  },
  async write(pcm) {
    if (pcm.length < SHORTEST) pcm = Int16Array.from({ length: SHORTEST }, (_, i) => pcm[i] ?? 0);
    await this.start();
    return new Promise((yes, no) => {
      this.waiting.push({ yes, no });
      const count = Buffer.alloc(4); count.writeUInt32LE(pcm.length);
      this.child.stdin.write(count);
      this.child.stdin.write(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    });
  },
  idle() { clearTimeout(this.timer); this.timer = setTimeout(() => this.child?.kill(), UNLOAD_MS); this.timer.unref(); },
};

function recording(ws) {
  let pcm = new Int16Array(RATE * 30), have = 0, from = 0, kept = [], shown = "", over = false, busy = Promise.resolve(), working = false;
  const say = (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  const drop = () => { over = true; clearInterval(clock); pcm = new Int16Array(0); have = 0; writer.idle(); };
  const fail = (e) => { if (!over) { say({ type: "error", text: String(e.message ?? e) }); drop(); ws.close(); } };
  const text = (parts) => correct(parts.filter(Boolean).join(" "));
  const piece = async (a, b) => (hasSpeech(pcm.subarray(a, b)) ? (await writer.write(pcm.slice(a, b))).text : "");

  async function live() {
    if (have - from > WINDOW_S * RATE) {
      // Never cut in the newest two seconds: a pause may still come.
      const cut = quietest(pcm, from + (WINDOW_S / 2) * RATE, have - 2 * RATE);
      const old = await piece(from, cut);
      if (over) return;
      kept.push(old); from = cut;
    }
    if (have - from < SHORTEST) return;
    const now = text([...kept, await piece(from, have)]);
    if (!over && now !== shown) say({ type: "live", text: (shown = now) });
  }
  const clock = setInterval(() => {
    if (working || over) return;
    working = true;
    busy = live().catch(fail).finally(() => { working = false; });
  }, EVERY_MS);

  async function stop() {
    if (over) return;
    over = true; clearInterval(clock);
    const all = pcm.slice(0, have);
    drop();
    const asked = performance.now();
    try {
      await busy;
      const spoke = hasSpeech(all);
      const got = spoke ? (await writer.write(all)).text : "";
      const words = correct(got), kind = hear(words).kind;
      say({ type: "final", text: words, speech: spoke, seconds: all.length / RATE, ms: Math.round(performance.now() - asked), stop: kind === "stop-all" ? "yes" : kind === "unsure" ? "maybe" : "no" });
    } catch (e) { say({ type: "error", text: String(e.message ?? e) }); }
    writer.idle(); ws.close();
  }

  writer.start().then(() => say({ type: "ready" }), fail);
  ws.on("message", (data, binary) => {
    if (over) return;
    if (!binary) { if (String(data) === "stop") void stop(); else if (String(data) === "cancel") { drop(); ws.close(); } return; }
    const more = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1)));
    if (have + more.length > LONGEST_S * RATE) { say({ type: "full" }); return void stop(); }
    if (have + more.length > pcm.length) { const bigger = new Int16Array(Math.max(pcm.length * 2, have + more.length)); bigger.set(pcm.subarray(0, have)); pcm = bigger; }
    pcm.set(more, have); have += more.length;
  });
  ws.on("close", () => { if (!over) drop(); });
}

const missing = () => (!existsSync(model) ? "the speech model's file is not there" : !existsSync(`${here}cohere`) ? "hearing/build.sh was not run" : null);
const okHost = (req) => req.headers.host === "tab-hearing";
const server = createServer((req, res) => {
  const say = (code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  if (!okHost(req) || (req.headers.origin && req.headers.origin !== page)) return say(403, { error: "only for Tab's own page" });
  if (req.method === "GET" && req.url === "/hearing/state") return say(200, { missing: missing(), longest: LONGEST_S });
  say(404, { error: "no such endpoint" });
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
let current = null;
server.on("upgrade", (req, s, head) => {
  // A browser always says which page asks; another page must not listen in.
  if (!okHost(req) || req.headers.origin !== page || req.url !== "/hearing/record") return s.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  wss.handleUpgrade(req, s, head, (ws) => {
    ws.on("error", () => {});
    const why = missing();
    if (why) { ws.send(JSON.stringify({ type: "error", text: why })); return ws.close(); }
    current?.close();    // one microphone, one recording
    current = ws;
    recording(ws);
  });
});
rmSync(socket, { force: true });
server.listen(socket, () => { chmodSync(socket, 0o600); console.log(`Tab's hearing listens on ${socket}`); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { writer.child?.kill(); process.exit(0); });
