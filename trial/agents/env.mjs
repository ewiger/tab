import { execFileSync } from "node:child_process";

/** The environment for an agent, without what an agent running this server left in it. */
export function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT)/.test(k)));
}

/** The copy of Claude Code that the person installed, not the one an SDK brings. */
export const claude = process.env.TRIAL_CLAUDE ?? execFileSync("/bin/sh", ["-c", "command -v claude"], { env: cleanEnv() }).toString().trim();
