import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { createOpenSCAD } from "openscad-wasm-prebuilt";
import { parseOff } from "../src/off.js";
import { meshTo3mf } from "../src/threemf.js";
import { parse3mf } from "../src/threemf-read.js";

const OFF = `OFF 4 3 0
0 0 0
1 0 0
0 1 0
0 0 1
3 0 1 2 232 90 214
3 0 3 1 255 255 255
4 0 2 3 1 255 255 255
`;

test("parses OFF with integer face colors and fan-triangulates polygons", () => {
  const m = parseOff(OFF);
  assert.equal(m.positions.length, 12);
  assert.deepEqual([...m.indices], [0, 1, 2, 0, 3, 1, 0, 2, 3, 0, 3, 1]);
  assert.deepEqual([...m.colors.slice(0, 3)].map(v => Math.round(v * 255)), [232, 90, 214]);
  assert.equal(m.colors.length, 12);
});

test("parses OFF without colors and with the counts on their own line", () => {
  const m = parseOff("OFF\n3 1 0\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n");
  assert.equal(m.colors, null);
  assert.equal(m.indices.length, 3);
});

test("writes a colored 3MF as one object with one part per color", () => {
  const xml = strFromU8(unzipSync(meshTo3mf(parseOff(OFF), { name: "k" }))["3D/3dmodel.model"]);
  assert.match(xml, /<base name="#E85AD6" displaycolor="#E85AD6"\/>/);
  assert.match(xml, /<base name="#FFFFFF" displaycolor="#FFFFFF"\/>/);
  assert.equal((xml.match(/<component /g) || []).length, 2);
  assert.equal((xml.match(/<item /g) || []).length, 1);
  const back = parse3mf(meshTo3mf(parseOff(OFF)));
  assert.equal(back.indices.length, 12);
  const hexes = new Set();
  for (let t = 0; t < 4; t++) hexes.add([0, 1, 2].map(k => Math.round(back.colors[t * 3 + k] * 255)).join(","));
  assert.deepEqual([...hexes].sort(), ["232,90,214", "255,255,255"]);
});

test("OpenSCAD wasm renders the keychain sample (fonts + colors) to a colored 3MF", async () => {
  const log = [];
  const inst = (await createOpenSCAD({ print: s => log.push(s), printErr: s => log.push(s) })).getInstance();
  const FS = inst.FS;
  for (const d of ["/fonts", "/work"]) FS.mkdir(d);
  const fontsDir = new URL("../public/fonts/", import.meta.url);
  for (const f of readdirSync(fontsDir).filter(f => f.endsWith(".ttf"))) FS.writeFile("/fonts/" + f, readFileSync(new URL(f, fontsDir)));
  FS.writeFile("/fonts/fonts.conf", "<fontconfig><dir>/fonts</dir><dir>/work</dir></fontconfig>");
  const ex = new URL("../public/examples/", import.meta.url);
  FS.writeFile("/work/k.scad", readFileSync(new URL("moc_khoa_leonardo.scad", ex), "utf8"));
  FS.writeFile("/work/Pacifico-Regular.ttf", readFileSync(new URL("Pacifico-Regular.ttf", ex)));
  const code = inst.callMain(["/work/k.scad", "-o", "/out.off", "--backend=manifold", "--export-format=off"]);
  assert.equal(code, 0, log.join("\n"));
  const mesh = parseOff(FS.readFile("/out.off"));
  // Base plus the raised "Leonardo" text: far more than the ring alone.
  assert.ok(mesh.indices.length / 3 > 5000, `only ${mesh.indices.length / 3} triangles`);
  const xml = strFromU8(unzipSync(meshTo3mf(mesh))["3D/3dmodel.model"]);
  assert.match(xml, /displaycolor="#E85AD6"/);
  assert.match(xml, /displaycolor="#FFFFFF"/);
});
