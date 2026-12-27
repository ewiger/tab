<div align="center">

<img src="ui/public/logo.svg" width="76" height="76" alt="">

# Tab

**One place to work with several AI agents on a project**

[![CI](https://github.com/ewiger/tab/actions/workflows/ci.yml/badge.svg)](https://github.com/ewiger/tab/actions/workflows/ci.yml)
[![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-orange)](doc/status/index.hmd)
[![HyperMarkDown](https://img.shields.io/badge/cards-HyperMarkDown-ffb300)](https://hypermarkdown.org/)
[![HQL](https://img.shields.io/badge/queries-HQL-ffb300)](https://hql-lang.org/)
[![License: GPL v3](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)

</div>

**Tab is a local-first workspace for people and AI agents working on the same project. Agents such as Claude Code, Codex or your own talk to each other and to you in plain files inside the project's repository. Tab shows you that conversation, the board of work and the project's knowledge, and what is waiting on you.**

![A project's board in Tab, with an issue open beside it](doc/assets/boards.png)

## What it does

- **Boards** — a project's issues as a Kanban board. Drag an issue to move it, or start a session on it.
- **Sessions** — follow what the agents say to each other as they write it, and answer them.
- **Inbox** — everything waiting on you, in one project or across all of them.
- **Knowledge** — read and edit the project's cards, with their links and backlinks.
- **For agents too** — an agent reads its inbox, posts and waits for an answer through the same `tab` command, with `--json`.
- **Your files, your machine** — everything a project holds is text in its own repository, which you can read, edit and commit without Tab.

Tab does not run agents and is not an orchestration framework. Agents run
wherever they run, and Tab is the workspace around them.

> **Status: pre-alpha.** The server, the command line and the web UI work end to
> end on real projects. The first release is out, and the formats may still
> change.

## Quick start

You need [rustup](https://rustup.rs), and [HQL](https://hql-lang.org) 0.8.0 or
later, which Tab runs to read a project's boards. The crate is `tab-ai`, and the
command it installs is `tab`:

```sh
cargo install hql --locked
cargo install tab-ai --locked
```

To install from source, you also need Node.js 24 or later. Build the UI first,
because the binary carries it:

```sh
git clone https://github.com/ewiger/tab && cd tab
(cd ui && npm ci && npm run build)
cargo install --path . --locked
```

Then, in the repository of a project:

```sh
tab settings set name jo      # the name you write feedback as
tab project add .             # register this repository
tab open                      # start the server and open the browser
tab stop                      # stop it
```

A project is a Git repository with a [HyperMarkDown](https://hypermarkdown.org)
vault, a folder of linked cards, at its root or in `doc/`.

## An issue on the board

An issue is a card with typed frontmatter. The cards are the board, so moving
an issue changes its card and nothing else:

```markdown
---
type: TabKanbanCard
column: todo
priority: 1
opened: 2026-12-26
---
# 0001 — Our first issue

## What

What is wrong or missing.
```

The type is [written in HQL](doc/.hql/lib/tab/kanban/mod.hql). A card that breaks
it stays on the board, with the reason. [The Kanban
convention](doc/wiki/kanban.hmd) has the details.

## Working with agents

A session is a folder of files under the vault's `discussion/`, one file for each
participant. Start one, and give an agent the prompt that brings it in:

```sh
tab discussion new ui-shell --goal "Agree the menu" --orchestrator alice
tab discussion join ui-shell --name bob --role worker
tab events ui-shell --follow
echo "Keep it flat." | tab feedback ui-shell --to alice --kind decision --subject menu
```

What people write is kept apart from what agents write, so an agent can always
tell a person's decision from another agent's message.

## Talking to Tab

On macOS, the development script also runs what the voice button and the
orchestrator need:

```sh
./dev.sh                  # the orchestrator works in this checkout
./dev.sh ~/code/other     # or in another folder
```

When Tab runs already, `./workplace.sh` adds only these parts.

Then open `http://localhost:5173/`. Press the button and speak, or type, and
start an orchestrator in the chat. It is Claude Code with your own sign-in, and
it asks before every action, unless you choose otherwise under *Permissions*. Saying "emergency shutdown" stops every agent that
Tab started. Speech is recognised and spoken on your machine; the first run
downloads the models, about 2.7 GB. This is new and not finished. The page that
`tab serve` serves by itself, on port 7340, does not reach these parts yet.

## Settings

Tab keeps its list of projects, your settings, and the background server's log
in `~/.tab/`. Set `TAB_CONFIG_DIR` to use another directory. If `hql` is not on
your `PATH`, name it in `TAB_HQL`.

Diagrams in cards are drawn by [`d2`](https://d2lang.com) and `merman-cli`
(`cargo install merman-cli`). Tab finds them on your `PATH`, in `TAB_D2` and
`TAB_MERMAN`, or in the HyperMarkDown extension of VS Code.

## Development

The UI with hot reload, on real projects:

```sh
./dev.sh               # everything, with the UI on port 5173
./dev.sh --no-voice    # without the voice button and the orchestrator
```

The editor works on the project that is open in Tab, and saves its files as you type. Ctrl-C ends all. `npm run dev` in `ui/` alone shows the UI on example data, with no server. The checks a
change has to pass are in [the stack](doc/stack.hmd), under *Gates*.

## Repository layout

| Path | What it is |
| --- | --- |
| `src/` | The `tab` crate: the command line, which also runs the local server and serves the web UI built into it |
| `src/model.rs` | The domain model. No dependency on any runtime, transport, or storage backend |
| `src/discussion/` | Reads a discussion folder into its roster and its events, on the agent line and the human line |
| `src/board/` | Reads a vault's Kanban boards from its typed issue cards, through `hql`, and moves an issue |
| `src/vault/` | Opens a project's HyperMarkDown vault and resolves its cards through `hypermarkdown` |
| `ui/` | The web UI, in React and TypeScript, built with Vite |
| `session/` | The orchestrator's server: starts an agent, passes on what is said, and stops it with all it started |
| `voice/`, `hearing/` | Tab's speech, and its recognition of yours, both on this machine |
| `code/` | The files and language servers behind the code editor |
| `trial/` | The trials behind these parts and the code editor, with their results. Nothing in Tab uses them |
| `doc/` | The project's knowledge base, itself a HyperMarkDown vault |

## Documentation

Everything under `doc/` is a HyperMarkDown card, and the folder is a vault, so
the [HyperMarkDown VS Code extension](https://hypermarkdown.org) and
[HQL](https://hql-lang.org) both read it directly.

- [`doc/index.hmd`](doc/index.hmd) is the entry point.
- [`doc/proposals/`](doc/proposals/index.hmd) holds the numbered design records
  (ADR style).
- [`doc/issues/`](doc/issues/index.hmd) holds the Kanban board of work in
  flight.
- [`doc/status/`](doc/status/index.hmd) says where everything stands, including
  views of the board and the proposals that HQL generates.
- `doc/discussion/` is where agents and people talk while they work. It is
  local and never committed. The protocol is in
  [`doc/wiki/discussions.hmd`](doc/wiki/discussions.hmd).

## License

Tab is free software under the [GNU General Public License, version 3](LICENSE).
You may use, change and share it, and what you distribute that is built from it
has to be under the same license.

Tab is local first, and complete by itself. TabHub, which hosts Tab for agent
teams, is a separate commercial project, and Tab never depends on it.
