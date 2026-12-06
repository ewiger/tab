import type { Gene, Genome, Hive, Run } from "../api/types";

// What the Hive section derives from the API's answer: names for genomes,
// the lineage tree, and which runs meet which product gene. Nothing here is
// read from anywhere but the answer.

const GENERATION_PATH = /^organisms\/([^/]+)\/g(\d+)\/genome\.hmd$/;
const GENERATION_REF = /^([^/]+)\/g(\d+)$/;

/** A genome's identity across projects: a hive also reads the product genomes of the projects it works on. */
export function genomeKey(genome: Genome): string {
  return `${genome.project}:${genome.path}`;
}

/** The organism and generation a genome card is the genome of, when it sits at `organisms/<name>/g<N>/genome.hmd`. */
export function generationOf(path: string): { organism: string; number: number } | null {
  const m = GENERATION_PATH.exec(path);
  if (m === null) return null;
  return { organism: m[1] ?? "", number: Number(m[2]) };
}

/** The path a `parent` names: `<organism>/g<N>` is that generation's `genome.hmd`, anything else a card path. */
export function parentPath(parent: string): string {
  const m = GENERATION_REF.exec(parent);
  return m === null ? parent : `organisms/${m[1] ?? ""}/g${m[2] ?? ""}/genome.hmd`;
}

/** `ada g1` for a generation, `genesis g0` for a genome with a generation, its name otherwise. */
export function genomeLabel(genome: Genome): string {
  const g = generationOf(genome.path);
  if (g !== null) return `${g.organism} g${g.number}`;
  return genome.generation === null ? genome.name : `${genome.name} g${genome.generation}`;
}

/** The genome a `parent` names among a project's genomes, or null. */
export function resolveParent(parent: string | null, project: string, genomes: readonly Genome[]): Genome | null {
  if (parent === null) return null;
  const path = parentPath(parent);
  return genomes.find((g) => g.project === project && g.path === path) ?? null;
}

/** How a genome came from its parent. */
export type Descent = "origin" | "generation" | "fork" | "leap-design" | "by-leap" | "derived";

export interface LineageNode {
  genome: Genome;
  descent: Descent;
  /** The parent as written, when it names a genome that is not in the answer. */
  unresolved: string | null;
  children: LineageNode[];
}

/** The organism genomes as a forest, from Genesis through generations, forks and leaps. */
export function lineage(hive: Hive): LineageNode[] {
  const organismGenomes = hive.genomes.filter((g) => g.kind === "organism");
  const leapPaths = new Set(hive.leaps.map((l) => l.path));
  const parentOf = new Map<string, Genome | null>(
    organismGenomes.map((g) => [genomeKey(g), resolveParent(g.parent, g.project, organismGenomes)]),
  );

  const descent = (g: Genome, parent: Genome | null): Descent => {
    if (parent === null) return "origin";
    if (leapPaths.has(g.path)) return "leap-design";
    if (leapPaths.has(parent.path)) return "by-leap";
    const mine = generationOf(g.path);
    const theirs = generationOf(parent.path);
    if (mine !== null && theirs !== null) return mine.organism === theirs.organism ? "generation" : "fork";
    return "derived";
  };

  const seen = new Set<string>();
  const build = (g: Genome): LineageNode => {
    seen.add(genomeKey(g));
    const parent = parentOf.get(genomeKey(g)) ?? null;
    const children = organismGenomes.filter((c) => !seen.has(genomeKey(c)) && parentOf.get(genomeKey(c)) === g).map(build);
    return { genome: g, descent: descent(g, parent), unresolved: parent === null ? g.parent : null, children };
  };
  const roots = organismGenomes.filter((g) => (parentOf.get(genomeKey(g)) ?? null) === null).map(build);
  // A cycle of parents has no root; show what is left of it at the top rather than lose it.
  for (const g of organismGenomes) if (!seen.has(genomeKey(g))) roots.push(build(g));
  return roots;
}

/** A product gene that is active and not expressed: work for whoever builds the product. */
export function isOpenWork(genome: Genome, gene: Gene): boolean {
  return genome.kind === "product" && gene.active === true && gene.expressed !== true;
}

/** The runs of one organism generation that express one product gene, as `<genome>#<gene>`. */
export function runsOf(runs: readonly Run[], organism: string, generation: number, genome: Genome, gene: Gene): Run[] {
  const target = `${genome.name}#${gene.name}`;
  return runs.filter((r) => r.organism === organism && r.generation === generation && r.expresses === target);
}

/** The runs that name no gene of any product genome in the answer. */
export function unmatchedRuns(hive: Hive): Run[] {
  const genes = new Set(hive.genomes.filter((g) => g.kind === "product").flatMap((g) => g.genes.map((x) => `${g.name}#${x.name}`)));
  return hive.runs.filter((r) => r.expresses === null || !genes.has(r.expresses));
}
