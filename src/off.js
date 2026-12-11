// OFF (Object File Format) -> indexed triangle mesh with optional per-face colors.
// OpenSCAD (Manifold backend) writes the color of each face after its indices:
//   OFF 6373 12750 0
//   x y z                      (vertices)
//   3 i j k r g b [a]          (faces; colors 0..255 or 0..1)

/**
 * @param {string|Uint8Array} data
 * @returns {import("./stl.js").Mesh}
 *   colors: per-triangle rgb in 0..1, or -1 for faces without a color; null if no face has one.
 */
export function parseOff(data) {
  const text = typeof data === "string" ? data : new TextDecoder().decode(data);
  const tokens = text.replace(/#[^\n]*/g, "").split("\n").map(l => l.trim()).filter(Boolean);
  if (!/^C?N?OFF/.test(tokens[0])) throw new Error("Not an OFF file.");

  let line = 0;
  let counts = tokens[0].replace(/^C?N?OFF/, "").trim();
  line++;
  if (!counts) counts = tokens[line++];
  const [nv, nf] = counts.split(/\s+/).map(Number);

  const positions = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    const p = tokens[line++].split(/\s+/);
    positions[i * 3] = Number(p[0]);
    positions[i * 3 + 1] = Number(p[1]);
    positions[i * 3 + 2] = Number(p[2]);
  }

  const indices = [];
  const colors = [];
  let anyColor = false;
  for (let f = 0; f < nf; f++) {
    const p = tokens[line++].split(/\s+/).map(Number);
    const n = p[0];
    const ids = p.slice(1, 1 + n);
    const rest = p.slice(1 + n);
    let rgb = [-1, -1, -1];
    if (rest.length >= 3) {
      // OFF colors are integers 0..255 or floats 0..1 (recognised by a fraction).
      const c = rest.slice(0, 3);
      const scale = c.every(Number.isInteger) ? 255 : 1;
      rgb = c.map(v => Math.min(1, Math.max(0, v / scale)));
      anyColor = true;
    }
    // Fan-triangulate polygons (Manifold already writes triangles).
    for (let k = 1; k + 1 < ids.length; k++) {
      const a = ids[0], b = ids[k], c = ids[k + 1];
      if (a === b || b === c || a === c) continue;
      indices.push(a, b, c);
      colors.push(...rgb);
    }
  }

  return {
    positions,
    indices: new Uint32Array(indices),
    colors: anyColor ? new Float32Array(colors) : null,
  };
}
