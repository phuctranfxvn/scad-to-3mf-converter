import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset paths, so the site works under https://<user>.github.io/<repo>/
  base: "./",
  worker: { format: "es" },
  build: {
    target: "es2022",
    // The OpenSCAD wasm is embedded in one ~11 MB chunk.
    chunkSizeWarningLimit: 16000,
  },
});
