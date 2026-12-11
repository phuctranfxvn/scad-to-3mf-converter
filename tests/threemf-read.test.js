import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { parse3mf, parseModelXml } from "../src/threemf-read.js";
import { meshTo3mf } from "../src/threemf.js";

const TRI = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>`;

test("round-trips a mesh written by meshTo3mf", () => {
  const mesh = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 3, 1]) };
  const back = parse3mf(meshTo3mf(mesh));
  assert.deepEqual([...back.positions], [...mesh.positions]);
  assert.deepEqual([...back.indices], [...mesh.indices]);
  assert.equal(back.colors, null);
});

test("reads base material and color group colors, object and triangle level", () => {
  const xml = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
 <resources>
  <basematerials id="1"><base name="red" displaycolor="#FF0000"/><base name="blue" displaycolor="#0000FFFF"/></basematerials>
  <m:colorgroup id="2"><m:color color="#00FF00"/></m:colorgroup>
  <object id="3" type="model" pid="1" pindex="1"><mesh>${TRI}<triangles>
    <triangle v1="0" v2="1" v3="2"/>
    <triangle v1="0" v2="2" v3="1" pid="2" p1="0"/>
  </triangles></mesh></object>
 </resources>
 <build><item objectid="3"/></build>
</model>`;
  const m = parseModelXml(xml);
  assert.equal(m.indices.length, 6);
  assert.deepEqual([...m.colors], [0, 0, 1, 0, 1, 0]);
});

test("applies build/component transforms and the model unit", () => {
  const xml = `<model unit="centimeter"><resources>
  <object id="1" type="model"><mesh>${TRI}<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
  <object id="2" type="model"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object>
 </resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 2"/></build></model>`;
  const m = parseModelXml(xml);
  // vertex (1,0,0) -> +5 x (component) -> +2 z (item) -> cm to mm
  assert.deepEqual([...m.positions.slice(3, 6)], [60, 0, 20]);
});

test("finds the model part through the relationships file", () => {
  const model = `<model><resources><object id="1"><mesh>${TRI}<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const zip = zipSync({
    "_rels/.rels": strToU8(`<Relationships><Relationship Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/custom.model"/></Relationships>`),
    "3D/custom.model": strToU8(model),
  });
  assert.equal(parse3mf(zip).indices.length, 3);
});
