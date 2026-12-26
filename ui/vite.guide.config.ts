import { mergeConfig } from "vite";
import base from "./vite.config";

// Serves the built prototype on 7450, over an instance of `tab` of its own on
// 7451, the orchestrator's server on 7452, and Tab's voice and hearing on Unix sockets.
// Anything but a read of a project is refused here, before it reaches `tab`, so
// the prototype cannot change a project.

declare const process: { env: Record<string, string | undefined> };
const { env } = process;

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

const api = { ...(base.server?.proxy?.["/api"] as object), target: `http://127.0.0.1:${env.GUIDE_TAB_PORT ?? "7451"}` };

const voiceAt = env.GUIDE_VOICE ?? "http://127.0.0.1:7453";
const voice = voiceAt.startsWith("/") ? { protocol: "http:", host: "tab-voice", port: 80, socketPath: voiceAt } : voiceAt;
const hearing = {
  target: { protocol: "http:", host: "tab-hearing", port: 80, socketPath: env.GUIDE_HEARING ?? "" },
  changeOrigin: true,
  ws: true,
};
const session = {
  target: `http://127.0.0.1:${env.GUIDE_SESSION_PORT ?? "7452"}`,
  changeOrigin: true,
  ws: true,
  rewrite: (path: string) => path.replace(/^\/session/, ""),
};

export default mergeConfig(base, {
  plugins: [
    {
      name: "read-only",
      configurePreviewServer(server: { middlewares: { use(handler: typeof readOnly): unknown } }) {
        server.middlewares.use(readOnly);
      },
    },
  ],
  preview: {
    host: "127.0.0.1",
    port: Number(env.GUIDE_PORT ?? "7450"),
    strictPort: true,
    // Pages of other ports of this machine may read nothing here, the token least of all.
    cors: false,
    proxy: { "/api": api, "/session/": session, "/hearing/": hearing, "/speech/": { target: voice, changeOrigin: true } },
  },
});
