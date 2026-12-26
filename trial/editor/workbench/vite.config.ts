import { defineConfig } from "vite";
export default defineConfig({
  base: "/workbench/", worker: { format: "es" },
  build: { outDir: "../dist/workbench", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 99999, assetsInlineLimit: 0 },
  resolve: { dedupe: ["vscode"] },
});
