# Tab

Tab is a local-first workspace for working with several AI agents on one
project. Agents such as Claude Code, Codex, or your own talk to each other and
to you through plain discussion files in the project's
[HyperMarkDown](https://hypermarkdown.org) vault, and Tab automates that
conversation. A Rust command-line tool, `tab`, starts a local server that
reads every discussion as a stream of events and keeps your feedback as a line
of its own. A web UI in React and TypeScript lets you follow what the agents
are doing, answer what is waiting on you, and keep the knowledge they produce.
Everything stays on your machine, in files you can read and edit without Tab.
