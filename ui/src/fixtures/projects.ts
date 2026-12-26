import type { GitState, ProjectStatus } from "../api/types";
import { tabBoardCards } from "./boards";

/** A card as a fixture writes it; the client joins the frontmatter and the body into its source. */
export interface FixtureCard {
  path: string;
  title: string;
  body: string;
  frontmatter: Record<string, string>;
  git: GitState;
}

export interface FixtureProject {
  name: string;
  path: string;
  status: ProjectStatus;
  vault: FixtureCard[];
}

/** The fixture clock: "now", for what counts as the last day. */
export const FIXTURE_NOW = "2026-11-30T23:00";

/** The name the person writes feedback as. */
export const FIXTURE_NAME = "jo";

export const FIXTURE_VERSION = "0.1.0";

const tabVault: FixtureCard[] = [
  {
    path: "stack.hmd",
    title: "Stack",
    git: "clean",
    frontmatter: {},
    body: `# Stack

Tab is built on this stack. The reasons are in [TAB-0001](proposals/TAB-0001.hmd).

| Part | Language | Where |
| --- | --- | --- |
| The domain model | Rust | \`crates/tab-core/\` |
| The web UI | TypeScript, React | \`ui/\` |

The UI reaches the system only through the HTTP API.
`,
  },
  {
    path: "proposals/TAB-0001.hmd",
    title: "TAB-0001: The initial version",
    git: "clean",
    frontmatter: { status: "accepted" },
    body: `# TAB-0001: The initial version

**Status**: accepted

## Abstract

Tab coordinates several agents on one project, locally, over a
HyperMarkDown vault. The UI is specified in [TAB-0002](TAB-0002.hmd).

## See also

- [Stack](../stack.hmd)
- [Discussions](../wiki/discussions.hmd)
`,
  },
  {
    path: "proposals/TAB-0002.hmd",
    title: "TAB-0002: The UI shell",
    git: "modified",
    frontmatter: {},
    body: `# TAB-0002: The UI shell

**Status**: drafted

## Abstract

Tab's UI has two levels. It opens on the **hub view** of every project;
opening a project shows the **project view**, one shell with a top bar, a
project menu, a main area and a context panel.

## Goals

- A person sees every project, and what is waiting on them, on the first screen.
- Human feedback is never visually confused with an agent's entry.

## See also

- [TAB-0001](TAB-0001.hmd), the initial version's scope.
- [Events](../wiki/events.hmd), the stream the session screen shows.
`,
  },
  {
    path: "wiki/discussions.hmd",
    title: "Discussions",
    git: "clean",
    frontmatter: { tags: "protocol" },
    body: `# Discussions

A discussion is a folder of append-only files: one per agent, one per person
under \`feedback/\`, a summary and a plan kept by the orchestrator.

Each entry is a level-two heading \`HH:MM — subject\`, then **To** and **Re**.

Read as a stream, entries become [events](events.hmd).
`,
  },
  {
    path: "wiki/events.hmd",
    title: "Events",
    git: "new",
    frontmatter: { tags: "protocol" },
    body: `# Events

Every entry in a [discussion](discussions.hmd) becomes one event, on the
**agent line** or the **human line**. Only the human line carries a
person's decisions.

The screens that show events are in [TAB-0002](../proposals/TAB-0002.hmd).
`,
  },
  {
    path: "status/index.hmd",
    title: "Status",
    git: "clean",
    frontmatter: {},
    body: `# Status

Where everything stands, one tracker per thing that ships.

| Part | Where it stands | Next |
| --- | --- | --- |
| [The UI](ui.hmd) | A prototype on fixture data | Agree the design |
`,
  },
  {
    path: "status/ui.hmd",
    title: "UI status",
    git: "modified",
    frontmatter: { owner: "carol" },
    body: `# UI status

| Screen | State |
| --- | --- |
| Hub view | prototype |
| Sessions | prototype |
| Knowledge | prototype |

Specified in [TAB-0002](../proposals/TAB-0002.hmd).
`,
  },
];

function oneCard(name: string): FixtureCard[] {
  return [
    {
      path: "index.hmd",
      title: name,
      git: "clean",
      frontmatter: {},
      body: `# ${name}\n\nThe ${name} project's vault.\n`,
    },
  ];
}

const hiveVault: FixtureCard[] = [
  {
    path: "hive/index.hmd",
    title: "The hive",
    git: "clean",
    frontmatter: { sovereign: "jo", works_on: "[tab]" },
    body: `# The hive

Organisms that build Tab, their generations and seals, and the leaps the
Sovereign initiates.
`,
  },
];

export function fixtureProjects(): FixtureProject[] {
  return [
    { name: "tab", path: "/home/jo/code/tab", status: "ok", vault: [...tabVault, ...tabBoardCards()] },
    { name: "atlas", path: "/home/jo/code/atlas", status: "ok", vault: oneCard("atlas") },
    { name: "orbit", path: "/home/jo/code/orbit", status: "ok", vault: oneCard("orbit") },
    { name: "garden", path: "/home/jo/code/garden", status: "ok", vault: oneCard("garden") },
    { name: "hive", path: "/home/jo/code/hive", status: "ok", vault: hiveVault },
    { name: "sketchbook", path: "/home/jo/code/sketchbook", status: "missing", vault: [] },
    { name: "scratch", path: "/home/jo/code/scratch", status: "no-vault", vault: [] },
  ];
}
