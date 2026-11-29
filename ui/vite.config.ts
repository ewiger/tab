import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dev server forwards /api to the `tab` binary on its default address.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:7340",
    },
  },
});
