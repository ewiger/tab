import { defineConfig } from "vitest/config";
import type { ProxyOptions as Forward } from "vite";
import react from "@vitejs/plugin-react";

declare const process: { env: Record<string, string | undefined> };

// What workplace.sh runs beside `tab`: the orchestrator's server on a port, and
// Tab's voice and hearing on sockets. Without them the page says that they do
// not answer, and everything else works.
const run = `${process.env.TAB_CONFIG_DIR ?? `${process.env.HOME ?? ""}/.tab`}/run`;
const socket = (name: string) => ({ protocol: "http:", host: `tab-${name}`, port: 80, socketPath: `${run}/${name}.sock` });

// The dev server forwards /api to the `tab` binary on its default address.
// The server refuses a Host header that is not its own, so the proxy rewrites it.
//
// Node holds a response's headers until its first byte of body, and the
// server's event streams send nothing until there is news (or the
// keep-alive, fifteen seconds on), so behind the proxy a stream would not
// open until then. The headers of a stream are flushed at once instead, and
// the browser's side is closed when the server's side drops.
/** What is used of the server's response (Node's `IncomingMessage`; the UI has no Node types). */
interface ServerSide {
  headers: Record<string, string | string[] | undefined>;
  on(event: "close", listener: () => void): unknown;
}

/** What is used of the response to the browser (Node's `ServerResponse`). */
interface BrowserSide {
  headersSent: boolean;
  writableEnded: boolean;
  flushHeaders(): void;
  destroy(): void;
}

interface ProxyEvents {
  on(event: "proxyRes", listener: (proxyRes: ServerSide, req: unknown, res: BrowserSide) => void): unknown;
}

// Another copy of Tab may run beside this one, on ports of its own.
const api = process.env.TAB_API ?? "http://127.0.0.1:7340";
const code = process.env.TAB_CODE ?? "http://127.0.0.1:7343";

const proxy: Record<string, Forward> = {
  "/code/": { target: code, changeOrigin: true, ws: true, rewrite: (path) => path.replace(/^\/code/, "") },
  "/session/": { target: "http://127.0.0.1:7342", changeOrigin: true, ws: true, rewrite: (path) => path.replace(/^\/session/, "") },
  "/hearing/": { target: socket("hearing"), changeOrigin: true, ws: true },
  "/speech/": { target: socket("voice"), changeOrigin: true },
  "/api": {
    target: api,
    changeOrigin: true,
    configure: (proxy) => {
      // The proxy is an EventEmitter, whose type comes from Node's types.
      const events = proxy as unknown as ProxyEvents;
      events.on("proxyRes", (proxyRes, _req, res) => {
        if (!String(proxyRes.headers["content-type"] ?? "").startsWith("text/event-stream")) return;
        // After the proxy has copied the status and the headers.
        queueMicrotask(() => {
          if (!res.headersSent) res.flushHeaders();
        });
        // When the server goes away mid-stream the proxy would keep the
        // browser's side open, and the UI would never know to reconnect.
        proxyRes.on("close", () => {
          if (!res.writableEnded) res.destroy();
        });
      });
    },
  },
};

export default defineConfig({
  plugins: [react()],
  // Pages of other ports of this machine may read nothing here, the orchestrator's token least of all.
  server: { cors: false, proxy },
  preview: { cors: false, proxy },
  // The code editor is VS Code's. It is loaded when it is first opened, and its workers are modules.
  worker: { format: "es" },
  build: { target: "es2022", assetsInlineLimit: 0, chunkSizeWarningLimit: 12000 },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
  },
});
