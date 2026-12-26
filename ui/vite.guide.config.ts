import { mergeConfig } from "vite";
import base from "./vite.config";

// Serves the built prototype on 7450, over an instance of `tab` of its own on
// 7451 and Tab's voice on 7452. Anything but a read is refused here, before it reaches that instance,
// so the prototype cannot change a project.

interface Request {
  url?: string;
  method?: string;
}

interface Response {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body: string): void;
}

const REFUSED = JSON.stringify({ error: "This is a prototype: it reads your project and writes nothing to it." });

function readOnly(req: unknown, res: unknown, next: () => void): void {
  const { url = "", method = "GET" } = req as Request;
  if (!url.startsWith("/api") || method === "GET" || method === "HEAD") return next();
  const response = res as Response;
  response.statusCode = 403;
  response.setHeader("Content-Type", "application/json");
  response.end(REFUSED);
}

const api = { ...(base.server?.proxy?.["/api"] as object), target: "http://127.0.0.1:7451" };

export default mergeConfig(base, {
  plugins: [
    {
      name: "read-only",
      configurePreviewServer(server: { middlewares: { use(handler: typeof readOnly): unknown } }) {
        server.middlewares.use(readOnly);
      },
    },
  ],
  preview: { host: "127.0.0.1", port: 7450, strictPort: true, proxy: { "/api": api, "/speech/": { target: "http://127.0.0.1:7452", changeOrigin: true } } },
});
