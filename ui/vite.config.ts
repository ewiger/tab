import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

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

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:7340",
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
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
  },
});
