import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// One build for each candidate, so that their sizes can be compared: CANDIDATE=monaco|cm
const candidate = process.env["CANDIDATE"] ?? "monaco";
export default defineConfig({
  root: candidate,
  base: `/${candidate}/`,
  // The package gives its language client out only through the entry that brings every language.
  resolve: { alias: { "#monaco-lsp": new URL("node_modules/monaco-editor/esm/external/monaco-lsp-client/out/index.js", import.meta.url).pathname } },
  plugins: [react()],
  build: { outDir: `../dist/${candidate}`, emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 9999 },
});
