// The trial's commands, for tests: node ctl.mjs <port> <path> [json]
import { readFileSync } from "node:fs";
const [port, path, body] = process.argv.slice(2);
const [base, token] = readFileSync(process.env.TRIAL_RUN ? `${process.env.TRIAL_RUN}/url-${port}` : new URL(`.run/url-${port}`, import.meta.url), "utf8").trim().split("/#");
const r = await fetch(`${base}/api/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, body });
console.log(JSON.stringify(await r.json(), null, 1));
