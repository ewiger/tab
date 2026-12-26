// The rules around the model. The model itself is not loaded here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RATE, corrector, hasSpeech, quietest } from "./sound.mjs";

const sound = (seconds, f) => Int16Array.from({ length: seconds * RATE }, (_, i) => 32767 * f(i / RATE));
const noise = (a) => () => a * (Math.random() * 2 - 1);
const voice = (a) => (t) => a * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t));

test("silence, faint noise, a hum and a click are not speech", () => {
  assert.equal(hasSpeech(new Int16Array(5 * RATE)), false);
  assert.equal(hasSpeech(new Int16Array(0)), false);
  assert.equal(hasSpeech(sound(5, noise(0.004))), false);
  assert.equal(hasSpeech(sound(5, noise(0.1))), false);
  assert.equal(hasSpeech(sound(5, (t) => 0.1 * Math.sin(2 * Math.PI * 100 * t))), false);
  assert.equal(hasSpeech(sound(3, (t) => (t > 1 && t < 1.05 ? 0.5 : 0))), false);
});
test("a quiet word in a long pause is speech, also with noise under it", () => {
  assert.equal(hasSpeech(sound(5, (t) => (t > 2 && t < 2.4 ? voice(0.04)(t) : 0))), true);
  assert.equal(hasSpeech(sound(5, (t) => noise(0.01)() + (t > 2 && t < 2.4 ? voice(0.1)(t) : 0))), true);
});
test("cuts in a pause", () => {
  const cut = quietest(sound(10, (t) => (t > 6 && t < 6.5 ? 0 : voice(0.1)(t))), 2 * RATE, 9 * RATE) / RATE;
  assert(cut > 6 && cut < 6.5, String(cut));
});
test("puts names right only where the letters are the same", () => {
  const right = corrector(["HyperMarkDown", "TabHub", "hmd lint", "feature/voice-settings", "HQL"]);
  assert.equal(right("Write it in hyper mark down, for tab hub."), "Write it in HyperMarkDown, for TabHub.");
  assert.equal(right("Run HMD lint on feature slash voice settings"), "Run hmd lint on feature/voice-settings");
  assert.equal(right("the tab, hub and hyper markup"), "the tab, hub and hyper markup");
  assert.equal(right(""), "");
});
