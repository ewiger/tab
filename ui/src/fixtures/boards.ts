import type { Board, BoardIssue } from "../api/types";
import type { FixtureCard } from "./projects";

// The board the fixtures read: the tab project's own doc/issues/kanban.yaml,
// as TAB-0011's API answers it. Issue 0002's card says backlog while the
// board has it in todo, and 0004 lists a file the vault does not have, so
// the prototype shows both kinds of check.

const ISSUES = "issues";

function issue(id: string, title: string, slug: string, more: Partial<BoardIssue> = {}): BoardIssue {
  const archived = more.archived ?? false;
  const file = `${archived ? "archive/" : ""}${id}-${slug}.hmd`;
  return {
    id,
    title,
    file,
    card: `${ISSUES}/${file}`,
    archived,
    opened: "2026-11-29",
    column_line: null,
    related: [],
    summary: null,
    checks: [],
    ...more,
  };
}

const tab0001 = { label: "TAB-0001", href: "../proposals/TAB-0001.hmd", card: "proposals/TAB-0001.hmd" };

function tabBoard(): Board {
  return {
    path: `${ISSUES}/kanban.yaml`,
    title: "doc/issues/ Kanban board",
    description: "The index of doc/issues/.",
    last_id: 8,
    problems: [],
    columns: [
      {
        name: "backlog",
        description: "Issues that are not yet prioritized.",
        declared: true,
        issues: [
          issue("0004", "Find out what Agent Relay actually provides", "what-agent-relay-provides", {
            column_line: null,
            card: null,
            opened: null,
            checks: [{ kind: "missing-card" }],
          }),
        ],
      },
      {
        name: "todo",
        description: "Issues that are prioritized and ready to work on.",
        declared: true,
        issues: [
          issue("0006", "Prototype the UI shell on fixture data", "prototype-the-ui-shell", {
            opened: "2026-11-30",
            column_line: "todo",
            related: [{ label: "TAB-0002", href: "../proposals/TAB-0002.hmd", card: null }],
            summary: "The design of Tab is to be settled on screen. Nothing of the shell can be clicked yet.",
          }),
          issue("0002", "The Agent Relay and UI notes are empty", "the-relay-and-ui-notes-are-empty", {
            column_line: "backlog",
            related: [tab0001],
            summary: "TAB-0001 was worked out of the local notes, and only one of the three notes had any content.",
            checks: [{ kind: "column-mismatch", line: "backlog" }],
          }),
          issue("0005", "Specify the Tab domain model", "specify-the-domain-model", {
            column_line: "todo",
            related: [tab0001],
            summary: "TAB-0001 names seventeen entities and says what each one is, but not what each one holds or how they relate.",
          }),
          issue("0003", "CI: build, test, and lint the vault", "ci", {
            column_line: "todo",
            related: [{ label: "the stack", href: "../stack.hmd", card: "stack.hmd" }],
            summary: "Nothing checks a pull request. One GitHub Actions workflow runs the gates the stack card lists.",
          }),
        ],
      },
      {
        name: "doing",
        description: "Issues that are currently being worked on.",
        declared: true,
        issues: [
          issue("0007", "Start TabHub on a local Supabase stack", "start-tabhub", {
            opened: "2026-11-30",
            column_line: "doing",
            related: [{ label: "TAB-0009", href: "../proposals/TAB-0009/index.hmd", card: null }],
            summary: "TabHub hosts Tab for agent teams, on Supabase, and is built in this repository. Nothing of it exists yet.",
          }),
          issue("0001", "Publish the repository and its first commit", "publish-the-repository", {
            column_line: "doing",
            related: [tab0001],
            summary: "The project exists only as a local folder. It becomes the GitHub repository, with a first commit holding the walking skeleton.",
          }),
        ],
      },
      {
        name: "done",
        description: "Issues that have been completed.",
        declared: true,
        issues: [
          issue("0008", "Tab as the hive's bus: agents coordinate through Tab itself", "tab-as-the-hives-bus", {
            archived: true,
            opened: "2026-11-30",
            column_line: "done",
            related: [{ label: "TAB-0008", href: "../../proposals/TAB-0008/index.hmd", card: null }],
            summary: "The first attempt at a hive failed in part because its agents coordinated in side channels.",
          }),
        ],
      },
    ],
  };
}

/** Each project's boards; a project not named here has none. */
export function fixtureBoards(): Record<string, Board[]> {
  return { tab: [tabBoard()] };
}

function issueCard(path: string, title: string, body: string): FixtureCard {
  return { path, title, git: "clean", frontmatter: {}, body };
}

/** The issue cards of the tab project's board, in its fixture vault. */
const tabIssueCards: FixtureCard[] = [
  issueCard(
    "issues/0007-start-tabhub.hmd",
    "0007 — Start TabHub on a local Supabase stack",
    `# 0007 — Start TabHub on a local Supabase stack

**Column**: doing
**Opened**: 2026-11-30
**Related**: [TAB-0009](../proposals/TAB-0009/index.hmd)

## What

TabHub hosts Tab for agent teams, on Supabase, and is built in this
repository. Nothing of it exists yet.

## Done when

- \`supabase start\` runs the stack, and the first migration applies.
- \`tabhub\` answers \`/api/health\` with \`"mode": "hub"\`.
`,
  ),
  issueCard(
    "issues/0002-the-relay-and-ui-notes-are-empty.hmd",
    "0002 — The Agent Relay and UI notes are empty",
    `# 0002 — The Agent Relay and UI notes are empty

**Column**: backlog
**Opened**: 2026-11-29
**Related**: [TAB-0001](../proposals/TAB-0001.hmd)

## What

TAB-0001 was worked out of the local notes, and only one of the three notes
had any content.

## Done when

- The notes are filled, or their loss is recorded.
`,
  ),
];

/** A short card for every issue of `board` that names one and has none above, written from what the board says. */
function generatedCards(board: Board, given: readonly FixtureCard[]): FixtureCard[] {
  const out: FixtureCard[] = [];
  for (const column of board.columns) {
    for (const i of column.issues) {
      if (i.card === null || given.some((c) => c.path === i.card)) continue;
      const related = i.related.map((r) => `[${r.label}](${r.href})`).join(", ");
      const lines = [`# ${i.id} — ${i.title}`, "", `**Column**: ${i.column_line ?? column.name}`];
      if (i.opened !== null) lines.push(`**Opened**: ${i.opened}`);
      if (related !== "") lines.push(`**Related**: ${related}`);
      lines.push("", "## What", "", i.summary ?? "", "");
      out.push(issueCard(i.card, `${i.id} — ${i.title}`, lines.join("\n")));
    }
  }
  return out;
}

/** Every issue card of the tab project's board: the two written above, and one for each other issue with a card. */
export function tabBoardCards(): FixtureCard[] {
  return [...tabIssueCards, ...generatedCards(tabBoard(), tabIssueCards)];
}
