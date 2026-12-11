// Runs OpenSCAD (WebAssembly) off the main thread.
//
// Request:  { id, files: {path: text|bytes}, main, defines: string[],
//             needsFonts (model uses text()), fontBase (URL of the bundled fonts folder) }
// Messages back while working: { id, progress: string } and { id, logLine: string }
// Final:    { id, ok: true, format: "off"|"stl", data: Uint8Array, log, notes, ms }
//         | { id, ok: false, error: string, log }
//
// The model is exported as OFF, which keeps the color of every face (with the
// Manifold backend), and the page builds the 3MF itself. STL is the fallback.
// OpenSCAD's own 3MF export is not used: it crashes in this wasm build
// ("function signature mismatch", see `npm run diagnose`).
import { createOpenSCAD } from "openscad-wasm-prebuilt";

// ---------- Engine ----------
// OpenSCAD keeps global state between runs, so every run gets a fresh instance.
// The package compiles its embedded ~11 MB wasm with WebAssembly.compile on every
// instance; serve that from a cache so it is compiled only once per worker.
let compiledModule = null;
const originalCompile = WebAssembly.compile.bind(WebAssembly);
WebAssembly.compile = async source => {
  if (!compiledModule) compiledModule = await originalCompile(source);
  return compiledModule;
};

let current = { id: null, log: [] };
const post = msg => self.postMessage({ id: current.id, ...msg });
const progress = text => post({ progress: text });

async function newInstance(log) {
  const sink = s => {
    log.push(s);
    post({ logLine: s });
  };
  const openscad = await createOpenSCAD({ print: sink, printErr: sink });
  return openscad.getInstance();
}

function mkdirp(FS, dir) {
  let cur = "";
  for (const part of dir.split("/").filter(Boolean)) {
    cur += "/" + part;
    try { FS.mkdir(cur); } catch { /* exists */ }
  }
}

// ---------- Capabilities (detected once from --help / --version) ----------
let capabilities = null;

async function detectCapabilities() {
  if (capabilities) return capabilities;
  progress("Đang khởi động OpenSCAD (lần đầu hơi lâu)…");
  const help = [];
  const inst = await newInstance(help);
  try { inst.callMain(["--help"]); } catch { /* exit */ }
  const text = help.join("\n");
  const versionLog = [];
  try { (await newInstance(versionLog)).callMain(["--version"]); } catch { /* exit */ }
  const version = versionLog.join(" ").match(/OpenSCAD version\s+(\S+)/i)?.[1] || "unknown";
  capabilities = {
    version,
    exportFormat: /--export-format/.test(text),
    backend: /--backend/.test(text),
    manifoldFeature: /manifold/i.test(text),
  };
  return capabilities;
}

function optionsFor(format, caps) {
  const opts = [];
  // Manifold renders in well under a second where the old CGAL engine takes minutes.
  if (caps.backend) opts.push("--backend=manifold");
  else if (caps.manifoldFeature) opts.push("--enable=manifold");
  if (caps.exportFormat) opts.push(`--export-format=${format === "stl" ? "binstl" : format}`);
  return opts;
}

// ---------- Fonts ----------
// The wasm build ships no fonts. The bundled Liberation fonts (OpenSCAD's
// default family) are fetched once, only for models that call text(), and
// written into every fresh instance together with a fontconfig setup.
// Font files given by the user (e.g. for `use <MyFont.ttf>`) live in /work,
// which fontconfig also scans, so font="MyFont" works without `use` too.
let bundledFonts = null; // Promise<Record<name, Uint8Array>>

function loadBundledFonts(fontBase) {
  if (!bundledFonts) {
    bundledFonts = (async () => {
      const names = await (await fetch(new URL("fonts.json", fontBase))).json();
      const entries = await Promise.all(names.map(async name => {
        const res = await fetch(new URL(name, fontBase));
        if (!res.ok) throw new Error(`Font ${name}: HTTP ${res.status}`);
        return [name, new Uint8Array(await res.arrayBuffer())];
      }));
      return Object.fromEntries(entries);
    })().catch(e => {
      bundledFonts = null; // retry on the next render
      throw e;
    });
  }
  return bundledFonts;
}

const FONTS_CONF = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/fonts</dir>
  <dir>/work</dir>
  <cachedir>/tmp/fontcache</cachedir>
</fontconfig>
`;

function installFonts(inst, fonts) {
  const FS = inst.FS;
  mkdirp(FS, "/fonts");
  mkdirp(FS, "/tmp/fontcache");
  for (const [name, bytes] of Object.entries(fonts)) FS.writeFile("/fonts/" + name, bytes);
  // Where fontconfig looks for its config depends on how it was built; cover the usual places.
  for (const dir of ["/fonts", "/etc/fonts", "/usr/local/etc/fonts", "/usr/etc/fonts"]) {
    mkdirp(FS, dir);
    FS.writeFile(dir + "/fonts.conf", FONTS_CONF);
  }
  if (inst.ENV) {
    inst.ENV.FONTCONFIG_PATH = "/fonts";
    inst.ENV.FONTCONFIG_FILE = "/fonts/fonts.conf";
  }
}

// ---------- Rendering ----------

async function runOpenScad({ files, main, defines, fonts }, options, format) {
  const log = [];
  const inst = await newInstance(log);
  const FS = inst.FS;
  if (fonts) installFonts(inst, fonts);
  mkdirp(FS, "/work");
  for (const [path, content] of Object.entries(files)) {
    const full = "/work/" + path.replace(/^\/+/, "");
    mkdirp(FS, full.slice(0, full.lastIndexOf("/")));
    FS.writeFile(full, content); // text, or bytes for fonts and imported meshes/images
  }
  const output = `/out.${format}`;
  const args = ["/work/" + main, "-o", output, ...options, ...defines];
  log.push(`$ openscad ${args.join(" ")}`);
  post({ logLine: log[log.length - 1] });
  let code;
  try {
    code = inst.callMain(args);
  } catch (e) {
    log.push(String(e && e.message ? e.message : e));
    code = -1;
  }
  let data = null;
  try { data = FS.readFile(output, { encoding: "binary" }); } catch { /* no output */ }
  return { ok: code === 0 && data && data.length > 0, data, log };
}

/** Errors in the model itself: trying another format will not help. */
function isModelError(text) {
  return /Parser error|syntax error|top.level object is empty|top.level object is a 2D|Execution aborted|ERROR: Assertion/i.test(text);
}

async function render(request) {
  const caps = await detectCapabilities();
  const notes = [`OpenSCAD ${caps.version} · Manifold: ${caps.backend || caps.manifoldFeature ? "có" : "không (render sẽ chậm)"}`];

  const req = { ...request, fonts: null };
  if (request.needsFonts && request.fontBase) {
    progress("Đang tải font…");
    try {
      req.fonts = await loadBundledFonts(request.fontBase);
    } catch (e) {
      notes.push(`Không tải được font mặc định (${e.message}); text() có thể bị trống.`);
    }
  }

  progress("Đang render…");
  const off = await runOpenScad(req, optionsFor("off", caps), "off");
  if (off.ok) return { format: "off", data: off.data, log: off.log, notes };
  if (isModelError(off.log.join("\n"))) {
    throw Object.assign(new Error(describeFailure(off.log.join("\n"))), { log: off.log });
  }

  progress("Xuất OFF không được, đang thử STL…");
  const stl = await runOpenScad(req, optionsFor("stl", caps), "stl");
  const log = [...off.log, ...stl.log];
  if (stl.ok) return { format: "stl", data: stl.data, log, notes };
  throw Object.assign(new Error(describeFailure(log.join("\n"))), { log });
}

function describeFailure(text) {
  if (/top.level object is empty/i.test(text)) {
    return "Mô hình rỗng (không tạo ra khối 3D nào).";
  }
  if (/top.level object is a 2D/i.test(text)) {
    return "Mô hình là 2D; chỉ xuất được mô hình 3D. Hãy dùng linear_extrude().";
  }
  const err = text.split("\n").find(l => /ERROR/i.test(l));
  return err || "OpenSCAD không render được mô hình (xem Log).";
}

self.onmessage = async ({ data: req }) => {
  current = { id: req.id };
  const t0 = performance.now();
  try {
    const { format, data, log, notes } = await render(req);
    self.postMessage(
      { id: req.id, ok: true, format, data, log, notes, ms: Math.round(performance.now() - t0) },
      [data.buffer],
    );
  } catch (e) {
    self.postMessage({ id: req.id, ok: false, error: e.message || String(e), log: e.log || [] });
  }
};
