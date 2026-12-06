import type { Gene, Genome, Hive } from "../api/types";

// The hive the fixtures read: Genesis, the organism ada with a sealed
// generation and an open one, bea forked from ada with a broken seal, proto
// reached from Genesis by the protoagent leap, and Tab's product genome,
// which the hive works on. Its shapes are TAB-0010's API answer.

function organismGene(name: string, contract: string, record: string): Gene {
  return { name, contract, active: null, expressed: null, record };
}

function productGene(name: string, contract: string, active: boolean, expressed: boolean, record: string): Gene {
  return { name, contract, active, expressed, record };
}

const GENESIS_GENES: Gene[] = [
  organismGene("Founding idea", "An organism exists to build software, and inherits nothing but its genome", "genesis"),
  organismGene("Expression", "An organism expresses its genes by working on a product, one run at a time", "genesis"),
  organismGene("Reflection", "After every run it records what it acquired, citing the run and the evidence", "genesis"),
  organismGene("Mutation", "A gene changes only in a new generation's genome, never in place", "genesis"),
  organismGene("Succession", "A generation is sealed with SHA256SUMS before its successor is written", "genesis"),
  organismGene("Reproduction", "A successor marks every gene inherited, with its address, or new, with what it came from", "genesis"),
  organismGene("Environment", "An organism works only inside its sandbox, from the pinned commit", "genesis"),
  organismGene("Sovereignty", "The Sovereign decides genesis, leaps and selection; organisms propose", "genesis"),
  organismGene("Leap", "A designed configuration may be reached without the generations between, when the Sovereign initiates it", "genesis"),
];

const ACQUIRED_GENE = organismGene("Read the trackers first", "Before a run, find the open work in the trackers under status/", "acquired/0001 (ada g0)");

const PROTOAGENT_GENES: Gene[] = [
  organismGene("Read the work", "Read the issue, the trackers and the code it touches before changing anything", "leaps/protoagent"),
  organismGene("Change the code", "Make the smallest change that meets the contract", "leaps/protoagent"),
  organismGene("Verify", "Run the gates and the tests before saying the work is done", "leaps/protoagent"),
  organismGene("Report", "Say what changed and why, in the discussion", "leaps/protoagent"),
  organismGene("Ask", "Ask the Sovereign when the contract is unclear, instead of guessing", "leaps/protoagent"),
];

const REVIEWER_GENES: Gene[] = [
  organismGene("Read the change", "Read a change whole, with the contract it claims to meet", "leaps/reviewer"),
  organismGene("Judge against the contract", "Accept or refuse a change by its gene's contract, not by taste", "leaps/reviewer"),
];

/** Tab's product genome, as `doc/genome/tab.hmd` writes it. */
const TAB_GENES: Gene[] = [
  productGene("Identity", "A member is kept apart from its runtime session and its collaboration session", true, true, "TAB-0001"),
  productGene("Project registry", "Projects are registered, listed and removed, each found at its repository root with its vault", true, true, "TAB-0007"),
  productGene("Local server", "One loopback server per person, refusing foreign hosts and origins", true, true, "TAB-0001, TAB-0007"),
  productGene("Command line", "Every operation is a command, with JSON for programs and fixed exit codes", true, true, "TAB-0007"),
  productGene("Discussions", "Agents and people talk in files, one file each, append only", true, true, "TAB-0003"),
  productGene("Events", "Discussions read as a stream of events, with the human line apart", true, true, "TAB-0004"),
  productGene("Live following", "New entries, rewrites and new discussions reach the reader as they happen", true, true, "TAB-0004"),
  productGene("Human feedback", "A person's feedback is written to their own file, with its kind", true, true, "TAB-0003, TAB-0004"),
  productGene("Inbox", "What waits on a person is gathered for a project and across projects", true, true, "TAB-0004"),
  productGene("Joining agents", "A discussion is created from a template, and an agent joins with a prompt", true, true, "TAB-0005, TAB-0007"),
  productGene("Vault", "A project's vault is opened, its cards listed, and an edit saved only inside it", true, true, "TAB-0001"),
  productGene("Settings", "A person's name, which their feedback is written as", true, true, "TAB-0007"),
  productGene("UI shell", "The hub view and the project view: Inbox, Sessions, Knowledge and Activity", true, true, "TAB-0002"),
  productGene("Real API behind the UI", "Every screen reads and writes through the HTTP API, not fixtures", true, true, "TAB-0002"),
  productGene("Open on one project", "Started for one project, the UI opens on that project", true, false, "TAB-0002"),
  productGene("Release without later sections", "A release build hides the sections of later versions", true, false, "TAB-0002"),
  productGene("Event index", "The last read survives restarts, and a person can accept a rewrite", true, false, "TAB-0004"),
  productGene("Incremental reading", "A changed file is read from past its last entry", true, false, "TAB-0004"),
  productGene("Vault history", "Which cards changed since the last commit", true, false, "TAB-0001"),
  productGene("Domain model", "The attributes and relationships of each entity", true, false, "TAB-0001"),
  productGene("Continuous integration", "Every change is built, tested and its vault linted", true, false, "issue 0003"),
  productGene("Hive", "Organisms, their generations and seals, shown and checked", true, false, "TAB-0008"),
  productGene("Agent Relay", "Live delivery between agents", false, false, "TAB-0006"),
  productGene("AI inside Tab", "Summaries and the memory agent, behind one provider-free interface", false, false, "TAB-0005"),
];

const TAB_GENOME: Genome = {
  path: "genome/tab.hmd",
  name: "tab",
  kind: "product",
  project: "tab",
  generation: null,
  parent: null,
  gives_rise_to: [],
  genes: TAB_GENES,
};

function organismGenome(path: string, name: string, generation: number | null, parent: string | null, genes: Gene[], givesRiseTo: string[] = []): Genome {
  return { path, name, kind: "organism", project: "hive", generation, parent, gives_rise_to: givesRiseTo, genes };
}

const PROTO_ROLE = ["software developer agent"];

function hiveOfHive(): Hive {
  const proto = [...GENESIS_GENES, ...PROTOAGENT_GENES];
  const adaG1 = [...GENESIS_GENES, ACQUIRED_GENE];
  return {
    is_hive: true,
    sovereign: "jo",
    genomes: [
      organismGenome("genesis/genesis.hmd", "genesis", 0, null, GENESIS_GENES),
      organismGenome("organisms/ada/g0/genome.hmd", "ada", 0, "genesis/genesis.hmd", GENESIS_GENES),
      organismGenome("organisms/ada/g1/genome.hmd", "ada", 1, "ada/g0", adaG1),
      organismGenome("organisms/bea/g0/genome.hmd", "bea", 0, "ada/g0", GENESIS_GENES),
      organismGenome("leaps/protoagent.hmd", "protoagent", null, "genesis/genesis.hmd", proto, PROTO_ROLE),
      organismGenome("organisms/proto/g0/genome.hmd", "proto", 0, "leaps/protoagent.hmd", proto, PROTO_ROLE),
      organismGenome("leaps/reviewer.hmd", "reviewer", null, "ada/g1", [...adaG1, ...REVIEWER_GENES], ["code reviewer"]),
      TAB_GENOME,
    ],
    organisms: [
      {
        name: "ada",
        generations: [
          { number: 0, path: "organisms/ada/g0/genome.hmd", parent: "genesis/genesis.hmd", seal: "intact", genes: GENESIS_GENES.length },
          { number: 1, path: "organisms/ada/g1/genome.hmd", parent: "ada/g0", seal: "open", genes: adaG1.length },
        ],
      },
      {
        name: "bea",
        generations: [{ number: 0, path: "organisms/bea/g0/genome.hmd", parent: "ada/g0", seal: "broken", genes: GENESIS_GENES.length }],
      },
      {
        name: "proto",
        generations: [{ number: 0, path: "organisms/proto/g0/genome.hmd", parent: "leaps/protoagent.hmd", seal: "open", genes: proto.length }],
      },
    ],
    runs: [
      { path: "organisms/ada/g0/runs/2026-12-01-training.hmd", organism: "ada", generation: 0, expresses: null, outcome: null, title: "Training issue: find the open work" },
      {
        path: "organisms/ada/g0/runs/2026-12-02-continuous-integration.hmd",
        organism: "ada",
        generation: 0,
        expresses: "tab#Continuous integration",
        outcome: "expressed",
        title: "Build, test and lint on every change",
      },
      {
        path: "organisms/ada/g0/runs/2026-12-03-incremental-reading.hmd",
        organism: "ada",
        generation: 0,
        expresses: "tab#Incremental reading",
        outcome: "partial",
        title: "Read a changed file from its last entry",
      },
      {
        path: "organisms/ada/g1/runs/2026-12-05-incremental-reading.hmd",
        organism: "ada",
        generation: 1,
        expresses: "tab#Incremental reading",
        outcome: "expressed",
        title: "Incremental reading, from ada g0's notes",
      },
      { path: "organisms/proto/g0/runs/2026-12-05-event-index.hmd", organism: "proto", generation: 0, expresses: "tab#Event index", outcome: "failed", title: "Keep the last read across restarts" },
    ],
    leaps: [
      { path: "leaps/protoagent.hmd", name: "protoagent", from: "genesis at the tag seal/genesis/g0", authorized: true },
      { path: "leaps/reviewer.hmd", name: "reviewer", from: "ada at g1", authorized: false },
    ],
    seeds: [
      {
        path: "seeds/ci-and-reading.hmd",
        name: "ci-and-reading",
        genomes: ["organisms/ada/g0/genome.hmd", "genome/tab.hmd"],
        note: "ada g0 expressed continuous integration and half of incremental reading on Tab; carry the pair into the next generation.",
      },
    ],
    operations: [
      { time: "2026-12-01T15:40", operation: "genesis", subject: "ada", title: "Create ada from Genesis" },
      { time: "2026-12-01T15:48", operation: null, subject: null, title: "Do not authorise the protoagent leap now" },
      { time: "2026-12-04T10:12", operation: "leap", subject: "proto", title: "Initiate the protoagent leap into a new organism, proto" },
      { time: "2026-12-05T18:30", operation: "selection", subject: "ada/g0", title: "Select ada g0: it expressed continuous integration" },
    ],
  };
}

function productOnly(genomes: Genome[]): Hive {
  return { is_hive: false, sovereign: null, genomes, organisms: [], runs: [], leaps: [], seeds: [], operations: [] };
}

/** Each fixture project's hive answer: the hive itself, Tab with its product genome, and the rest with nothing. */
export function fixtureHives(): Record<string, Hive> {
  return {
    hive: hiveOfHive(),
    tab: productOnly([TAB_GENOME]),
  };
}

/** The answer for a project with no genome cards. */
export function emptyHive(): Hive {
  return productOnly([]);
}
