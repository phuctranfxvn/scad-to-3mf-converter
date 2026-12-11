import { parseScadParameters, buildDefineArgs } from "./scad-params.js";
import { parseStl } from "./stl.js";
import { meshTo3mf, planPackage, PRINTER_TARGETS } from "./threemf.js";
import { parseOff } from "./off.js";
import { Viewer } from "./viewer.js";

const $ = id => document.getElementById(id);
const el = {
  scadInput: $("scad-input"), scadDrop: $("scad-drop"), exampleSelect: $("example-select"),
  assetsInput: $("assets-input"), assetsDrop: $("assets-drop"), assetsList: $("assets-list"),
  assetsClear: $("assets-clear"), assetsMissing: $("assets-missing"),
  mainRow: $("main-file-row"), mainSelect: $("main-file"),
  paramsCard: $("params-card"), params: $("params"), noParams: $("no-params"), resetBtn: $("reset-btn"),
  printer: $("printer"), printerHint: $("printer-hint"),
  actions: $("actions"), autoRender: $("auto-render"), renderBtn: $("render-btn"), exportBtn: $("export-btn"),
  empty: $("empty"), busy: $("busy"), busyText: $("busy-text"), fitBtn: $("fit-btn"),
  status: $("status"), stats: $("stats"), logBtn: $("log-btn"), log: $("log"), cancelBtn: $("cancel-btn"),
};

const viewer = new Viewer($("viewer"));

const state = {
  /** The model and the .scad files it includes/uses. */
  scad: /** @type {Record<string,string>} */ ({}),
  /** Fonts, meshes, images… referenced by the model. Kept when other .scad files are loaded. */
  assets: /** @type {Record<string,string|Uint8Array>} */ ({}),
  main: "",
  params: /** @type {import("./scad-params.js").ScadParam[]} */ ([]),
  values: /** @type {Record<string, any>} */ ({}),
  mesh: null,
  renderedKey: null,
  failedKey: null,
  lastError: null,
  fitNext: true,
};

// ---------- Status helpers ----------

function setStatus(text, isError = false) {
  el.status.textContent = text;
  el.status.classList.toggle("error", isError);
}

function setLog(lines) {
  el.log.textContent = lines.length ? lines.join("\n") : "(không có output)";
}

function appendLog(line) {
  el.log.textContent += line + "\n";
  el.log.scrollTop = el.log.scrollHeight;
}

let progressText = "";
let busySince = 0;
let busyTimer = 0;

function showProgress(text) {
  progressText = text;
  updateBusy();
}

function updateBusy() {
  const secs = Math.floor((performance.now() - busySince) / 1000);
  el.busyText.textContent = `${progressText} ${secs} s`;
}

function setBusy(on) {
  el.busy.hidden = !on;
  clearInterval(busyTimer);
  if (on) {
    busySince = performance.now();
    progressText = "Đang render…";
    updateBusy();
    busyTimer = setInterval(updateBusy, 1000);
  }
}

el.logBtn.addEventListener("click", () => { el.log.hidden = !el.log.hidden; });
el.cancelBtn.addEventListener("click", () => cancelRender());
el.fitBtn.addEventListener("click", () => viewer.fit());

// ---------- Worker ----------

let worker = null;
let requestId = 0;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./openscad.worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    if (data.progress !== undefined) return showProgress(data.progress);
    if (data.logLine !== undefined) return appendLog(data.logLine);
    pending.delete(data.id);
    p.resolve(data);
  };
  worker.onerror = e => {
    // The wasm runtime can crash (e.g. out of memory); start a fresh worker next time.
    for (const p of pending.values()) p.resolve({ ok: false, error: e.message || "Worker crashed", log: [] });
    pending.clear();
    worker.terminate();
    worker = null;
  };
  return worker;
}

/** Stop the running render: the wasm call is synchronous, so the worker is replaced. */
function cancelRender() {
  if (!worker) return;
  for (const p of pending.values()) p.resolve({ ok: false, error: "Đã huỷ render.", log: [] });
  pending.clear();
  worker.terminate();
  worker = null;
}

function runOpenScad(payload) {
  const id = ++requestId;
  return new Promise(resolve => {
    pending.set(id, { resolve });
    getWorker().postMessage({ id, ...payload });
  });
}

// ---------- Rendering ----------

function currentDefines() {
  return buildDefineArgs(state.params, state.values);
}

function currentKey() {
  const assets = Object.entries(state.assets).map(([n, c]) => `${n}:${c.length}`).sort();
  return JSON.stringify([state.main, currentDefines(), assets]);
}

let inflight = null;

/** Absolute URL of the bundled fonts folder (the worker resolves URLs against its own location). */
const fontBase = () => new URL(`${import.meta.env.BASE_URL}fonts/`, location.href).href;

async function renderOnce(key) {
  const defines = currentDefines();
  setBusy(true);
  el.log.textContent = "";
  setStatus("Đang render bằng OpenSCAD…");
  const fail = message => {
    state.failedKey = key;
    state.lastError = new Error(message);
    setStatus("Lỗi: " + message, true);
    if (!state.mesh) showOverlay("Không render được mô hình. Bấm Log ở góc dưới để xem chi tiết.");
    return state.lastError;
  };
  try {
    const res = await runOpenScad({
      files: filesForRender(), main: state.main, defines, needsFonts: needsFonts(), fontBase: fontBase(),
    });
    setLog([...(res.notes || []), ...res.log]);
    if (!res.ok) throw fail(res.error);
    const mesh = res.format === "off" ? parseOff(res.data) : parseStl(res.data);
    if (!mesh.indices.length) throw fail("Mô hình không có hình khối 3D.");

    state.mesh = mesh;
    state.renderedKey = key;
    state.failedKey = null;
    const size = viewer.setMesh(mesh, { fit: state.fitNext });
    state.fitNext = false;
    showOverlay(null);
    const via = mesh.colors ? "có màu" : res.format === "stl" ? "STL, không màu" : "không màu";
    setStatus(`Đã render xong (${(res.ms / 1000).toFixed(1)} s · ${via})`);
    el.stats.textContent =
      `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm · ${(mesh.indices.length / 3).toLocaleString()} tam giác`;
  } finally {
    setBusy(false);
  }
}

/** Render until the preview matches the current parameters. */
async function ensureRendered() {
  for (;;) {
    if (inflight) {
      await inflight.catch(() => {});
      continue;
    }
    const key = currentKey();
    if (key === state.renderedKey) return;
    if (key === state.failedKey) throw state.lastError;
    inflight = renderOnce(key).finally(() => { inflight = null; });
    await inflight;
  }
}

let debounceTimer = 0;
function scheduleRender() {
  clearTimeout(debounceTimer);
  if (!el.autoRender.checked) {
    if (state.mesh) setStatus("Tham số đã thay đổi — bấm Render preview để cập nhật.");
    return;
  }
  debounceTimer = setTimeout(() => ensureRendered().catch(() => {}), 600);
}

el.renderBtn.addEventListener("click", () => {
  clearTimeout(debounceTimer);
  state.failedKey = null;
  ensureRendered().catch(() => {});
});

el.exportBtn.addEventListener("click", async () => {
  clearTimeout(debounceTimer);
  state.failedKey = null;
  el.exportBtn.disabled = true;
  try {
    await ensureRendered();
    const name = state.main.replace(/^.*\//, "").replace(/\.scad$/i, "") || "model";
    const metadata = { Title: name };
    const defines = currentDefines();
    if (defines.length) metadata.Description = defines.filter((_, i) => i % 2).join("; ");
    const target = el.printer.value;
    const bytes = meshTo3mf(state.mesh, { name, metadata, target });
    download(bytes, `${name}.3mf`, "model/3mf");
    const { slots } = planPackage(state.mesh, { name, target });
    const info = PRINTER_TARGETS[target];
    const colorNote = slots > 1 ? ` · ${slots} màu → filament 1–${slots}` : "";
    const tooMany = info.maxExtruders && slots > info.maxExtruders
      ? ` · Cảnh báo: ${info.label} chỉ có ${info.maxExtruders} đầu in, hãy gộp bớt màu`
      : "";
    setStatus(`Đã xuất ${name}.3mf cho ${info.label} (${(bytes.length / 1024).toFixed(0)} KB)${colorNote}${tooMany}`, Boolean(tooMany));
  } catch (e) {
    setStatus("Không xuất được 3MF: " + e.message, true);
  } finally {
    el.exportBtn.disabled = false;
  }
});

function download(bytes, filename, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Parameters form ----------

const storageKey = () => `scad2-3mf:values:${state.main}`;

function saveValues() {
  try { localStorage.setItem(storageKey(), JSON.stringify(state.values)); } catch { /* ignore */ }
}

function loadSavedValues() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) || "{}");
    for (const p of state.params) {
      if (!(p.name in saved)) continue;
      const v = saved[p.name];
      const ok =
        (p.type === "vector" && Array.isArray(v) && v.length === p.initial.length) ||
        (p.type !== "vector" && typeof v === typeof p.initial);
      if (ok) state.values[p.name] = v;
    }
  } catch { /* ignore */ }
}

function prettyName(name) {
  const s = name.replace(/_/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function onValueChange(name, value) {
  state.values[name] = value;
  saveValues();
  scheduleRender();
}

function numberInput(p, value, onInput) {
  const input = document.createElement("input");
  input.type = "number";
  if (p.min !== undefined) input.min = p.min;
  if (p.max !== undefined) input.max = p.max;
  input.step = p.step ?? "any";
  input.value = value;
  input.addEventListener("input", () => {
    if (input.value !== "" && Number.isFinite(Number(input.value))) onInput(Number(input.value));
  });
  return input;
}

function buildWidget(p) {
  const value = state.values[p.name];
  switch (p.widget) {
    case "checkbox": {
      const label = document.createElement("label");
      label.className = "check";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = value;
      input.addEventListener("change", () => onValueChange(p.name, input.checked));
      label.append(input, document.createTextNode(" Bật"));
      return label;
    }
    case "dropdown": {
      const select = document.createElement("select");
      for (const [i, opt] of p.options.entries()) {
        const o = document.createElement("option");
        o.value = String(i);
        o.textContent = opt.label;
        if (opt.value === value) o.selected = true;
        select.append(o);
      }
      select.addEventListener("change", () => onValueChange(p.name, p.options[Number(select.value)].value));
      return select;
    }
    case "slider": {
      const wrap = document.createElement("div");
      wrap.className = "slider";
      const range = document.createElement("input");
      range.type = "range";
      range.min = p.min;
      range.max = p.max;
      range.step = p.step ?? 1;
      range.value = value;
      const num = numberInput(p, value, v => { range.value = v; onValueChange(p.name, v); });
      range.addEventListener("input", () => { num.value = range.value; onValueChange(p.name, Number(range.value)); });
      wrap.append(range, num);
      return wrap;
    }
    case "vector": {
      const wrap = document.createElement("div");
      wrap.className = "vector";
      value.forEach((v, i) => {
        wrap.append(numberInput(p, v, n => {
          const next = [...state.values[p.name]];
          next[i] = n;
          onValueChange(p.name, next);
        }));
      });
      return wrap;
    }
    case "text": {
      const input = document.createElement("input");
      input.type = "text";
      input.value = value;
      input.addEventListener("input", () => onValueChange(p.name, input.value));
      return input;
    }
    default:
      return numberInput(p, value, v => onValueChange(p.name, v));
  }
}

function buildForm() {
  el.params.replaceChildren();
  const groups = new Map();
  for (const p of state.params) {
    if (!groups.has(p.group)) groups.set(p.group, []);
    groups.get(p.group).push(p);
  }
  const single = groups.size === 1;
  let first = true;
  for (const [group, params] of groups) {
    const container = single ? el.params : document.createElement("details");
    if (!single) {
      container.className = "group";
      container.open = first;
      const summary = document.createElement("summary");
      summary.textContent = group;
      container.append(summary);
      el.params.append(container);
    }
    first = false;
    for (const p of params) {
      const field = document.createElement("div");
      field.className = "field";
      const label = document.createElement("label");
      label.textContent = prettyName(p.name);
      const code = document.createElement("span");
      code.className = "name";
      code.textContent = p.name;
      label.append(code);
      field.append(label);
      if (p.description) {
        const d = document.createElement("span");
        d.className = "desc";
        d.textContent = p.description;
        field.append(d);
      }
      field.append(buildWidget(p));
      container.append(field);
    }
  }
  el.noParams.hidden = state.params.length > 0;
}

el.resetBtn.addEventListener("click", () => {
  state.values = Object.fromEntries(state.params.map(p => [p.name, structuredClone(p.initial)]));
  saveValues();
  buildForm();
  scheduleRender();
});

// ---------- Loading files ----------

/** Text over the empty viewer; null hides it. */
function showOverlay(text) {
  el.empty.hidden = !text;
  if (text) el.empty.textContent = text;
}

function selectMain(name) {
  state.main = name;
  if (!state.mesh) showOverlay("Đang render mô hình…");
  state.params = parseScadParameters(state.scad[name]);
  state.values = Object.fromEntries(state.params.map(p => [p.name, structuredClone(p.initial)]));
  loadSavedValues();
  state.renderedKey = state.failedKey = null;
  state.fitNext = true;
  buildForm();
  el.paramsCard.hidden = false;
  el.actions.hidden = false;
  setStatus(`Đã mở ${name} · ${state.params.length} tham số`);
  clearTimeout(debounceTimer);
  ensureRendered().catch(() => {});
}

const isScad = name => /\.scad$/i.test(name);
const TEXT_EXT = /\.(scad|svg|dxf|csv|json|txt|off|obj|amf)$/i;
// Fonts via `use <x.ttf>` or font="…", meshes/images via import() and surface().
const ASSET_EXT = /\.(ttf|otf|stl|off|obj|amf|3mf|dxf|svg|png|csv|json|dat|txt)$/i;

const baseName = path => path.replace(/^.*[\\/]/, "");

/** Does any model source use text()? The bundled fonts are only downloaded then. */
function needsFonts() {
  return Object.values(state.scad).some(c => /\btext\s*\(/.test(c));
}

/** Paths of non-.scad files the model references (use <x.ttf>, import("x.stl"), surface("x.png")). */
function referencedAssets() {
  const refs = new Set();
  for (const code of Object.values(state.scad)) {
    for (const m of code.matchAll(/(?:include|use)\s*<([^>]+)>/g)) if (!isScad(m[1])) refs.add(m[1]);
    for (const m of code.matchAll(/\b(?:import|surface)\s*\(\s*(?:file\s*=\s*)?"([^"]+)"/g)) refs.add(m[1]);
  }
  return [...refs];
}

/** Files for OpenSCAD: assets also go to the relative path the model uses (e.g. fonts/x.ttf). */
function filesForRender() {
  const files = { ...state.assets };
  for (const ref of referencedAssets()) {
    const name = baseName(ref);
    if (ref !== name && name in state.assets && !/^\/|\.\./.test(ref)) files[ref] = state.assets[name];
  }
  return { ...files, ...state.scad };
}

function formatSize(n) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function renderAssetList() {
  const names = Object.keys(state.assets).sort();
  el.assetsList.replaceChildren(...names.map(name => {
    const li = document.createElement("li");
    const n = document.createElement("span");
    n.className = "fname";
    n.textContent = name;
    n.title = name;
    const size = document.createElement("span");
    size.className = "fsize";
    size.textContent = formatSize(state.assets[name].length);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "✕";
    remove.title = `Bỏ ${name}`;
    remove.addEventListener("click", () => {
      delete state.assets[name];
      assetsChanged();
    });
    li.append(n, size, remove);
    return li;
  }));
  el.assetsClear.hidden = names.length === 0;
  const missing = [...new Set(referencedAssets().map(baseName))].filter(r => !(r in state.assets));
  el.assetsMissing.hidden = missing.length === 0;
  el.assetsMissing.textContent = `Mô hình dùng file chưa có trong Assets: ${missing.join(", ")}`;
}

function assetsChanged() {
  renderAssetList();
  if (state.main) scheduleRender();
}

function loadScad(files, { keepAssets = true } = {}) {
  state.scad = files;
  if (!keepAssets) state.assets = {};
  const names = Object.keys(files);
  el.mainSelect.replaceChildren(...names.map(n => new Option(n, n)));
  el.mainRow.hidden = names.length < 2;
  // The main file is the one no other file includes.
  const included = new Set();
  for (const code of Object.values(files)) {
    for (const m of code.matchAll(/(?:include|use)\s*<([^>]+)>/g)) included.add(baseName(m[1]));
  }
  const main = names.find(n => !included.has(n)) || names[0];
  el.mainSelect.value = main;
  renderAssetList();
  selectMain(main);
}

el.mainSelect.addEventListener("change", () => selectMain(el.mainSelect.value));

async function readContent(file) {
  return TEXT_EXT.test(file.name) ? file.text() : new Uint8Array(await file.arrayBuffer());
}

async function addScadFiles(list) {
  const picked = [...list].filter(f => isScad(f.name));
  if (!picked.length) {
    setStatus("Mục File SCAD chỉ nhận file .scad. Font, mesh, ảnh… hãy thêm ở mục Assets.", true);
    return;
  }
  const files = {};
  for (const f of picked) files[f.name] = await f.text();
  loadScad(files);
}

async function addAssets(list) {
  const all = [...list];
  const picked = all.filter(f => ASSET_EXT.test(f.name));
  if (picked.length < all.length) {
    const skipped = all.filter(f => !picked.includes(f)).map(f => f.name);
    setStatus(`Bỏ qua ${skipped.join(", ")}: file .scad hãy thêm ở mục File SCAD.`, true);
  }
  for (const f of picked) state.assets[f.name] = await readContent(f);
  if (picked.length) assetsChanged();
}

el.scadInput.addEventListener("change", () => { addScadFiles(el.scadInput.files); el.scadInput.value = ""; });
el.assetsInput.addEventListener("change", () => { addAssets(el.assetsInput.files); el.assetsInput.value = ""; });
el.assetsClear.addEventListener("click", () => {
  state.assets = {};
  assetsChanged();
});

// Drag and drop: onto a zone goes to that section; anywhere else is sorted by extension.
const zones = [el.scadDrop, el.assetsDrop];
document.addEventListener("dragover", e => {
  e.preventDefault();
  for (const z of zones) z.classList.toggle("over", z.contains(e.target));
});
document.addEventListener("dragleave", e => {
  if (!e.relatedTarget) for (const z of zones) z.classList.remove("over");
});
document.addEventListener("drop", e => {
  e.preventDefault();
  for (const z of zones) z.classList.remove("over");
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  if (el.scadDrop.contains(e.target)) return addScadFiles(files);
  if (el.assetsDrop.contains(e.target)) return addAssets(files);
  const scad = files.filter(f => isScad(f.name));
  const rest = files.filter(f => !isScad(f.name));
  if (rest.length) addAssets(rest).then(() => scad.length && addScadFiles(scad));
  else addScadFiles(scad);
});

// ---------- Examples ----------

const examplesBase = `${import.meta.env.BASE_URL}examples/`;

async function initExamples() {
  try {
    const list = await (await fetch(examplesBase + "examples.json")).json();
    for (const [i, ex] of list.entries()) el.exampleSelect.append(new Option(ex.title, String(i)));
    el.exampleSelect.addEventListener("change", async () => {
      const ex = list[Number(el.exampleSelect.value)];
      el.exampleSelect.value = "";
      if (!ex) return;
      setStatus(`Đang tải file mẫu ${ex.title}…`);
      const scad = {};
      const assets = {};
      for (const name of ex.files) {
        const res = await fetch(examplesBase + name);
        if (!res.ok) { setStatus(`Không tải được ${name}`, true); return; }
        if (isScad(name)) scad[name] = await res.text();
        else assets[name] = TEXT_EXT.test(name) ? await res.text() : new Uint8Array(await res.arrayBuffer());
      }
      state.assets = assets;
      loadScad(scad);
    });
  } catch {
    el.exampleSelect.hidden = true;
  }
}
initExamples();

// ---------- Printer ----------

const PRINTER_HINTS = {
  bambu: "Mở bằng Bambu Studio / OrcaSlicer. Mỗi màu là một phần của cùng một vật thể, đã gán sẵn filament 1, 2, 3… theo thứ tự màu.",
  creality: "Mở bằng Creality Print 6 trở lên (File › Open Project). Mỗi màu là một phần, đã gán sẵn filament theo thứ tự màu.",
  flashforge: "Mở bằng FlashPrint. Mỗi màu là một vật thể riêng, cùng toạ độ; gán đầu in trái/phải cho từng vật thể. Creator có 2 đầu in nên tối đa 2 màu.",
};

function updatePrinterHint() {
  el.printerHint.textContent = PRINTER_HINTS[el.printer.value];
}

try {
  const saved = localStorage.getItem("scad2-3mf:printer");
  if (saved && saved in PRINTER_TARGETS) el.printer.value = saved;
} catch { /* ignore */ }
updatePrinterHint();
el.printer.addEventListener("change", () => {
  try { localStorage.setItem("scad2-3mf:printer", el.printer.value); } catch { /* ignore */ }
  updatePrinterHint();
});

// Warm up the wasm module in the background so the first render is faster.
getWorker();
