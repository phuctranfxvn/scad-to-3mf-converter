# SCAD → 3MF

A static web app (runs on GitHub Pages) for opening OpenSCAD `.scad` files, editing their Customizer parameters, previewing the 3D model and exporting it as `.3mf`. Everything runs in the browser: OpenSCAD is compiled to WebAssembly, so no server is needed.

## Features

- Files are loaded in two separate sections:
  - **SCAD files:** the main model plus any `.scad` files it `include`s/`use`s. The app picks the main file on its own (you can change it).
  - **Assets:** fonts `.ttf/.otf`, `.stl/.svg/.dxf` for `import()`, `.png/.dat` for `surface()`. Assets are kept when you load a different `.scad` file, can be removed one by one, and the app warns about any file the model references (`use <…>`, `import("…")`) that is missing.
- Reads parameters in the [OpenSCAD Customizer](https://en.wikibooks.org/wiki/OpenSCAD_User_Manual/Customizer) format:
  - `/* [Tab] */` groups parameters; `/* [Hidden] */` hides them
  - `// Description` on the line above a parameter
  - `x = 10; // [0:100]`, `// [0:0.5:100]`, `// [100]` → slider
  - `x = 1.5; // 0.1` → number field with that step
  - `s = "a"; // [a:Option A, b:Option B]`, `n = 2; // [1, 2, 4]` → dropdown
  - `b = true;` → checkbox; `v = [1, 2, 3];` → vector
- The 3D preview (three.js) updates on its own when parameters change (can be turned off).
- Exports `.3mf` (unit: mm) for the printer family you pick:
  | Printer | Slicer | Multi-colour 3MF layout |
  |---|---|---|
  | **Bambu Lab** | Bambu Studio / OrcaSlicer | One object, one part per colour. `Metadata/model_settings.config` assigns filament 1, 2, 3… in colour order |
  | **Creality** | Creality Print 6+ (based on OrcaSlicer) | Same as Bambu Lab |
  | **Flashforge Creator** | FlashPrint | One separate object per colour at the same coordinates, so each can be assigned to the left/right extruder. Warns when there are more than 2 colours |
- Remembers the parameter values you last entered for each file (localStorage).

## How it works

1. `src/scad-params.js` parses the Customizer parameters from the source code.
2. `src/openscad.worker.js` runs OpenSCAD WASM ([`openscad-wasm-prebuilt`](https://www.npmjs.com/package/openscad-wasm-prebuilt), OpenSCAD 2025.01) in a Web Worker. It passes the values with `-D name=value` and renders with the **Manifold** backend (under a second for most models; the old CGAL engine can take minutes).
3. OpenSCAD exports **OFF**, which keeps the colour of each face from `color()`. `src/off.js` reads the file, and `src/threemf.js` writes the 3MF: if there are colours, each colour becomes its own part (with a `displaycolor`) inside one object, so in the slicer you can assign a filament to each part. If OFF fails, the app falls back to STL (no colours).
4. OpenSCAD's own 3MF export is not used, because it crashes in this WASM build (`function signature mismatch`).
5. `npm run diagnose` shows the OpenSCAD version, the supported options and how long each export format takes.

## Development

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # tests (including a real OpenSCAD WASM render)
npm run diagnose # check the OpenSCAD WASM build
npm run build    # outputs to dist/
```

## Deploying to GitHub Pages

1. Push the repo to GitHub (branch `main`).
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. The `.github/workflows/deploy.yml` workflow tests, builds and publishes on every push to `main`. The site lives at `https://<user>.github.io/<repo>/`.

## Limitations

- The OpenSCAD WASM build ships no fonts, so the app bundles **Liberation Sans/Serif/Mono** (OpenSCAD's default font family, `public/fonts/`), downloaded only when the model uses `text()`. For any other font, select its `.ttf`/`.otf` file along with the `.scad` file (works with both `use <Font.ttf>` and `font="Name"`).
- External libraries (BOSL2, MCAD…) are not bundled: select their `.scad` files along with the main file.
- Colours are kept through OFF + Manifold; the STL fallback loses them. 2D models (no `linear_extrude`) cannot be exported.
- The first load downloads about 11 MB (the OpenSCAD wasm). After that the browser caches it.

## License

OpenSCAD and `openscad-wasm-prebuilt` are released under GPL-2.0-or-later; this app bundles them, so it is distributed under a GPL-compatible license as well.
