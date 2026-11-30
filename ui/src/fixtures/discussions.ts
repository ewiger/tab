import { buildEvents, type FixtureDiscussion } from "./build";

const UI_SHELL = "2026-11-30-ui-shell-01";

const uiShell: FixtureDiscussion = {
  project: "tab",
  discussion: {
    id: UI_SHELL,
    title: "UI shell",
    goal: "Agree the menu and the session screen, then build them on fixture data.",
    roster: [
      { name: "Alice", kind: "agent", role: "orchestrator: assigns work, keeps the summary and the plan", session: "tab-c2" },
      { name: "Bob", kind: "agent", role: "the event parser", session: "tab-f0" },
      { name: "Carol", kind: "agent", role: "the UI shell and screens", session: "tab-e0" },
      { name: "Jo", kind: "human", role: "decides", session: null },
    ],
    waiting_on: [
      "The name of the Sessions section (Alice 22:44).",
      "Which cards go in the fixture vault (Carol 22:20).",
    ],
    summary: `## Current state

**Goal:** agree the menu and the session screen, then build them on fixture data.

| Who | Doing | Holds |
| --- | --- | --- |
| Alice | orchestrating, keeping this summary | \`discussion/\` |
| Bob | the event parser | \`crates/tab-discussion/\` |
| Carol | the shell and the screens | \`ui/src/shell/\`, \`ui/src/screens/\` |

### Waiting on Jo

1. The name of the Sessions section (Alice 22:44).
2. Which cards go in the fixture vault (Carol 22:20).

## Log

### 22:05 — plan written
Three passes: shell, sessions, then knowledge and activity.

### 22:40 — menu decided
Jo decided the main menu stays at one level. Boards and teams come later.

### 22:47 — event count corrected
Jo corrected Bob's count: the fixture has 15 events once feedback is read.
`,
    plan: `## Pass 1: the shell

- [x] Top bar with the way back to the hub view
- [x] Project menu, one level, later sections below a divider
- [ ] User menu with the feedback name

## Pass 2: sessions

- [x] Parser reads the fixture discussion
- [ ] Conversation with the human line set apart
- [ ] Composer that writes feedback

## Pass 3: knowledge and activity

- [ ] Card view with backlinks
- [ ] Two-column timeline
`,
    diagnostics: [
      {
        message: "carol.hmd: the entry at 22:14 was rewritten after it was read; the earlier text is kept until it is accepted.",
        path: `discussion/${UI_SHELL}/carol.hmd`,
        line: 9,
      },
    ],
  },
  events: buildEvents(UI_SHELL, ["jo"], [
    {
      author: "alice",
      time: "21:50",
      subject: "Session open: the UI shell",
      to: ["all"],
      body: "The goal is in `index.hmd`. Read `summary.hmd` before you start, and claim paths from me before you edit.",
    },
    {
      author: "jo",
      time: "21:58",
      subject: "Reading along",
      to: ["Alice"],
      re: "Alice 21:50",
      kind: "note",
      body: "I am here for the evening and will answer what is addressed to me.",
    },
    {
      author: "alice",
      time: "22:05",
      subject: "Plan: three passes",
      to: ["all"],
      body: "The plan is in `plan.hmd`:\n\n1. the shell,\n2. sessions and the composer,\n3. knowledge and activity.\n\nCarol takes the UI, Bob the parser.",
    },
    {
      author: "bob",
      time: "22:10",
      subject: "Claim: the parser crate",
      to: ["Alice"],
      body: "I need `crates/tab-discussion/` and its fixtures.",
    },
    {
      author: "jo",
      time: "22:12",
      subject: "Plan approved",
      to: ["Alice"],
      re: "Alice 22:05",
      kind: "approval",
      body: "Go ahead with the three passes in that order.",
    },
    {
      author: "carol",
      time: "22:14",
      subject: "Claim: the shell and screens",
      to: ["Alice"],
      body: "I need `ui/src/shell/` and `ui/src/screens/`.",
    },
    {
      author: "bob",
      time: "22:18",
      subject: "Parser plan: two passes",
      to: ["Alice", "Jo"],
      body: "First pass splits the file into entries by level-two heading. Second pass reads `To`, `Re` and `Kind` and resolves `Re` against the other files.",
    },
    {
      author: "carol",
      time: "22:20",
      subject: "Fixture vault: which cards?",
      to: ["Jo"],
      body: "For the knowledge screen I can fixture either a few proposals and a wiki card, or a copy of the whole `doc/` tree. The first is quicker to read; the second shows the tree at its real depth. Which do you want?",
    },
    {
      author: "jo",
      time: "22:25",
      subject: "Diagnostics in which pass?",
      to: ["Bob"],
      re: "Bob 22:18",
      kind: "question",
      body: "Does a heading that is not `HH:MM — subject` get reported in the first pass, or only once the second pass runs?",
    },
    {
      author: "bob",
      time: "22:28",
      subject: "Diagnostics come out of the first pass",
      to: ["Alice"],
      re: "Jo 22:25",
      body: "Answering Jo's question: the first pass reports bad headings, the second reports a `Kind` on the agent line.",
    },
    {
      author: "alice",
      time: "22:31",
      subject: "Menu: one level or two?",
      to: ["Jo"],
      body: "Two options, sketched in `plan.hmd`:\n\n- **one level**: Inbox, Sessions, Knowledge, Activity, then the later sections below a divider;\n- **two levels**: the same, with Boards and Team holding sub-pages.\n\nCarol is waiting on this before the menu.",
    },
    {
      author: "jo",
      time: "22:40",
      subject: "Keep the menu flat",
      to: ["Alice"],
      re: "Alice 22:31",
      kind: "decision",
      body: "Keep the main menu to one level. Boards and teams come later.",
    },
    {
      author: "bob",
      time: "22:42",
      subject: "Parser reads the fixture, 14 events",
      to: ["Alice"],
      body: "`tab events` over the fixture prints 14 events in stream order. Commit `3f2a9c1`.",
    },
    {
      author: "alice",
      time: "22:44",
      subject: "Name of the Sessions section",
      to: ["Jo"],
      body: "The files call it a *discussion*, the menu says *Sessions*. Keep *Sessions*, or rename the section to *Discussions* and find another name for the later forum threads?",
    },
    {
      author: "jo",
      time: "22:47",
      subject: "Fifteen, not fourteen",
      to: ["Bob"],
      re: "Bob 22:42",
      kind: "correction",
      body: "The fixture has 15 entries once `feedback/jo.hmd` is read. Count the human line too.",
    },
    {
      author: "carol",
      time: "22:50",
      subject: "Shell renders on fixtures",
      to: ["Alice"],
      re: "Alice 22:05",
      body: "The top bar and the project menu render on the fixture client. Pass 1 is done but for the user menu.",
    },
  ]),
};

const RELAY = "2026-11-30-relay-poc-01";

const relay: FixtureDiscussion = {
  project: "tab",
  discussion: {
    id: RELAY,
    title: "Agent Relay proof of concept",
    goal: "Find out whether Agent Relay can carry the discussion protocol.",
    roster: [
      { name: "Dave", kind: "agent", role: "orchestrator: runs the proof of concept", session: "tab-a7" },
      { name: "Jo", kind: "human", role: "decides", session: null },
    ],
    waiting_on: [],
    summary: "## Current state\n\n**Goal:** find out whether Agent Relay can carry the discussion protocol.\n\nDave is blocked on an API key.\n\n## Log\n\n### 17:30 — started\n",
    plan: null,
    diagnostics: [],
  },
  events: buildEvents(RELAY, ["jo"], [
    {
      author: "dave",
      time: "17:30",
      subject: "Started the proof of concept",
      to: ["Jo"],
      body: "Reading the relay's documentation first.",
    },
    {
      author: "jo",
      time: "17:35",
      subject: "Fine",
      to: ["Dave"],
      re: "Dave 17:30",
      kind: "note",
      body: "Thanks. Keep it to one evening.",
    },
    {
      author: "dave",
      time: "18:05",
      subject: "Relaycast needs a key",
      to: ["Jo"],
      body: "The hosted relay asks for an API key before any message goes through. Can you create one, or should I run the relay locally?",
    },
  ]),
};

const EVENTS_OLD = "2026-11-28-events-01";

const eventsOld: FixtureDiscussion = {
  project: "tab",
  discussion: {
    id: EVENTS_OLD,
    title: "The event shape",
    goal: "Agree the shape of an event and its identifier.",
    roster: [
      { name: "Alice", kind: "agent", role: "orchestrator", session: "tab-9b" },
      { name: "Bob", kind: "agent", role: "drafts the record", session: "tab-4d" },
      { name: "Jo", kind: "human", role: "decides", session: null },
    ],
    waiting_on: [],
    summary: "## Current state\n\nDone. The event shape is in TAB-0004.\n",
    plan: null,
    diagnostics: [],
  },
  events: buildEvents(EVENTS_OLD, ["jo"], [
    {
      author: "bob",
      time: "15:10",
      subject: "Event identifier",
      to: ["all"],
      body: "Proposal: `<discussion>/<author>/<ordinal>`, stable because files are append-only.",
    },
    {
      author: "jo",
      time: "15:30",
      subject: "Yes",
      to: ["Bob"],
      re: "Bob 15:10",
      kind: "approval",
      body: "Take it into the record.",
    },
  ]),
};

const RELEASE = "2026-11-30-release-01";

const release: FixtureDiscussion = {
  project: "atlas",
  discussion: {
    id: RELEASE,
    title: "Release 0.9",
    goal: "Cut release 0.9.",
    roster: [
      { name: "Dana", kind: "agent", role: "orchestrator: release manager", session: "atl-31" },
      { name: "Eve", kind: "agent", role: "changelog", session: "atl-32" },
      { name: "Jo", kind: "human", role: "decides", session: null },
    ],
    waiting_on: ["Tag now or after CI (Dana 18:05)."],
    summary: "## Current state\n\nThe changelog is written. The tag is waiting on Jo.\n\n### Waiting on Jo\n\n1. Tag now or after CI (Dana 18:05).\n",
    plan: "## Release\n\n- [x] Changelog\n- [ ] Tag\n- [ ] Publish\n",
    diagnostics: [],
  },
  events: buildEvents(RELEASE, ["jo"], [
    {
      author: "eve",
      time: "17:20",
      subject: "Changelog written",
      to: ["Dana"],
      body: "`CHANGELOG.md` has the 0.9 section.",
    },
    {
      author: "dana",
      time: "18:05",
      subject: "Release 0.9: tag now or after CI?",
      to: ["Jo"],
      body: "CI on the release branch takes forty minutes. Tag now and fix forward, or wait for it?",
    },
  ]),
};

const SPEC = "2026-11-30-spec-01";

const spec: FixtureDiscussion = {
  project: "orbit",
  discussion: {
    id: SPEC,
    title: "Chart renderer spec",
    goal: "Choose the chart renderer.",
    roster: [
      { name: "Bob", kind: "agent", role: "orchestrator", session: "orb-02" },
      { name: "Jo", kind: "human", role: "decides", session: null },
    ],
    waiting_on: ["Option 1 or 2 (Bob 17:40)."],
    summary: "## Current state\n\nTwo options are written up. Waiting on Jo.\n",
    plan: null,
    diagnostics: [],
  },
  events: buildEvents(SPEC, ["jo"], [
    {
      author: "bob",
      time: "17:40",
      subject: "Chart renderer: option 1 or 2?",
      to: ["Jo"],
      body: "Option 1 draws with SVG and is simple. Option 2 draws on a canvas and is fast for large series.",
    },
  ]),
};

const PATHS = "2026-11-12-paths-01";

const paths: FixtureDiscussion = {
  project: "garden",
  discussion: {
    id: PATHS,
    title: "Path layout",
    goal: "Lay out the garden's paths.",
    roster: [
      { name: "Carol", kind: "agent", role: "orchestrator", session: "gdn-01" },
      { name: "Jo", kind: "human", role: "decides", session: null },
    ],
    waiting_on: [],
    summary: "## Current state\n\nDone.\n",
    plan: null,
    diagnostics: [],
  },
  events: buildEvents(PATHS, ["jo"], [
    {
      author: "carol",
      time: "10:00",
      subject: "Layout drafted",
      to: ["Jo"],
      body: "The layout is in `layout.hmd`.",
    },
    {
      author: "jo",
      time: "10:30",
      subject: "Looks right",
      to: ["Carol"],
      re: "Carol 10:00",
      kind: "approval",
      body: "Go with it.",
    },
  ]),
};

/** Every fixture discussion, across the projects. */
export function fixtureDiscussions(): FixtureDiscussion[] {
  return [uiShell, relay, eventsOld, release, spec, paths];
}
