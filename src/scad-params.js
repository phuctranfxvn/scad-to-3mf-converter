// Parser for OpenSCAD Customizer parameters.
//
// Follows the OpenSCAD Customizer conventions:
//   /* [Group name] */          starts a group (tab). "Hidden" hides what follows.
//   // Description             a line comment right above an assignment describes it.
//   name = 10; // [0:100]       slider min:max
//   name = 10; // [0:5:100]     slider min:step:max
//   name = 10; // [100]         slider 0..max
//   name = 10; // 0.5           spin box with step
//   name = "a"; // [a, b, c]    dropdown (items may be "value:Label")
//   name = true;                checkbox
//   name = [1, 2, 3]; // [0:50] vector (each item with the same range)
// Only top-level assignments before the first module/function definition
// (or the first top-level "{") are parameters.

/**
 * @typedef {Object} ScadParam
 * @property {string} name
 * @property {"number"|"string"|"boolean"|"vector"} type
 * @property {number|string|boolean|number[]} initial
 * @property {string} group
 * @property {string} description
 * @property {"slider"|"spinbox"|"dropdown"|"checkbox"|"text"|"vector"} widget
 * @property {number} [min]
 * @property {number} [max]
 * @property {number} [step]
 * @property {{value: number|string, label: string}[]} [options]
 */

/** Strip a block comment-free, string-aware line comment; returns [code, comment|null]. */
function splitLineComment(line) {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === "/" && line[i + 1] === "/") {
      return [line.slice(0, i), line.slice(i + 2)];
    }
  }
  return [line, null];
}

/**
 * Remove block comments from the source while remembering group markers.
 * Returns a list of logical lines: {kind: "group", name} | {kind: "code", code, comment}.
 */
function tokenizeLines(source) {
  const out = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let inBlock = false;
  for (const raw of lines) {
    let line = raw;
    let code = "";
    // Handle block comments that may span lines.
    while (line.length) {
      if (inBlock) {
        const end = line.indexOf("*/");
        if (end < 0) { line = ""; break; }
        line = line.slice(end + 2);
        inBlock = false;
        continue;
      }
      // Find a block comment start that is not inside a string or line comment.
      const [beforeLc, lc] = splitLineComment(line);
      const start = findOutsideString(beforeLc, "/*");
      if (start < 0) {
        code += beforeLc;
        if (lc !== null) {
          out.push({ kind: "code", code, comment: lc });
          code = null;
        }
        break;
      }
      code += beforeLc.slice(0, start);
      const rest = line.slice(start + 2);
      const end = rest.indexOf("*/");
      const body = end >= 0 ? rest.slice(0, end) : rest;
      const group = body.match(/^\s*\[([^\]]+)\]\s*$/);
      if (group) out.push({ kind: "group", name: group[1].trim() });
      if (end < 0) { inBlock = true; line = ""; } else { line = rest.slice(end + 2); }
    }
    if (code !== null) out.push({ kind: "code", code, comment: null });
  }
  return out;
}

function findOutsideString(text, needle) {
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (text.startsWith(needle, i)) return i;
  }
  return -1;
}

function countBraces(code) {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
  }
  return depth;
}

const NUMBER_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/** Parse a literal value; returns undefined when it is an expression. */
export function parseLiteral(text) {
  const t = text.trim();
  if (NUMBER_RE.test(t)) return { type: "number", value: Number(t) };
  if (t === "true" || t === "false") return { type: "boolean", value: t === "true" };
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) {
    try { return { type: "string", value: JSON.parse(t) }; }
    catch { return { type: "string", value: t.slice(1, -1) }; }
  }
  const vec = t.match(/^\[(.*)\]$/);
  if (vec) {
    const items = vec[1].split(",").map(s => s.trim());
    if (items.length >= 1 && items.length <= 4 && items.every(s => NUMBER_RE.test(s))) {
      return { type: "vector", value: items.map(Number) };
    }
  }
  return undefined;
}

function decimals(n) {
  const s = String(n);
  if (s.includes("e-")) return Number(s.split("e-")[1]);
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : s.length - dot - 1;
}

/** Interpret the trailing comment of an assignment. */
function applyHint(param, hint) {
  const h = hint.trim();
  const bracket = h.match(/^\[(.*)\]\s*$/);
  const isNumeric = param.type === "number" || param.type === "vector";

  if (!bracket) {
    // A bare number is a step for numeric spin boxes.
    if (isNumeric && NUMBER_RE.test(h)) param.step = Number(h);
    return;
  }
  const inner = bracket[1].trim();
  if (isNumeric && /^[-+\d.eE\s:]+$/.test(inner) && inner.includes(":")) {
    const parts = inner.split(":").map(s => Number(s.trim()));
    if (parts.every(Number.isFinite)) {
      if (parts.length === 2) [param.min, param.max] = parts;
      else if (parts.length === 3) [param.min, param.step, param.max] = parts;
      if (param.type === "number") param.widget = "slider";
      return;
    }
  }
  if (isNumeric && NUMBER_RE.test(inner)) {
    param.min = 0;
    param.max = Number(inner);
    if (param.type === "number") param.widget = "slider";
    return;
  }
  if (param.type === "number" || param.type === "string") {
    const items = splitOptions(inner);
    if (!items.length) return;
    param.options = items.map(item => {
      const m = item.match(/^("(?:[^"\\]|\\.)*"|[^:]+?)\s*:\s*(.+)$/);
      const rawValue = (m ? m[1] : item).trim();
      const label = (m ? m[2] : item).trim().replace(/^"(.*)"$/, "$1");
      const value = param.type === "number" ? Number(rawValue) : rawValue.replace(/^"(.*)"$/, "$1");
      return { value, label };
    });
    if (param.type === "number" && param.options.some(o => !Number.isFinite(o.value))) {
      delete param.options;
      return;
    }
    param.widget = "dropdown";
  }
}

function splitOptions(inner) {
  const items = [];
  let cur = "";
  let inString = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (inString) {
      cur += c;
      if (c === "\\") cur += inner[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; cur += c; }
    else if (c === ",") { items.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  if (cur.trim()) items.push(cur.trim());
  return items.filter(Boolean);
}

/**
 * Extract Customizer parameters from OpenSCAD source code.
 * @param {string} source
 * @returns {ScadParam[]}
 */
export function parseScadParameters(source) {
  const params = [];
  const seen = new Map();
  let group = "Parameters";
  let lastComment = null;

  for (const tok of tokenizeLines(source)) {
    if (tok.kind === "group") {
      group = tok.name;
      lastComment = null;
      continue;
    }
    const code = tok.code.trim();
    if (/^(module|function)\b/.test(code)) break;

    if (code === "" && tok.comment !== null) {
      lastComment = tok.comment.trim();
      continue;
    }

    const m = code.match(/^([A-Za-z_$][\w$]*)\s*=\s*(.+?)\s*;$/);
    const delta = countBraces(code);
    if (m && !/^include|^use/.test(code)) {
      const literal = parseLiteral(m[2]);
      if (literal && group.toLowerCase() !== "hidden" && !m[1].startsWith("$")) {
        const param = {
          name: m[1],
          type: literal.type,
          initial: literal.value,
          group,
          description: lastComment ?? "",
          widget:
            literal.type === "boolean" ? "checkbox" :
            literal.type === "string" ? "text" :
            literal.type === "vector" ? "vector" : "spinbox",
        };
        if (tok.comment !== null) {
          const hint = tok.comment.trim();
          applyHint(param, hint);
          // A trailing comment that is not a widget spec (e.g. "// wall thickness (mm)")
          // describes the parameter when there is no comment line above it.
          if (!param.description && hint && !/^\[.*\]$/.test(hint) && !NUMBER_RE.test(hint)) {
            param.description = hint;
          }
        }
        if (param.type === "number" && param.step === undefined) {
          const d = Math.max(decimals(param.initial), param.min !== undefined ? decimals(param.min) : 0);
          param.step = d > 0 ? 10 ** -d : 1;
        }
        // Later definitions override earlier ones, like in OpenSCAD.
        if (seen.has(param.name)) params.splice(params.indexOf(seen.get(param.name)), 1);
        seen.set(param.name, param);
        params.push(param);
      }
    }
    lastComment = null;
    // The first top-level "{" (e.g. a module call with children) ends the parameter section.
    if (delta > 0) break;
  }
  return params;
}

/** Convert a JS value into an OpenSCAD literal for use with `-D name=value`. */
export function toScadLiteral(param, value) {
  switch (param.type) {
    case "number": {
      const n = Number(value);
      return Number.isFinite(n) ? String(n) : String(param.initial);
    }
    case "boolean":
      return value ? "true" : "false";
    case "vector":
      return "[" + value.map(v => (Number.isFinite(Number(v)) ? String(Number(v)) : "0")).join(",") + "]";
    case "string":
    default:
      return JSON.stringify(String(value));
  }
}

/** Build the `-D` arguments for parameters whose value differs from the file default. */
export function buildDefineArgs(params, values) {
  const args = [];
  for (const p of params) {
    if (!(p.name in values)) continue;
    const literal = toScadLiteral(p, values[p.name]);
    if (literal === toScadLiteral(p, p.initial)) continue;
    args.push("-D", `${p.name}=${literal}`);
  }
  return args;
}
