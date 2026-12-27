import { useState, type FormEvent } from "react";
import { errorMessage } from "../api/errors";
import type { Genome, GenomeKind, Hive as HiveData, Leap, Operation, Run, Seal } from "../api/types";
import { useApp, useAsync } from "../lib/app";
import { when } from "../lib/format";
import {
  genomeKey,
  genomeLabel,
  isOpenWork,
  lineage,
  parentPath,
  resolveParent,
  runsOf,
  unmatchedRuns,
  type Descent,
  type LineageNode,
} from "../lib/hive";
import { HIVE_TABS, hrefFor, type HiveTab } from "../lib/router";
import { Workspace } from "../shell/ContextPanel";
import { Failed, Loading } from "./common";

const TAB_LABEL: Record<HiveTab, string> = {
  population: "Population",
  genomes: "Genomes",
  interactions: "Interactions",
  leaps: "Leaps and decisions",
  seeds: "Seeds",
};

const SEAL_TITLE: Record<Seal, string> = {
  open: "Not sealed: the generation can still change",
  intact: "Sealed, and every file matches its hash",
  broken: "Sealed, and a file does not match its hash",
};

function SealBadge({ seal }: { seal: Seal }) {
  return (
    <span className={`seal seal--${seal}`} title={SEAL_TITLE[seal]}>
      {seal}
    </span>
  );
}

function RoleChips({ roles }: { roles: string[] }) {
  if (roles.length === 0) return null;
  return (
    <ul className="role-chips" aria-label="Gives rise to">
      {roles.map((r) => (
        <li key={r} className="role-chip">
          {r}
        </li>
      ))}
    </ul>
  );
}

/** What a genome path names, for a reader: its label when it is a genome of the answer. */
function labelOfPath(path: string, genomes: readonly Genome[]): string {
  const g = genomes.find((x) => x.path === path);
  return g === undefined ? path : genomeLabel(g);
}

// Population

const DESCENT: Record<Descent, string | null> = {
  origin: null,
  generation: "next generation",
  fork: "fork",
  "leap-design": "leap design",
  "by-leap": "by leap",
  derived: "derived",
};

/** The lineage as nested lists: each genome, how it came from its parent, and what came from it. */
function LineageTree({ nodes, hive, level, parentLabel = null }: { nodes: LineageNode[]; hive: HiveData; level: number; parentLabel?: string | null }) {
  return (
    <ul className={level === 0 ? "lineage" : "lineage__children"} aria-label={level === 0 ? "Lineage" : `Descendants of ${parentLabel ?? ""}`}>
      {nodes.map((n) => {
        const generation = hive.organisms.flatMap((o) => o.generations).find((g) => g.path === n.genome.path);
        const leap = hive.leaps.find((l) => l.path === n.genome.path);
        const descent = DESCENT[n.descent];
        return (
          <li key={genomeKey(n.genome)}>
            <span className={`lineage__node lineage__node--${n.descent}`}>
              <strong>{genomeLabel(n.genome)}</strong>
              {descent !== null && <span className="tag">{descent}</span>}
              {generation !== undefined && <SealBadge seal={generation.seal} />}
              {leap !== undefined && <span className={`authorised${leap.authorized ? " is-yes" : ""}`}>{leap.authorized ? "authorised" : "not authorised"}</span>}
              <span className="muted small">{n.genome.genes.length} genes</span>
              {n.unresolved !== null && <span className="muted small">from {n.unresolved}, not found</span>}
            </span>
            {n.children.length > 0 && <LineageTree nodes={n.children} hive={hive} level={level + 1} parentLabel={genomeLabel(n.genome)} />}
          </li>
        );
      })}
    </ul>
  );
}

function Population({ hive }: { hive: HiveData }) {
  const tree = lineage(hive);
  const genomes = hive.genomes;
  return (
    <>
      <section className="hive-section" aria-labelledby="hive-organisms">
        <h2 id="hive-organisms" className="section-title">
          Organisms <span className="section-title__count muted">{hive.organisms.length}</span>
        </h2>
        {hive.organisms.length === 0 ? (
          <p className="muted">No organisms yet: no folder under organisms/ holds a generation.</p>
        ) : (
          <ul className="organisms">
            {hive.organisms.map((o) => (
              <li key={o.name} className="organism" aria-label={`Organism ${o.name}`}>
                <h3 className="organism__name">{o.name}</h3>
                <ol className="generations" aria-label={`Generations of ${o.name}`}>
                  {o.generations.map((g) => {
                    const from = g.parent === null ? null : labelOfPath(parentPath(g.parent), genomes);
                    return (
                      <li key={g.number} className="generation">
                        <span className="generation__number">g{g.number}</span>
                        <SealBadge seal={g.seal} />
                        <span className="muted small">{g.genes} genes</span>
                        {from !== null && <span className="muted small">from {from}</span>}
                      </li>
                    );
                  })}
                </ol>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="hive-section" aria-labelledby="hive-lineage">
        <h2 id="hive-lineage" className="section-title">
          Lineage
        </h2>
        {tree.length === 0 ? <p className="muted">No organism genomes to draw.</p> : <LineageTree nodes={tree} hive={hive} level={0} />}
      </section>
    </>
  );
}

// Genomes

type KindFilter = "all" | GenomeKind;

function GenomeCard({ genome, project, genomes }: { genome: Genome; project: string; genomes: readonly Genome[] }) {
  const product = genome.kind === "product";
  const hasState = genome.genes.some((g) => g.active !== null || g.expressed !== null);
  const parent = resolveParent(genome.parent, genome.project, genomes);
  const active = genome.genes.filter((g) => g.active === true).length;
  const expressed = genome.genes.filter((g) => g.expressed === true).length;
  const open = genome.genes.filter((g) => isOpenWork(genome, g)).length;
  const yesNo = (v: boolean | null) => (v === null ? "—" : v ? "yes" : "no");

  return (
    <article className="genome" aria-label={`Genome ${genomeLabel(genome)}`}>
      <header className="genome__head">
        <h3 className="genome__name">{genomeLabel(genome)}</h3>
        <span className={`tag genome__kind genome__kind--${genome.kind}`}>{genome.kind}</span>
        <span className="muted small">
          {genome.project !== project && <>{genome.project} · </>}
          <code>{genome.path}</code>
        </span>
      </header>
      <p className="genome__meta muted small">
        {genome.genes.length} genes
        {product && (
          <>
            {" "}
            · {active} active · {expressed} expressed · <span className={open > 0 ? "genome__open" : undefined}>{open} open work</span>
          </>
        )}
        {genome.parent !== null && <> · from {parent === null ? genome.parent : genomeLabel(parent)}</>}
      </p>
      <RoleChips roles={genome.gives_rise_to} />
      {genome.genes.length === 0 ? (
        <p className="muted small">No gene table: the body has no table with a Gene column.</p>
      ) : (
        <table className="genes">
          <thead>
            <tr>
              <th scope="col">Gene</th>
              <th scope="col">Contract</th>
              {hasState && <th scope="col">Active</th>}
              {hasState && <th scope="col">Expressed</th>}
              <th scope="col">Record</th>
            </tr>
          </thead>
          <tbody>
            {genome.genes.map((g) => {
              const work = isOpenWork(genome, g);
              return (
                <tr key={g.name} className={`${work ? "is-open-work" : ""}${g.active === false ? " is-inactive" : ""}`}>
                  <th scope="row">
                    {g.name}
                    {work && <span className="open-work">open work</span>}
                  </th>
                  <td>{g.contract}</td>
                  {hasState && <td className={`gene-state gene-state--${yesNo(g.active)}`}>{yesNo(g.active)}</td>}
                  {hasState && <td className={`gene-state gene-state--${yesNo(g.expressed)}`}>{yesNo(g.expressed)}</td>}
                  <td className="muted">{g.record}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </article>
  );
}

export function Genomes({ hive, project }: { hive: HiveData; project: string }) {
  const [kind, setKind] = useState<KindFilter>("all");
  const shown = hive.genomes.filter((g) => kind === "all" || g.kind === kind);
  if (hive.genomes.length === 0) {
    return <p className="muted">No genome cards: no card's frontmatter has a genome: mapping, so there is nothing to show.</p>;
  }
  return (
    <>
      <div className="hive__filters">
        <label className="filter">
          <span className="muted">kind</span>
          <select aria-label="Genome kind" value={kind} onChange={(e) => setKind(e.target.value === "organism" || e.target.value === "runtime" || e.target.value === "product" ? e.target.value : "all")}>
            <option value="all">all</option>
            <option value="organism">organism</option>
            <option value="runtime">runtime</option>
            <option value="product">product</option>
          </select>
        </label>
      </div>
      {shown.length === 0 && <p className="muted">No {kind} genomes.</p>}
      {shown.map((g) => (
        <GenomeCard key={genomeKey(g)} genome={g} project={project} genomes={hive.genomes} />
      ))}
    </>
  );
}

// Interactions

function Outcome({ runs }: { runs: Run[] }) {
  const last = runs[runs.length - 1];
  if (last === undefined) return <span className="muted" aria-label="no run">·</span>;
  const outcome = last.outcome ?? "run";
  return (
    <span className={`outcome outcome--${outcome}`} title={runs.map((r) => `${r.title} (${r.outcome ?? "no outcome"})`).join("\n")}>
      {outcome}
      {runs.length > 1 && <span className="outcome__count"> ×{runs.length}</span>}
    </span>
  );
}

function Interactions({ hive }: { hive: HiveData }) {
  const products = hive.genomes.filter((g) => g.kind === "product");
  const columns = hive.organisms.flatMap((o) => o.generations.map((g) => ({ organism: o.name, number: g.number })));
  const loose = unmatchedRuns(hive);

  if (columns.length === 0) return <p className="muted">No organism has a generation yet, so nothing has met a product gene.</p>;
  if (products.length === 0) return <p className="muted">No product genome: there are no product genes for organisms to express.</p>;

  return (
    <>
      <p className="muted small">Which organism, in which generation, expressed which product gene, and with what outcome. The latest run decides a cell.</p>
      <div className="matrix-wrap">
        <table className="matrix" aria-label="Interactions">
          <thead>
            <tr>
              <th scope="col">Product gene</th>
              {columns.map((c) => (
                <th key={`${c.organism}/${c.number}`} scope="col">
                  {c.organism} g{c.number}
                </th>
              ))}
            </tr>
          </thead>
          {products.map((p) => (
            <tbody key={genomeKey(p)}>
              {products.length > 1 && (
                <tr className="matrix__group">
                  <th scope="rowgroup" colSpan={columns.length + 1}>
                    {p.name}
                  </th>
                </tr>
              )}
              {p.genes.map((gene) => (
                <tr key={gene.name} className={gene.active === false ? "is-inactive" : undefined}>
                  <th scope="row">
                    {gene.name}
                    {isOpenWork(p, gene) && <span className="open-work">open work</span>}
                  </th>
                  {columns.map((c) => (
                    <td key={`${c.organism}/${c.number}`}>
                      <Outcome runs={runsOf(hive.runs, c.organism, c.number, p, gene)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      {loose.length > 0 && (
        <section className="hive-section" aria-labelledby="hive-loose-runs">
          <h2 id="hive-loose-runs" className="section-title">
            Runs that name no product gene
          </h2>
          <ul className="runs">
            {loose.map((r) => (
              <li key={r.path}>
                <span className="runs__who">
                  {r.organism} g{r.generation}
                </span>{" "}
                {r.title} {r.expresses !== null && <span className="muted small">expresses {r.expresses}</span>}
                <span className="muted small"> {r.path}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// Leaps and decisions

function LeapCard({ leap, hive }: { leap: Leap; hive: HiveData }) {
  const genome = hive.genomes.find((g) => g.path === leap.path) ?? null;
  const reached = hive.organisms.flatMap((o) =>
    o.generations.filter((g) => g.parent !== null && parentPath(g.parent) === leap.path).map((g) => `${o.name} g${g.number}`),
  );
  return (
    <li className="leap" aria-label={`Leap ${leap.name}`}>
      <header className="leap__head">
        <h3 className="leap__name">{leap.name}</h3>
        <span className={`authorised${leap.authorized ? " is-yes" : ""}`}>{leap.authorized ? "authorised" : "not authorised"}</span>
      </header>
      <p className="small">
        <span className="muted">from</span> {leap.from}
      </p>
      {genome !== null && (
        <>
          <RoleChips roles={genome.gives_rise_to} />
          <p className="muted small">{genome.genes.length} genes in its design</p>
        </>
      )}
      {reached.length > 0 && <p className="small">Reached by {reached.join(", ")}</p>}
      <p className="muted small">
        <code>{leap.path}</code>
      </p>
    </li>
  );
}

function OperationRow({ op }: { op: Operation }) {
  return (
    <li className="operation">
      <span className="operation__time muted">{when(op.time, null)}</span>
      <span className={`kind ${op.operation === null ? "kind--note" : "kind--decision"}`}>{op.operation ?? "decision"}</span>
      <span className="operation__title">{op.title}</span>
      {op.subject !== null && <span className="muted small">{op.subject}</span>}
    </li>
  );
}

function Leaps({ hive }: { hive: HiveData }) {
  const operations = [...hive.operations].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  return (
    <>
      <section className="hive-section" aria-labelledby="hive-leaps">
        <h2 id="hive-leaps" className="section-title">
          Leaps <span className="section-title__count muted">{hive.leaps.length}</span>
        </h2>
        {hive.leaps.length === 0 ? (
          <p className="muted">No leap designs: no card has a leap: mapping.</p>
        ) : (
          <ul className="leaps">
            {hive.leaps.map((l) => (
              <LeapCard key={l.path} leap={l} hive={hive} />
            ))}
          </ul>
        )}
      </section>
      <section className="hive-section" aria-labelledby="hive-operations">
        <h2 id="hive-operations" className="section-title">
          The Sovereign's operations
          {hive.sovereign !== null && <span className="muted small"> · {hive.sovereign}</span>}
        </h2>
        {operations.length === 0 ? (
          <p className="muted">No decisions in the Sovereign's feedback file.</p>
        ) : (
          <ol className="operations" aria-label="Operations">
            {operations.map((op, i) => (
              <OperationRow key={`${op.time}/${i}`} op={op} />
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

// Seeds

function NewSeed({ project, genomes }: { project: string; genomes: readonly Genome[] }) {
  const { client, changed } = useApp();
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [written, setWritten] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const ready = name.trim() !== "" && chosen.size > 0 && !saving;

  const toggle = (path: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setSaving(true);
    setError(null);
    setWritten(null);
    try {
      const seed = await client.createSeed(project, {
        name: name.trim(),
        genomes: genomes.filter((g) => chosen.has(g.path)).map((g) => g.path),
        note: note.trim(),
      });
      setWritten(seed.path);
      setName("");
      setChosen(new Set());
      setNote("");
      changed();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const groups: { kind: GenomeKind; label: string }[] = [
    { kind: "organism", label: "Organism genomes" },
    { kind: "runtime", label: "Runtime genomes" },
    { kind: "product", label: "Product genomes" },
  ];

  return (
    <form className="new-session new-seed" onSubmit={submit} aria-label="Assemble a seed">
      <h2 className="section-title">Assemble a seed</h2>
      <label className="form-row">
        <span className="field__label">Name</span>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="ci-and-reading" aria-describedby="new-seed-name" />
        <span id="new-seed-name" className="muted small">
          A slug: the seed is written at <code>seeds/{name.trim() === "" ? "<name>" : name.trim()}.hmd</code>, and nothing else.
        </span>
      </label>
      <fieldset className="form-row new-seed__genomes">
        <legend className="field__label">Genomes</legend>
        {groups.map(({ kind, label }) => {
          const mine = genomes.filter((g) => g.kind === kind);
          if (mine.length === 0) return null;
          return (
            <div key={kind} className="new-seed__group">
              <span className="muted small">{label}</span>
              {mine.map((g) => (
                <label key={genomeKey(g)} className="new-seed__choice">
                  <input type="checkbox" checked={chosen.has(g.path)} onChange={() => toggle(g.path)} /> {genomeLabel(g)}{" "}
                  <span className="muted small">{g.path}</span>
                </label>
              ))}
            </div>
          );
        })}
      </fieldset>
      <label className="form-row">
        <span className="field__label">Note</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Why these genomes belong together." />
      </label>
      <div className="form-actions">
        <button type="submit" className="button button--primary" disabled={!ready}>
          Assemble
        </button>
        {written !== null && (
          <span className="muted small" role="status">
            Wrote <code>{written}</code>.
          </span>
        )}
        {error !== null && (
          <span className="form-error" role="alert">
            {error}
          </span>
        )}
      </div>
    </form>
  );
}

function Seeds({ hive, project }: { hive: HiveData; project: string }) {
  return (
    <>
      <section className="hive-section" aria-labelledby="hive-seeds">
        <h2 id="hive-seeds" className="section-title">
          Seeds <span className="section-title__count muted">{hive.seeds.length}</span>
        </h2>
        {hive.seeds.length === 0 ? (
          <p className="muted">No seeds yet: nothing under seeds/.</p>
        ) : (
          <ul className="seeds" aria-label="Seeds">
            {hive.seeds.map((s) => (
              <li key={s.path} className="seed">
                <h3 className="seed__name">{s.name}</h3>
                {s.note !== "" && <p className="seed__note">{s.note}</p>}
                <ul className="role-chips" aria-label={`Genomes of ${s.name}`}>
                  {s.genomes.map((path) => (
                    <li key={path} className="genome-chip" title={path}>
                      {labelOfPath(path, hive.genomes)}
                    </li>
                  ))}
                </ul>
                <p className="muted small">
                  <code>{s.path}</code>
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <NewSeed project={project} genomes={hive.genomes} />
    </>
  );
}

// The section

function intro(hive: HiveData): string {
  const organisms = hive.organisms.length;
  const genomes = hive.genomes.length;
  const sovereign = hive.sovereign === null ? "" : `, under the Sovereign ${hive.sovereign}`;
  return `${organisms} ${organisms === 1 ? "organism" : "organisms"} and ${genomes} ${genomes === 1 ? "genome" : "genomes"}${sovereign}.`;
}

/** The project read as biology: who builds, what is built, and how they meet. */
export function Hive({ project, tab }: { project: string; tab: HiveTab | null }) {
  const hive = useAsync((c) => c.hive(project), [project]);

  if (hive.state === "loading") return <Workspace title="Hive"><Loading /></Workspace>;
  if (hive.state === "error") return <Workspace title="Hive"><Failed error={hive.error} /></Workspace>;

  const h = hive.value;
  const tabs: readonly HiveTab[] = h.is_hive ? HIVE_TABS : ["genomes"];
  const current: HiveTab = tab !== null && tabs.includes(tab) ? tab : (tabs[0] ?? "genomes");

  return (
    <Workspace title="Hive">
      <div className="screen hive">
        <header className="screen__head">
          <h1>Hive</h1>
          {h.is_hive ? (
            <p className="muted">{intro(h)}</p>
          ) : (
            <p className="muted" role="note">
              This project is not a hive, so Hive shows its genomes only: its vault has no hive/index.hmd and no organisms/.
            </p>
          )}
        </header>
        <div className="hive__bar">
          <nav className="tabs" aria-label="Hive views">
            {tabs.map((t) => (
              <a
                key={t}
                className={`tabs__tab${t === current ? " is-current" : ""}`}
                href={hrefFor({ screen: "hive", project, tab: t })}
                aria-current={t === current ? "page" : undefined}
              >
                {TAB_LABEL[t]}
              </a>
            ))}
          </nav>
        </div>
        <div className="hive__body">
          {current === "population" && <Population hive={h} />}
          {current === "genomes" && <Genomes hive={h} project={project} />}
          {current === "interactions" && <Interactions hive={h} />}
          {current === "leaps" && <Leaps hive={h} />}
          {current === "seeds" && <Seeds hive={h} project={project} />}
        </div>
      </div>
    </Workspace>
  );
}
