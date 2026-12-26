import { defineConfig } from "vite";
export default defineConfig({
  root: import.meta.dirname, base: "/parts/", worker: { format: "es" },
  build: { outDir: "../../dist/parts", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 99999, assetsInlineLimit: 0 },
});
