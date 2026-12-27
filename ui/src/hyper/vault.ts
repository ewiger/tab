import type { DocumentIR, Workspace } from "@hypermarkdown/core";
import type { VaultSources } from "../api/types";
import { useAsync, type Async } from "../lib/app";

type Core = typeof import("./core");

/** A project's vault, read into the page: every card, and where each reference leads. */
export interface OpenVault {
  core: Core;
  workspace: Workspace;
}

export async function openVault(sources: VaultSources): Promise<OpenVault> {
  const core = await import("./core");
  const files = Object.fromEntries(sources.cards.map((c) => [c.path, c.source]));
  const config = { autodiscovery: sources.autodiscovery, mode: sources.mode, source: null };
  return { core, workspace: await core.Workspace.load(core.MemoryHost.from(files), config) };
}

/** The project's vault, read again after every write. */
export function useVault(project: string): Async<OpenVault> {
  return useAsync(async (c) => openVault(await c.sources(project)), [project]);
}

/** Renders the card at `path` with the text it has now, which may be newer than the vault's. */
export function renderCard({ core, workspace }: OpenVault, path: string, source: string): DocumentIR | null {
  if (workspace.documents.get(path)?.text !== source) workspace.addDocument(path, core.parse(path, source));
  return new core.Renderer(workspace).render(path);
}

/** A heading as a Markdown link names it: `what-is-a-card`. */
function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

/** The line of a card that a fragment names: `^id` for a block, and else a heading. */
export function lineOf({ core, workspace }: OpenVault, path: string, fragment: string): number | null {
  const card = workspace.documents.get(path);
  if (card === undefined) return null;
  if (fragment.startsWith("^")) return card.anchors.find((a) => a.blockId === fragment.slice(1))?.span.line ?? null;
  const key = core.headingKey(fragment);
  const heading = card.headings.find((h) => h.key === key) ?? card.headings.find((h) => slug(h.text) === fragment.toLowerCase());
  return heading?.span.line ?? null;
}
