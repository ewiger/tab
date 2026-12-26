import type { Board, BoardIssue } from "../api/types";
import type { FixtureCard } from "./projects";

// The board the fixtures read: the tab project's own doc/issues/, as
// TAB-0011's API answers it. The card of 0002 has no date, and 0004 names a
// column that does not exist, so the prototype shows a broken card in a lane
// and one that has none.

const ISSUES = "issues";

function issue(id: string, title: string, slug: string, more: Partial<BoardIssue> = {}): BoardIssue {
  const archived = more.archived ?? false;
  return {
    id,
    title,
    card: `${ISSUES}/${archived ? "archive/" : ""}${id}-${slug}.hmd`,
    archived,
    opened: "2026-11-29",
    priority: null,
    related: [],
    summary: null,
    checks: [],
    ...more,
  };
}

const tab0001 = { label: "TAB-0001", raw: "[[/proposals/TAB-0001]]", card: "proposals/TAB-0001.hmd" };

function tabBoard(): Board {
  return {
    path: ISSUES,
    title: "The work in flight",
    problems: [],
    columns: [
      {
        name: "backlog",
        description: "Issues that are not yet prioritized.",
        declared: true,
        prioritized: true,
        issues: [],
      },
      {
        name: "todo",
        description: "Issues that are prioritized and ready to work on.",
        declared: true,
        prioritized: true,
        issues: [
          issue("0006", "Prototype the UI shell on fixture data", "prototype-the-ui-shell", {
            priority: 1,
            opened: "2026-11-30",
            related: [{ label: "TAB-0002", raw: "[[/proposals/TAB-0002]]", card: null }],
            summary: "The design of Tab is to be settled on screen. Nothing of the shell can be clicked yet.",
          }),
          issue("0002", "The Agent Relay and UI notes are empty", "the-relay-and-ui-notes-are-empty", {
            priority: 2,
            related: [tab0001],
            summary: "TAB-0001 was worked out of the local notes, and only one of the three notes had any content.",
            checks: [{ kind: "broken-type", problem: "field `opened`: it is missing" }],
          }),
          issue("0005", "Specify the Tab domain model", "specify-the-domain-model", {
            priority: 3,
            related: [tab0001],
            summary: "TAB-0001 names seventeen entities and says what each one is, but not what each one holds or how they relate.",
          }),
          issue("0003", "CI: build, test, and lint the vault", "ci", {
            priority: 4,
            related: [{ label: "the stack", raw: "[[/stack]]", card: "stack.hmd" }],
            summary: "Nothing checks a pull request. One GitHub Actions workflow runs the gates the stack card lists.",
          }),
        ],
      },
      {
        name: "doing",
        description: "Issues that are currently being worked on.",
        declared: true,
        prioritized: true,
        issues: [
          issue("0007", "Start TabHub on a local Supabase stack", "start-tabhub", {
            priority: 1,
            opened: "2026-11-30",
            related: [{ label: "TAB-0009", raw: "[[/proposals/TAB-0009/index]]", card: null }],
            summary: "TabHub hosts Tab for agent teams, on Supabase, and is built in this repository. Nothing of it exists yet.",
          }),
          issue("0001", "Publish the repository and its first commit", "publish-the-repository", {
            priority: 2,
            related: [tab0001],
            summary: "The project exists only as a local folder. It becomes the GitHub repository, with a first commit holding the walking skeleton.",
          }),
        ],
      },
      {
        name: "done",
        description: "Issues that have been completed.",
        declared: true,
        prioritized: false,
        issues: [
          issue("0008", "Tab as the hive's bus: agents coordinate through Tab itself", "tab-as-the-hives-bus", {
            archived: true,
            opened: "2026-11-30",
            related: [{ label: "TAB-0008", raw: "[[/proposals/TAB-0008/index]]", card: null }],
            summary: "The first attempt at a hive failed in part because its agents coordinated in side channels.",
          }),
        ],
      },
      {
        name: "unplaced",
        description: "Cards that name no column of the board.",
        declared: false,
        prioritized: false,
        issues: [
          issue("0004", "Find out what Agent Relay actually provides", "what-agent-relay-provides", {
            priority: 1,
            related: [tab0001],
            summary: "Nobody has checked which of its features Agent Relay implements.",
            checks: [{ kind: "broken-type", problem: "field `column`: `column: Column` does not hold" }],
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

/** An issue's card, written from what the board says of it, with what else its body holds. */
function issueCard(issue: BoardIssue, column: string, more: string): FixtureCard {
  const title = `${issue.id} — ${issue.title}`;
  const frontmatter: Record<string, string> = { type: "TabKanbanCard", column };
  if (issue.priority !== null) frontmatter["priority"] = String(issue.priority);
  if (issue.opened !== null) frontmatter["opened"] = issue.opened;
  const related = issue.related.map((r) => `- ${r.raw.replace("]]", `|${r.label}]]`)}\n`).join("");
  const body = `# ${title}\n\n## What\n\n${issue.summary ?? ""}\n${more}${related === "" ? "" : `\n## Related\n\n${related}`}`;
  return { path: issue.card, title, git: "clean", frontmatter, body };
}

/** What the cards of some issues hold beside what the board shows. */
const MORE: Record<string, string> = {
  "0002": "\n## Done when\n\n- The notes are filled, or their loss is recorded.\n",
  "0007": "\n## Done when\n\n- `supabase start` runs the stack, and the first migration applies.\n- `tabhub` answers `/api/health` with `\"mode\": \"hub\"`.\n",
};

/** Every issue card of the tab project's board. */
export function tabBoardCards(): FixtureCard[] {
  return tabBoard().columns.flatMap((c) => c.issues.map((i) => issueCard(i, c.declared ? c.name : "somewhere", MORE[i.id] ?? "")));
}
