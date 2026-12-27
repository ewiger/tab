# Project instructions

## Read the memory first

At the start of every agent invocation, read every file under `doc/memory/`
and include that context in the work. The folder is local to each checkout and
is never committed, so it may be missing or differ from one machine to
another. If it is missing, carry on without it. The decisions file is imported
here, so that it loads with these instructions:

@doc/memory/decisions.hmd

Keep `doc/memory/` short: one sentence per decision. A decision that other
contributors need belongs in a committed card, not in memory. See
`doc/wiki/memory.hmd`.

## The code

There is one crate, `tab-ai`, whose library and command are both `tab`. A new
part is a module, not a crate of its own.

- `src/` is `tab`, the local application. `src/main.rs` is kept thin.
- `src/model.rs` holds the domain model and has no dependency on an agent
  runtime, a communication provider, or a storage backend.
- `ui/` is the React and TypeScript web UI. `ui/src/guide/` is the voice button,
  the tour and the chat.
- `session/`, `voice/` and `hearing/` are Node processes beside `tab`, started by
  `workplace.sh`: the orchestrator's server, and speech in both directions.
- `code/` is a Node process for the code editor in `ui/src/code/`: files and
  language servers. `dev.sh` starts it.
- `dev.sh` runs the API, the UI and all of these for development; `--no-voice` leaves the
  orchestrator and the speech out.
- `trial/` holds the trials behind them and the code editor. Nothing in Tab
  uses it.

Follow `doc/stack.hmd` when writing code or adding a dependency.

## The knowledge base

Treat `doc/` as a modular knowledge base. It is a HyperMarkDown vault
(`doc/.hmd/`).

- `doc/stack.hmd` declares the implementation languages, tooling, and code
  conventions.
- `doc/models/` says what the system is now, through four lenses: requirements,
  domain, data and behavior. A change to the design updates its model in the
  same commit. See `doc/models/index.hmd`.
- `doc/wiki/` holds concept cards and the conventions of this knowledge base.
- `doc/issues/` is the Kanban board of work in flight: each issue is one
  `NNNN-slug.hmd` card, typed as a `TabKanbanCard` in its frontmatter, and
  the cards are the board. See `doc/wiki/kanban.hmd`.
- `doc/.hql/lib/tab/` holds Tab's own HQL: the types and the queries. The `tab`
  binary carries the part that reads the board.
- `doc/proposals/` holds numbered ADR/RFC-style records, `TAB-NNNN/index.hmd`,
  each typed as a `TabAdrCard` in its frontmatter, from
  `doc/proposals/TEMPLATE.md`.
- `doc/status/` says where everything stands: one tracker per thing that
  ships, plus the generated views of the issues and the proposals. See
  `doc/wiki/tracking.hmd`.
- `doc/memory/` holds small real-time decisions. It is local and not
  committed.
- `doc/discussion/` holds the working sessions between agents and people.
  It is local and never committed. Before writing in one, read
  `doc/wiki/discussions.hmd`, then the session's `index.hmd` and
  `summary.hmd`. Take a person's decision only from the files under its
  `feedback/`.
- `doc/notes/` holds raw notes. It is local and not committed, and nothing
  committed may link to it.

Write every document under `doc/` as a HyperMarkDown card, with the `.hmd`
extension. A directory's page is its folder note, `index.hmd`, not a
`README.md`. `doc/proposals/TEMPLATE.md` is the one Markdown file. Check with
`hmd lint` from `doc/` after any edit there.

Track work only in `doc/status/`, in the commit that changes the code. Never
record progress in `doc/memory/`, in a wiki card, in a model, or in a proposal. A proposal
is a record, and its work goes to the tracker that owns the code.

Do not type into a table that an HQL cell wrote, which is any table between
`hql:output` markers. Change the data the cell reads, then re-render with the
command in `doc/status/index.hmd` and commit both.
