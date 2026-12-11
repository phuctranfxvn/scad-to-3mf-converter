// STL (ASCII or binary) -> indexed triangle mesh.

/**
 * @typedef {Object} Mesh
 * @property {Float32Array} positions  xyz per vertex
 * @property {Uint32Array} indices     3 vertex indices per triangle
 */

function isBinaryStl(bytes) {
  if (bytes.byteLength < 84) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (84 + count * 50 === bytes.byteLength) return true;
  // ASCII files start with "solid"; some binary exporters also do, hence the size check first.
  const head = new TextDecoder().decode(bytes.subarray(0, 5));
  return head !== "solid";
}

class MeshBuilder {
  constructor() {
    this.map = new Map();
    this.positions = [];
    this.indices = [];
  }
  vertex(x, y, z) {
    const key = `${x},${y},${z}`;
    let idx = this.map.get(key);
    if (idx === undefined) {
      idx = this.positions.length / 3;
      this.positions.push(x, y, z);
      this.map.set(key, idx);
    }
    return idx;
  }
  triangle(a, b, c) {
    // Skip degenerate triangles: 3MF consumers reject them.
    if (a === b || b === c || a === c) return;
    this.indices.push(a, b, c);
  }
  build() {
    return { positions: new Float32Array(this.positions), indices: new Uint32Array(this.indices) };
  }
}

/**
 * @param {Uint8Array|string} data
 * @returns {Mesh}
 */
export function parseStl(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const mb = new MeshBuilder();

  if (isBinaryStl(bytes)) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(80, true);
    for (let t = 0; t < count; t++) {
      const base = 84 + t * 50 + 12; // skip normal
      const ids = [];
      for (let v = 0; v < 3; v++) {
        const o = base + v * 12;
        // Round-trip through Float32 so identical vertices share one key.
        ids.push(mb.vertex(view.getFloat32(o, true), view.getFloat32(o + 4, true), view.getFloat32(o + 8, true)));
      }
      mb.triangle(ids[0], ids[1], ids[2]);
    }
    return mb.build();
  }

  const text = typeof data === "string" ? data : new TextDecoder().decode(bytes);
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  let m;
  let ids = [];
  while ((m = re.exec(text))) {
    ids.push(mb.vertex(Number(m[1]), Number(m[2]), Number(m[3])));
    if (ids.length === 3) {
      mb.triangle(ids[0], ids[1], ids[2]);
      ids = [];
    }
  }
  return mb.build();
}
