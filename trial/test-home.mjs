// Imported first by a test: a folder of its own, so that nothing is shared with a server in use.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
export const home = (process.env.TRIAL_RUN = mkdtempSync(tmpdir() + "/tab-trial-"));
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
