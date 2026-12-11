// Diagnose the bundled OpenSCAD WASM build: version, options, and render timings.
// Usage: npm run diagnose [-- path/to/model.scad [extra files...]]
import { createOpenSCAD } from "openscad-wasm-prebuilt";
import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [modelPath = join(root, "public/examples/moc_khoa_leonardo.scad"), ...extra] = process.argv.slice(2);
const extraFiles = extra.length ? extra : [join(root, "public/examples/Pacifico-Regular.ttf")];

const t = () => performance.now();
async function instance(log) {
  const o = await createOpenSCAD({ print: s => log.push(s), printErr: s => log.push(s) });
  return o.getInstance();
}

let t0 = t();
let log = [];
let inst = await instance(log);
console.log(`init: ${Math.round(t() - t0)} ms`);
inst.callMain(["--version"]);
console.log("version:", log.join(" ").trim());

log = [];
inst = await instance(log);
inst.callMain(["--help"]);
const help = log.join("\n");
console.log("help mentions: 3mf=%s backend=%s manifold=%s export-format=%s",
  /\b3mf\b/i.test(help), /--backend/.test(help), /manifold/i.test(help), /--export-format/.test(help));

const fontsDir = join(root, "public/fonts");
const conf = `<?xml version="1.0"?><fontconfig><dir>/fonts</dir><dir>/work</dir><cachedir>/tmp/fontcache</cachedir></fontconfig>`;

for (const [label, opts, out] of [
  ["stl manifold", ["--backend=manifold", "--export-format=binstl"], "/out.stl"],
  ["off manifold", ["--backend=manifold", "--export-format=off"], "/out.off"],
  ["3mf manifold", ["--backend=manifold", "--export-format=3mf"], "/out.3mf"],
]) {
  log = [];
  t0 = t();
  inst = await instance(log);
  const FS = inst.FS;
  for (const d of ["/fonts", "/work", "/tmp", "/tmp/fontcache", "/etc", "/etc/fonts"]) { try { FS.mkdir(d); } catch {} }
  for (const f of readdirSync(fontsDir).filter(f => f.endsWith(".ttf"))) FS.writeFile("/fonts/" + f, readFileSync(join(fontsDir, f)));
  FS.writeFile("/fonts/fonts.conf", conf);
  FS.writeFile("/etc/fonts/fonts.conf", conf);
  if (inst.ENV) { inst.ENV.FONTCONFIG_PATH = "/fonts"; inst.ENV.FONTCONFIG_FILE = "/fonts/fonts.conf"; }
  FS.writeFile("/work/" + basename(modelPath), readFileSync(modelPath, "utf8"));
  for (const f of extraFiles) FS.writeFile("/work/" + basename(f), readFileSync(f));
  let code;
  try { code = inst.callMain(["/work/" + basename(modelPath), "-o", out, ...opts]); } catch (e) { code = "threw " + e; }
  let size = 0;
  try { size = FS.readFile(out).length; } catch {}
  if (out.endsWith(".off") && size) {
    const text = new TextDecoder().decode(FS.readFile(out));
    const lines = text.split("\n");
    const headerNums = lines[0].replace(/^C?OFF/, "").trim();
    const start = headerNums ? 1 : 2;
    const [nv, nf] = (headerNums || lines[1]).split(/\s+/).map(Number);
    const faces = lines.slice(start + nv, start + nv + nf);
    const colors = new Set(faces.map(f => f.trim().split(/\s+/).slice(Number(f.trim().split(/\s+/)[0]) + 1).join(" ")));
    console.log("OFF header:", lines[0], "| first face:", faces[0], "| distinct face colors:", [...colors].slice(0, 5));
  }
  console.log(`\n== ${label}: exit=${code} output=${size} bytes time=${Math.round(t() - t0)} ms`);
  console.log(log.filter(l => /WARNING|ERROR|font|Total rendering|Top level|Volumes|Facets/i.test(l)).slice(0, 15).join("\n"));
}
