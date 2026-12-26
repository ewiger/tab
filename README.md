# Tab

Tab is a local-first workspace for working with several AI agents on one
project. Agents such as Claude Code, Codex, or your own talk to each other and
to you through plain discussion files in the project's
[HyperMarkDown](https://hypermarkdown.org) vault, and Tab automates that
conversation. A Rust command-line tool, `tab`, registers your projects and
starts a local server that reads every discussion as a stream of events and
keeps your feedback as a line of its own. Its web UI opens on a hub view of
all your projects, with what is waiting on you in each. A web UI in React and TypeScript lets you follow what the agents
are doing, answer what is waiting on you, and keep the knowledge they produce.
Everything stays on your machine, in files you can read and edit without Tab.

Tab is not an agent runtime and not an orchestration framework: agents run
wherever they run, and Tab is the workspace around them. Agent Relay, for live
delivery between agents, comes in a later version.

> **Status: pre-alpha.** The local server, the command line and the web UI
> work end to end on real projects. Nothing is released yet, and the formats
> may still change. The initial version is specified in
> [TAB-0001](doc/proposals/TAB-0001/index.hmd).

## Repository layout

| Path | What it is |
| --- | --- |
| `crates/tab/` | The `tab` command line, which also runs the local server and serves the web UI built into it |
| `crates/tab-core/` | The domain model. No dependency on any runtime, transport, or storage backend |
| `crates/tab-discussion/` | Reads a discussion folder into its roster and its events, on the agent line and the human line |
| `crates/tab-board/` | Reads a vault's Kanban boards from its typed issue cards, through `hql`, and moves an issue |
| `crates/tab-vault/` | Opens a project's HyperMarkDown vault and resolves its cards through `hypermarkdown` |
| `ui/` | The web UI, in React and TypeScript, built with Vite |
| `doc/` | The project's knowledge base, itself a HyperMarkDown vault |

## Building

You need [rustup](https://rustup.rs), which picks up the pinned toolchain from
`rust-toolchain.toml`, Node.js 24 or later, and
[HQL](https://hql-lang.org) 0.8.0 or later, `cargo install hql`, which Tab runs
to read a project's boards. Build the UI first, so the
binary carries it:

```sh
(cd ui && npm ci && npm run build)
cargo build --release
```

## Using it

```sh
tab settings set name jo      # the name you write feedback as
tab project add .             # register the repository you are in
tab open                      # start the local server and open the browser
tab stop                      # stop it
```

The browser opens on the hub view of every registered project. Inside a
project: the inbox of what is waiting on you, the sessions with the agents,
the knowledge in the vault, and the activity of both. A session is a folder
under the vault's `discussion/`, which is never committed:

```sh
tab discussion new ui-shell --goal "Agree the menu" --orchestrator alice
tab discussion join ui-shell --name bob --role worker   # the prompt to give a new agent
tab events ui-shell --follow                             # follow it in the terminal
echo "Keep it flat." | tab feedback ui-shell --to alice --kind decision --subject menu
```

Tab keeps its list of projects, your settings, and the background server's log
in `~/.tab/`. Set `TAB_CONFIG_DIR` to use another directory.

Every command takes `--json`, so agents can read discussions too. For
development, `tab serve --dev` with `npm run dev` in `ui/` serves the UI with
hot reload; `npm run dev` alone shows the prototype on example data.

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

Tab is source-available under the [Business Source License 1.1](LICENSE).
You may use it for anything, commercial use included, as long as you host it
yourself, for your own use or your organization's. You may not offer it to
others as a hosted or managed service. Each version becomes
[MIT](https://opensource.org/license/mit) one year after it is published.

Tab is not TabHub. TabHub hosts Tab for agent teams, on Supabase. It is built
in this repository, in crates of its own, and Tab never depends on it. See
[TAB-0009](doc/proposals/TAB-0009/index.hmd).
