import type { TabClient } from "./client";
import { FixtureClient } from "./fixture";
import { HttpClient } from "./http";

export type { TabClient } from "./client";
export { FixtureClient } from "./fixture";
export { HttpClient } from "./http";
export { ApiError } from "./errors";

/**
 * The client the build is configured for: the HTTP API when
 * `VITE_TAB_CLIENT=http`, the in-memory fixtures otherwise.
 */
export function createClient(): TabClient {
  return import.meta.env.VITE_TAB_CLIENT === "http" ? new HttpClient() : new FixtureClient();
}
