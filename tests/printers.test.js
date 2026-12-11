import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { parseOff } from "../src/off.js";
import { meshTo3mf } from "../src/threemf.js";
import { parse3mf } from "../src/threemf-read.js";

// Three faces: pink, white, white (two colors).
const OFF = `OFF 4 3 0
0 0 0
1 0 0
0 1 0
0 0 1
3 0 1 2 232 90 214
3 0 3 1 255 255 255
3 0 2 3 255 255 255
`;

const unpack = (target, mesh = parseOff(OFF)) => {
  const files = unzipSync(meshTo3mf(mesh, { name: "key", target }));
  return { files, xml: strFromU8(files["3D/3dmodel.model"]), cfg: files["Metadata/model_settings.config"] && strFromU8(files["Metadata/model_settings.config"]) };
};

const slots = cfg => [...cfg.matchAll(/<part id="(\d+)"[^>]*>\s*<metadata key="name"[^>]*\/>\s*<metadata key="extruder" value="(\d+)"/g)].map(m => [m[1], m[2]]);

for (const target of ["bambu", "creality"]) {
  test(`${target}: one assembled object with a filament slot per color part`, () => {
    const { xml, cfg } = unpack(target);
    assert.equal((xml.match(/<item /g) || []).length, 1);
    assert.match(xml, /<item objectid="4"\/>/);
    assert.equal((xml.match(/<component /g) || []).length, 2);
    assert.match(cfg, /<object id="4">/);
    assert.deepEqual(slots(cfg), [["2", "1"], ["3", "2"]]);
    assert.match(cfg, /subtype="normal_part"/);
  });
}

test("flashforge: one object per color at the same coordinates, slot per object", () => {
  const { xml, cfg } = unpack("flashforge");
  assert.doesNotMatch(xml, /<component /);
  assert.deepEqual([...xml.matchAll(/<item objectid="(\d+)"\/>/g)].map(m => m[1]), ["2", "3"]);
  assert.deepEqual([...cfg.matchAll(/<object id="(\d+)">\s*<metadata key="name"[^>]*\/>\s*<metadata key="extruder" value="(\d+)"/g)].map(m => [m[1], m[2]]), [["2", "1"], ["3", "2"]]);
  // Geometry is unchanged: all triangles, no transforms.
  assert.equal(parse3mf(meshTo3mf(parseOff(OFF), { target: "flashforge" })).indices.length, 9);
  assert.doesNotMatch(xml, /transform=/);
});

test("a model without colors has no slicer config for any printer", () => {
  const mesh = parseOff("OFF 3 1 0\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n");
  for (const target of ["bambu", "creality", "flashforge"]) {
    const { xml, cfg } = unpack(target, mesh);
    assert.equal(cfg, undefined);
    assert.match(xml, /<item objectid="2"\/>/);
  }
});
