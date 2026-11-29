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

> **Status: pre-alpha.** The repository holds the design and a walking
> skeleton, and nothing here is usable yet. The initial version is specified
> in [TAB-0001](doc/proposals/TAB-0001/index.hmd).

## Repository layout

| Path | What it is |
| --- | --- |
| `crates/tab-core/` | The domain model, in Rust. No dependency on any runtime, transport, or storage backend |
| `crates/tab/` | The `tab` command line, which also runs the local server the UI talks to |
| `ui/` | The web UI, in React and TypeScript, built with Vite |
| `doc/` | The project's knowledge base, itself a HyperMarkDown vault |

## Building

You need [rustup](https://rustup.rs), which picks up the pinned toolchain from
`rust-toolchain.toml`, and Node.js 24 or later.

```sh
cargo build
cargo test
cargo run -p tab          # the local server, on http://127.0.0.1:7340
```

```sh
cd ui
npm ci
npm run dev               # the UI on http://localhost:5173, /api forwarded to `tab`
npm run build
```

## Documentation

Everything under `doc/` is a HyperMarkDown card, and the folder is a vault, so
the [HyperMarkDown VS Code extension](https://hypermarkdown.org) and
[HQL](https://hql-lang.org) both read it directly.

- [`doc/index.hmd`](doc/index.hmd) is the entry point.
- [`doc/proposals/`](doc/proposals/index.hmd) holds the numbered design records
  (ADR style).
- [`doc/issues/`](doc/issues/kanban.yaml) holds the Kanban board of work in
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

Tab is not TabHub. TabHub is a separate commercial project that will host Tab.
