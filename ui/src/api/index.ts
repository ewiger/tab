import type { TabClient } from "./client";
import { FixtureClient } from "./fixture";
import { HttpClient } from "./http";

export type { TabClient } from "./client";
export { FixtureClient } from "./fixture";
export { HttpClient } from "./http";
export { ApiError } from "./errors";

/**
 * The client the build is configured for. `VITE_TAB_CLIENT` set to `http` or
 * `fixtures` decides. Without it, a production build (the one `tab` serves)
 * talks to the HTTP API, and the development server uses the fixtures, so the
 * prototype runs with no server.
 */
export function createClient(): TabClient {
  const choice = import.meta.env.VITE_TAB_CLIENT;
  if (choice === "http") return new HttpClient();
  if (choice === "fixtures") return new FixtureClient();
  return import.meta.env.PROD ? new HttpClient() : new FixtureClient();
}
