import { test } from "node:test";
import assert from "node:assert/strict";
import { hear } from "./phrases.mjs";
const kind = (t, p) => hear(t, p).kind;
test("alone, its spellings and fillers", () => { for (const t of ["emergency shutdown", "Emergency shutdown.", "Emergency shut down!", "emergency shut-down", "Um, emergency shutdown, please.", "Emergency shutdown. Emergency shutdown!", "Hey Tab, emergency shutdown now", "EMERGENCY  SHUTDOWN", "Emergency shutdown, please, emergency shutdown"]) assert.equal(kind(t), "stop-all", t); });
test("close to it, Tab asks and passes nothing on", () => { for (const t of ["no emergency shutdown", "is emergency shutdown?", "my emergency shutdown", "emergency shot down", "emergency showdown", "emergensy shutdown", "an emergency shutdown", "emergency shut town", "emergency shut it down", "emergency", "emergency stop", "emergency should down", "emergency shutter down"]) assert.equal(kind(t), "unsure", t); });
test("inside a sentence it is a part of the message", () => { for (const t of ["what does emergency shutdown do", "add a test for emergency shutdown", "do not say emergency shutdown", "the emergency shutdown is too slow", "emergency shutdown is the phrase we chose", "after the emergency shutdown Bob was still running", "is there an emergency exit in the tour"]) assert.equal(kind(t), "message", t); });
test("stop alone is Tab's own", () => { for (const t of ["stop", "Stop.", "please stop"]) assert.deepEqual(hear(t), { kind: "tab", what: "hush" }); assert.equal(kind("stop Bob"), "message"); });
test("a short phrase of the person's own has to be exact; none turns it off", () => { assert.equal(kind("red", ["red"]), "stop-all"); assert.equal(kind("read", ["red"]), "message"); assert.equal(kind("emergency shutdown", []), "message"); });
