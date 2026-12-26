// Tab's voice, for the prototype: Kokoro, on this machine.
//
//   node server.mjs PORT        loopback only
//   node server.mjs SOCKET      a Unix socket, which only this user can open
//
// It takes a sentence and answers with its sound. Nothing leaves the machine:
// loading from the network is switched off, and the model is the file that
// fetch-model.sh put in models/. What is said is kept in memory only, except
// for the fixed sentences of the listening page, in models/samples/.

import { createServer } from "node:http";
import { chmodSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { env } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";

const AT = process.argv[2] ?? "7452";
const SOCKET = AT.includes("/");
const HOST = SOCKET ? "tab-voice" : `127.0.0.1:${AT}`;
const PAGE = process.env.TAB_GUIDE_ORIGIN ?? "http://127.0.0.1:7450";
const HERE = fileURLToPath(new URL(".", import.meta.url));

env.allowRemoteModels = false;
env.localModelPath = `${HERE}models/`;

/** The English voices offered, by the grade Kokoro's author gives them, in four groups. */
const VOICES = [
  { id: "af_heart", name: "Heart", about: "American, female" },
  { id: "af_bella", name: "Bella", about: "American, female" },
  { id: "af_sarah", name: "Sarah", about: "American, female" },
  { id: "bf_emma", name: "Emma", about: "British, female" },
  { id: "am_michael", name: "Michael", about: "American, male" },
  { id: "am_fenrir", name: "Fenrir", about: "American, male" },
  { id: "am_puck", name: "Puck", about: "American, male" },
  { id: "bm_george", name: "George", about: "British, male" },
];

/** Sentences of the tour, as they are to be pronounced. */
const SAMPLES = [
  "This is tab-main, and its board has five in backlog, three in todo and one in doing.",
  "The newest of what comes next is issue 13, Design the code editor, the agents, and voice in Tab.",
  "Its design is written down in Tab 12, Tab as the workplace.",
  "Four entries in your inbox wait for your answer.",
  "That is for the orchestrator, and none runs in Tab for this project, so I kept it; shall I start one?",
];

const MAX_TEXT = 400;
const CACHE = 80;
const QUIET = 0.004;

const began = performance.now();
const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "fp32", device: "cpu" });
await tts.generate("Ready.", { voice: "af_sarah" });
console.log(`Kokoro is ready after ${Math.round(performance.now() - began)} ms`);

/** 16-bit mono WAV, without the silence Kokoro puts before the first word. */
function wav(samples, rate) {
  let first = samples.findIndex((s) => Math.abs(s) > QUIET);
  first = Math.max(0, first - Math.round(rate * 0.02));
  const sound = samples.subarray(first);
  const out = Buffer.alloc(44 + sound.length * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + sound.length * 2, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(sound.length * 2, 40);
  for (let i = 0; i < sound.length; i += 1) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sound[i])) * 32767), 44 + i * 2);
  return out;
}

// One sentence at a time. What is to be heard now goes before what is only
// being prepared, and the same sentence asked for twice is made once.
const cache = new Map();
const waiting = [];
let busy = false;

function make(text, voice, speed, now) {
  const key = JSON.stringify([text, voice, speed]);
  const known = cache.get(key);
  if (known !== undefined) {
    if (now && !known.now) {
      known.now = true;
      const at = waiting.indexOf(known);
      if (at >= 0) queue(waiting.splice(at, 1)[0]);
    }
    return known;
  }
  const job = { key, text, voice, speed, now };
  job.sound = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
  cache.set(key, job);
  if (cache.size > CACHE) {
    for (const [k, j] of cache) {
      if (j.done !== true) continue;
      cache.delete(k);
      break;
    }
  }
  // One that nobody waits for any more must not end the server.
  job.sound.catch(() => undefined);
  queue(job);
  void work();
  return job;
}

/** What is to be heard now, in the order asked, and then the rest. */
function queue(job) {
  const after = job.now ? waiting.findIndex((j) => !j.now) : -1;
  if (after < 0) waiting.push(job);
  else waiting.splice(after, 0, job);
}

/** The person interrupted: a sentence not begun yet is not made. */
function drop(job) {
  const at = waiting.indexOf(job);
  if (at < 0) return;
  waiting.splice(at, 1);
  cache.delete(job.key);
  job.reject(new Error("not wanted any more"));
}

async function work() {
  if (busy) return;
  busy = true;
  for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) {
    try {
      const { audio, sampling_rate } = await tts.generate(job.text, { voice: job.voice, speed: job.speed });
      job.done = true;
      job.resolve(wav(audio, sampling_rate));
    } catch (error) {
      cache.delete(job.key);
      job.reject(error);
    }
  }
  busy = false;
}

async function sample(voice, at) {
  const path = `${HERE}models/samples/${voice}-${at}.wav`;
  try {
    return await readFile(path);
  } catch {
    const sound = await make(SAMPLES[at], voice, 1, true).sound;
    await mkdir(`${HERE}models/samples`, { recursive: true });
    await writeFile(`${path}.part`, sound);
    await rename(`${path}.part`, path);
    return sound;
  }
}

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

function sound(res, bytes) {
  res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": bytes.length, "Cache-Control": "no-store" });
  res.end(bytes);
}

async function body(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4000) return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  try {
    // Another page in the same browser must not make Tab speak or read.
    if (req.headers.host !== HOST || (req.headers.origin !== undefined && req.headers.origin !== PAGE)) {
      return json(res, 403, { error: "This server answers only the prototype's own page." });
    }
    const { pathname } = new URL(req.url, "http://localhost");
    if (req.method === "GET" && pathname === "/speech/voices") return json(res, 200, { voices: VOICES, samples: SAMPLES });

    const asked = /^\/speech\/samples\/([a-z]{2}_[a-z]+)\/(\d)$/.exec(pathname);
    if (req.method === "GET" && asked !== null && VOICES.some((v) => v.id === asked[1]) && SAMPLES[asked[2]] !== undefined) {
      return sound(res, await sample(asked[1], Number(asked[2])));
    }

    if (req.method === "POST" && pathname === "/speech/say" && req.headers["content-type"] === "application/json") {
      const { text, voice, speed = 1, now = true } = (await body(req)) ?? {};
      if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT) return json(res, 400, { error: `text: one to ${MAX_TEXT} characters` });
      if (!VOICES.some((v) => v.id === voice)) return json(res, 400, { error: "voice: one of the listed voices" });
      if (typeof speed !== "number" || !(speed >= 0.5 && speed <= 2)) return json(res, 400, { error: "speed: 0.5 to 2" });
      const job = make(text, voice, speed, now !== false);
      res.on("close", () => {
        if (!res.writableEnded) drop(job);
      });
      const made = await job.sound.catch((error) => {
        if (res.destroyed) return null;
        throw error;
      });
      if (made !== null) sound(res, made);
      return;
    }
    return json(res, 404, { error: "no such endpoint" });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (!res.headersSent) json(res, 500, { error: "the voice failed" });
    else res.end();
  }
});
if (SOCKET) await rm(AT, { force: true });
server.listen(...(SOCKET ? [AT] : [Number(AT), "127.0.0.1"]), () => {
  if (SOCKET) chmodSync(AT, 0o600);
  console.log(`Tab's voice listens on ${SOCKET ? AT : `http://${HOST}`}`);
});
