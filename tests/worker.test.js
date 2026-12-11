// Runs the real worker module in Node by standing in for the Web Worker globals.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseOff } from "../src/off.js";

test("worker renders the keychain sample to colored OFF with progress messages", async () => {
  const messages = [];
  let done;
  const finished = new Promise(r => { done = r; });
  globalThis.self = {
    postMessage(msg) {
      messages.push(msg);
      if ("ok" in msg) done(msg);
    },
  };
  await import("../src/openscad.worker.js");
  const ex = new URL("../public/examples/", import.meta.url);
  self.onmessage({
    data: {
      id: 1,
      main: "moc_khoa_leonardo.scad",
      files: {
        "moc_khoa_leonardo.scad": readFileSync(new URL("moc_khoa_leonardo.scad", ex), "utf8"),
        "Pacifico-Regular.ttf": new Uint8Array(readFileSync(new URL("Pacifico-Regular.ttf", ex))),
      },
      defines: ["-D", 'name_text="Hi"'],
      needsFonts: false,
    },
  });
  const res = await finished;
  assert.equal(res.ok, true, res.error + "\n" + (res.log || []).join("\n"));
  assert.equal(res.format, "off");
  assert.match(res.notes[0], /Manifold: có/);
  assert.ok(messages.some(m => m.progress), "sends progress");
  assert.ok(messages.some(m => m.logLine?.includes("--backend=manifold")), "uses manifold");
  const mesh = parseOff(res.data);
  assert.ok(mesh.colors, "has colors");
  assert.ok(res.ms < 20000, `took ${res.ms} ms`);
});
