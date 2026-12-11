import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { parseScadParameters, buildDefineArgs } from "../src/scad-params.js";
import { parseStl } from "../src/stl.js";
import { meshTo3mf } from "../src/threemf.js";

const byName = params => Object.fromEntries(params.map(p => [p.name, p]));

test("parses customizer widgets, groups and descriptions", () => {
  const src = `
// The width
width = 10; // [1:50]
step_size = 2.5; // [0:0.5:10]
max_only = 3; // [8]
spin = 1.25; // 0.05
/* [Look] */
label = "hi"; // [hi:Hello, bye:Goodbye]
count = 2; // [1, 2, 4]
on = true;
size = [10, 20, 30];
expr = width * 2;
/* [Hidden] */
secret = 5;
`;
  const p = byName(parseScadParameters(src));
  assert.deepEqual(Object.keys(p), ["width", "step_size", "max_only", "spin", "label", "count", "on", "size"]);
  assert.equal(p.width.widget, "slider");
  assert.equal(p.width.min, 1);
  assert.equal(p.width.max, 50);
  assert.equal(p.width.description, "The width");
  assert.equal(p.width.group, "Parameters");
  assert.equal(p.step_size.step, 0.5);
  assert.equal(p.max_only.min, 0);
  assert.equal(p.max_only.max, 8);
  assert.equal(p.spin.widget, "spinbox");
  assert.equal(p.spin.step, 0.05);
  assert.equal(p.label.widget, "dropdown");
  assert.equal(p.label.group, "Look");
  assert.deepEqual(p.label.options, [{ value: "hi", label: "Hello" }, { value: "bye", label: "Goodbye" }]);
  assert.deepEqual(p.count.options.map(o => o.value), [1, 2, 4]);
  assert.equal(p.on.widget, "checkbox");
  assert.deepEqual(p.size.initial, [10, 20, 30]);
});

test("stops at the first module, function or top-level block", () => {
  const src = `a = 1;\nmodule m() { b = 2; }\nc = 3;`;
  assert.deepEqual(parseScadParameters(src).map(p => p.name), ["a"]);
  const src2 = `a = 1;\ntranslate([1,0,0]) {\n cube(1);\n}\nc = 3;`;
  assert.deepEqual(parseScadParameters(src2).map(p => p.name), ["a"]);
});

test("ignores commented-out code and handles strings with slashes", () => {
  const src = `/* x = 5; */\n// y = 6;\nurl = "http://a/b"; // [http://a/b, other]\n/*\nz = 1;\n*/\nw = 2;`;
  const p = byName(parseScadParameters(src));
  assert.deepEqual(Object.keys(p), ["url", "w"]);
  assert.equal(p.url.initial, "http://a/b");
});

test("example file parameters", () => {
  const src = readFileSync(new URL("../public/examples/parametric-box.scad", import.meta.url), "utf8");
  const names = parseScadParameters(src).map(p => p.name);
  assert.deepEqual(names, ["width", "depth", "height", "wall", "corner_radius", "with_lid", "front_cutout", "dividers"]);
});

test("builds -D arguments only for changed values", () => {
  const params = parseScadParameters(`n = 1;\ns = "a";\nb = false;\nv = [1,2];`);
  const args = buildDefineArgs(params, { n: 1, s: 'say "hi"', b: true, v: [3, 4] });
  assert.deepEqual(args, ["-D", 's="say \\"hi\\""', "-D", "b=true", "-D", "v=[3,4]"]);
});

function binaryStl(tris) {
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const view = new DataView(buf);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, t) => {
    tri.flat().forEach((v, i) => view.setFloat32(84 + t * 50 + 12 + i * 4, v, true));
  });
  return new Uint8Array(buf);
}

const TETRA = [
  [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
  [[0, 0, 0], [0, 0, 1], [1, 0, 0]],
  [[0, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
];

test("parses binary and ASCII STL into a shared-vertex mesh", () => {
  const bin = parseStl(binaryStl(TETRA));
  assert.equal(bin.positions.length / 3, 4);
  assert.equal(bin.indices.length / 3, 4);

  const ascii = "solid t\n" + TETRA.map(tri =>
    " facet normal 0 0 0\n  outer loop\n" + tri.map(v => `   vertex ${v.join(" ")}\n`).join("") + "  endloop\n endfacet\n",
  ).join("") + "endsolid t\n";
  const m = parseStl(ascii);
  assert.equal(m.positions.length / 3, 4);
  assert.deepEqual([...m.indices], [...bin.indices]);
});

test("drops degenerate triangles", () => {
  const m = parseStl(binaryStl([...TETRA, [[0, 0, 0], [0, 0, 0], [1, 0, 0]]]));
  assert.equal(m.indices.length / 3, 4);
});

test("writes a valid 3MF package", () => {
  const mesh = parseStl(binaryStl(TETRA));
  const files = unzipSync(meshTo3mf(mesh, { name: "a&b", metadata: { Title: "t" } }));
  assert.deepEqual(Object.keys(files).sort(), ["3D/3dmodel.model", "[Content_Types].xml", "_rels/.rels"]);
  const xml = strFromU8(files["3D/3dmodel.model"]);
  assert.match(xml, /<model unit="millimeter"/);
  assert.equal((xml.match(/<vertex /g) || []).length, 4);
  assert.equal((xml.match(/<triangle /g) || []).length, 4);
  assert.match(xml, /name="a&amp;b"/);
  assert.match(strFromU8(files["_rels/.rels"]), /Target="\/3D\/3dmodel.model"/);
});

test("keychain example: dropdown with quoted items, trailing descriptions, hidden group", () => {
  const src = readFileSync(new URL("../public/examples/moc_khoa_leonardo.scad", import.meta.url), "utf8");
  const p = byName(parseScadParameters(src));
  assert.ok(!("$fn" in p));
  assert.equal(p.name_text.initial, "Leonardo");
  assert.equal(p.name_text.group, "Chữ");
  assert.equal(p.text_size.description, "chiều cao chữ (mm, theo cỡ font)");
  assert.deepEqual(p.fill_method.options.map(o => o.value), ["auto", "fill", "closing"]);
  assert.equal(p.fill_method.description, '"auto" dùng fill() nếu OpenSCAD hỗ trợ; "closing" cho OpenSCAD 2021 (gần đúng)');
  assert.deepEqual(p.part.options.map(o => o.value), ["all", "base", "text"]);
  assert.equal(p.fill_letter_holes.widget, "checkbox");
  assert.equal(p.ring_x.initial, -1.2);
  assert.equal(p.ring_x.step, 0.1);
});
