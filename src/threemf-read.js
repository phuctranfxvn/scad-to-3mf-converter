// Read a 3MF package into a flat triangle mesh for the preview.
// Supports multiple objects, components, build transforms, the model unit and
// colors from <basematerials> and <colorgroup> (object- or triangle-level).
import { unzipSync, strFromU8 } from "fflate";

const UNIT_TO_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function parseAttrs(text) {
  const out = {};
  for (const m of text.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1].replace(/^.*:/, "")] = m[2];
  return out;
}

/** "#RRGGBB" or "#RRGGBBAA" -> [r, g, b] in 0..1 */
export function parseColor(hex) {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec((hex || "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function parseTransform(text) {
  if (!text) return IDENTITY;
  const v = text.trim().split(/\s+/).map(Number);
  return v.length === 12 && v.every(Number.isFinite) ? v : IDENTITY;
}

// 3MF matrices use row vectors: p' = p * M, with the translation in the last row.
function multiply(a, b) {
  // Returns a then b (apply a first).
  const r = new Array(12);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      const ax = a[row * 3], ay = a[row * 3 + 1], az = a[row * 3 + 2];
      r[row * 3 + col] = ax * b[col] + ay * b[3 + col] + az * b[6 + col] + (row === 3 ? b[9 + col] : 0);
    }
  }
  return r;
}

function findModelPath(files) {
  const rels = files["_rels/.rels"];
  if (rels) {
    for (const m of strFromU8(rels).matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) {
      const a = parseAttrs(m[1]);
      if (/3dmodel$/.test(a.Type || "") && a.Target) {
        const path = a.Target.replace(/^\/+/, "");
        if (files[path]) return path;
      }
    }
  }
  return Object.keys(files).find(p => /\.model$/i.test(p)) || null;
}

/**
 * @param {string} xml content of a .model part
 * @returns {{positions: Float32Array, indices: Uint32Array, colors: Float32Array|null}}
 */
export function parseModelXml(xml) {
  let unit = 1;
  const objects = new Map();
  const groups = new Map();
  const build = [];
  let obj = null;
  let group = null;

  const tagRe = /<(\/?)([\w:.-]+)((?:[^>"]|"[^"]*")*?)(\/?)>/g;
  for (const m of xml.matchAll(tagRe)) {
    const name = m[2].replace(/^.*:/, "");
    if (m[1] === "/") {
      if (name === "object") obj = null;
      else if (name === "basematerials" || name === "colorgroup") group = null;
      continue;
    }
    const a = parseAttrs(m[3]);
    switch (name) {
      case "model":
        unit = UNIT_TO_MM[a.unit] ?? 1;
        break;
      case "basematerials":
      case "colorgroup":
        group = [];
        groups.set(a.id, group);
        if (m[4] === "/") group = null;
        break;
      case "base":
        group?.push(parseColor(a.displaycolor));
        break;
      case "color":
        group?.push(parseColor(a.color));
        break;
      case "object":
        obj = { verts: [], tris: [], props: [], pid: a.pid, pindex: a.pindex, components: [] };
        objects.set(a.id, obj);
        if (m[4] === "/") obj = null;
        break;
      case "vertex":
        obj?.verts.push(Number(a.x), Number(a.y), Number(a.z));
        break;
      case "triangle":
        if (obj) {
          obj.tris.push(Number(a.v1), Number(a.v2), Number(a.v3));
          obj.props.push(a.pid ?? obj.pid, a.p1 ?? obj.pindex);
        }
        break;
      case "component":
        obj?.components.push({ id: a.objectid, transform: parseTransform(a.transform) });
        break;
      case "item":
        build.push({ id: a.objectid, transform: parseTransform(a.transform) });
        break;
    }
  }

  const positions = [];
  const indices = [];
  const colors = [];
  let anyColor = false;
  const DEFAULT = [0.95, 0.69, 0.2];

  function emit(id, t, depth) {
    const o = objects.get(id);
    if (!o || depth > 16) return;
    const base = positions.length / 3;
    for (let i = 0; i < o.verts.length; i += 3) {
      const x = o.verts[i], y = o.verts[i + 1], z = o.verts[i + 2];
      positions.push(
        (x * t[0] + y * t[3] + z * t[6] + t[9]) * unit,
        (x * t[1] + y * t[4] + z * t[7] + t[10]) * unit,
        (x * t[2] + y * t[5] + z * t[8] + t[11]) * unit,
      );
    }
    for (let i = 0; i < o.tris.length; i++) indices.push(o.tris[i] + base);
    for (let i = 0; i < o.props.length; i += 2) {
      const pid = o.props[i], pindex = o.props[i + 1];
      const c = pid !== undefined ? groups.get(pid)?.[Number(pindex ?? 0)] : null;
      if (c) anyColor = true;
      colors.push(...(c || DEFAULT));
    }
    for (const c of o.components) emit(c.id, multiply(c.transform, t), depth + 1);
  }

  const items = build.length ? build : [...objects.keys()].map(id => ({ id, transform: IDENTITY }));
  for (const item of items) emit(item.id, item.transform, 0);

  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    colors: anyColor ? new Float32Array(colors) : null,
  };
}

/** @param {Uint8Array} bytes a .3mf file */
export function parse3mf(bytes) {
  const files = unzipSync(bytes);
  const path = findModelPath(files);
  if (!path) throw new Error("No 3D model part found in the 3MF file.");
  return parseModelXml(strFromU8(files[path]));
}
