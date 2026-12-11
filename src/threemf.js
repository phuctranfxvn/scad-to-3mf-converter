// Write a triangle mesh as a 3MF package (zip of XML parts).
//
// Without colors: one mesh object.
// With per-triangle colors: one mesh object per color, each tagged with a
// <basematerials> display color, arranged for the chosen printer family
// (see PRINTER_TARGETS).
import { zipSync, strToU8 } from "fflate";

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`;

function escapeXml(s) {
  return String(s).replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
}

function fmt(n) {
  // Compact but lossless enough for float32 coordinates.
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1e6) / 1e6);
}

function toHex(r, g, b) {
  return "#" + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/**
 * Split triangles by color. Returns [{hex|null, positions, indices}], each with its own vertices.
 * @param {import("./stl.js").Mesh} mesh
 */
export function splitByColor(mesh) {
  const { positions, indices, colors } = mesh;
  const groups = new Map();
  for (let t = 0; t < indices.length / 3; t++) {
    const hex = colors && colors[t * 3] >= 0 ? toHex(colors[t * 3], colors[t * 3 + 1], colors[t * 3 + 2]) : null;
    let g = groups.get(hex);
    if (!g) {
      g = { hex, remap: new Map(), positions: [], indices: [] };
      groups.set(hex, g);
    }
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      let nv = g.remap.get(v);
      if (nv === undefined) {
        nv = g.positions.length / 3;
        g.remap.set(v, nv);
        g.positions.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
      }
      g.indices.push(nv);
    }
  }
  return [...groups.values()].map(({ hex, positions: p, indices: i }) => ({ hex, positions: p, indices: i }));
}

function meshXml(parts, positions, indices) {
  parts.push("   <mesh>\n    <vertices>\n");
  for (let i = 0; i < positions.length; i += 3) {
    parts.push(`     <vertex x="${fmt(positions[i])}" y="${fmt(positions[i + 1])}" z="${fmt(positions[i + 2])}"/>\n`);
  }
  parts.push("    </vertices>\n    <triangles>\n");
  for (let i = 0; i < indices.length; i += 3) {
    parts.push(`     <triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>\n`);
  }
  parts.push("    </triangles>\n   </mesh>\n");
}

/**
 * Printer families the export can target.
 *  - layout "assembly": one object whose parts (one per color) are components,
 *    the structure Bambu Studio / OrcaSlicer / Creality Print load as one object.
 *  - layout "objects": one separate object per color at the same coordinates,
 *    for slicers that assign extruders per object (FlashPrint).
 *  - slicerConfig: also write Metadata/model_settings.config, the Bambu/Orca
 *    convention that maps each part/object to a filament slot (1-based).
 */
export const PRINTER_TARGETS = {
  bambu: { label: "Bambu Lab", slicer: "Bambu Studio / OrcaSlicer", layout: "assembly", slicerConfig: true },
  creality: { label: "Creality", slicer: "Creality Print 6+", layout: "assembly", slicerConfig: true },
  flashforge: { label: "Flashforge Creator", slicer: "FlashPrint", layout: "objects", slicerConfig: true, maxExtruders: 2 },
};

/**
 * Plan the objects of the package.
 * @returns {{objects: {id:number, name:string, hex:string|null, slot:number, positions:ArrayLike<number>, indices:ArrayLike<number>}[],
 *            assemblyId: number|null, materials: string[], slots: number}}
 */
export function planPackage(mesh, { name = "model", target = "bambu" } = {}) {
  const layout = PRINTER_TARGETS[target]?.layout ?? "assembly";
  const groups = mesh.colors ? splitByColor(mesh) : [{ hex: null, positions: mesh.positions, indices: mesh.indices }];
  const materials = [...new Set(groups.map(g => g.hex).filter(Boolean))];
  // Filament slots in order of first appearance; uncolored parts use slot 1.
  const slotOf = hex => (hex ? materials.indexOf(hex) + 1 : 1);
  const multi = groups.length > 1 || Boolean(groups[0].hex);
  const objects = groups.map((g, i) => ({
    id: i + 2,
    name: multi ? `${name} ${g.hex ?? "default"}` : name,
    hex: g.hex,
    slot: slotOf(g.hex),
    positions: g.positions,
    indices: g.indices,
  }));
  const assemblyId = multi && layout === "assembly" ? objects.length + 2 : null;
  return { objects, assemblyId, materials, slots: Math.max(1, materials.length) };
}

/** Build the 3D model XML for a planned package. */
export function buildModelXml(plan, opts = {}) {
  const name = opts.name || "model";
  const parts = [];
  parts.push(
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
  );
  const metadata = { Application: "SCAD to 3MF Converter", ...(opts.metadata || {}) };
  for (const [k, v] of Object.entries(metadata)) {
    parts.push(` <metadata name="${escapeXml(k)}">${escapeXml(v)}</metadata>\n`);
  }
  parts.push(" <resources>\n");
  // id 1: display colors; 2..n+1: one mesh per color; n+2: the assembly (if any).
  if (plan.materials.length) {
    parts.push('  <basematerials id="1">\n');
    for (const hex of plan.materials) parts.push(`   <base name="${hex}" displaycolor="${hex}"/>\n`);
    parts.push("  </basematerials>\n");
  }
  for (const o of plan.objects) {
    const material = o.hex ? ` pid="1" pindex="${plan.materials.indexOf(o.hex)}"` : "";
    parts.push(`  <object id="${o.id}" type="model" name="${escapeXml(o.name)}"${material}>\n`);
    meshXml(parts, o.positions, o.indices);
    parts.push("  </object>\n");
  }
  if (plan.assemblyId) {
    parts.push(`  <object id="${plan.assemblyId}" type="model" name="${escapeXml(name)}">\n   <components>\n`);
    for (const o of plan.objects) parts.push(`    <component objectid="${o.id}"/>\n`);
    parts.push("   </components>\n  </object>\n");
  }
  parts.push(" </resources>\n <build>\n");
  const items = plan.assemblyId ? [plan.assemblyId] : plan.objects.map(o => o.id);
  for (const id of items) parts.push(`  <item objectid="${id}"/>\n`);
  parts.push(" </build>\n</model>\n");
  return parts.join("");
}

/** Metadata/model_settings.config: the filament slot of every part (Bambu/Orca convention). */
export function buildModelSettings(plan, { name = "model" } = {}) {
  const meta = (key, value, indent) => `${indent}<metadata key="${key}" value="${escapeXml(value)}"/>\n`;
  const out = ['<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'];
  if (plan.assemblyId) {
    out.push(`  <object id="${plan.assemblyId}">\n`, meta("name", name, "    "), meta("extruder", 1, "    "));
    for (const o of plan.objects) {
      out.push(`    <part id="${o.id}" subtype="normal_part">\n`, meta("name", o.name, "      "), meta("extruder", o.slot, "      "), "    </part>\n");
    }
    out.push("  </object>\n");
  } else {
    for (const o of plan.objects) {
      out.push(`  <object id="${o.id}">\n`, meta("name", o.name, "    "), meta("extruder", o.slot, "    "), "  </object>\n");
    }
  }
  out.push("</config>\n");
  return out.join("");
}

/**
 * @param {import("./stl.js").Mesh} mesh
 * @param {{name?: string, metadata?: Record<string,string>, target?: keyof PRINTER_TARGETS}} [opts]
 * @returns {Uint8Array} the .3mf file bytes
 */
export function meshTo3mf(mesh, opts = {}) {
  if (!mesh.indices.length) throw new Error("The mesh has no triangles to export.");
  const plan = planPackage(mesh, opts);
  const files = {
    "[Content_Types].xml": strToU8(CONTENT_TYPES),
    "_rels/.rels": strToU8(RELS),
    "3D/3dmodel.model": strToU8(buildModelXml(plan, opts)),
  };
  if (PRINTER_TARGETS[opts.target]?.slicerConfig && plan.objects.length > 1) {
    files["Metadata/model_settings.config"] = strToU8(buildModelSettings(plan, opts));
  }
  return zipSync(files, { level: 6 });
}
