#!/bin/sh
# Runs the prototype of the voice button and the tour, in the foreground:
# the page on http://127.0.0.1:7450, over a `tab` of its own on 7451, the
# orchestrator's server on 7452, and Tab's voice and hearing on sockets. Ctrl-C ends all of
# them, and a running orchestrator too. They read the project and write nothing
# to it. No orchestrator starts before its button is pressed; it then works in
# this worktree, and asks before every action.
#
# When an orchestrator is left over after a crash: node session/stop-cold.mjs
#
#   guide.sh [PATH OF THE PROJECT]     the default is tab-main, beside this worktree
set -eu
cd "$(dirname "$0")"
project=${1:-$(cd ../../tab-main && pwd)}

# Its own configuration, so that ~/.tab is neither read for projects nor written.
config="$PWD/node_modules/.guide-config"
mkdir -p "$config"
printf '[[project]]\nname = "%s"\npath = "%s"\n' "$(basename "$project")" "$project" >"$config/projects.toml"
cp "$HOME/.tab/settings.toml" "$config/settings.toml" 2>/dev/null || true

# The installed `tab` may be older than the boards. The one built in tab-main is
# used when it is there, from a copy, so that a new build there does not matter.
tab=$(command -v tab || true)
if [ -x ../../tab-main/target/debug/tab ]; then
  cp ../../tab-main/target/debug/tab "$config/tab"
  tab="$config/tab"
fi

[ -d ../voice/node_modules ] || (cd ../voice && npm ci)
../voice/fetch-model.sh

[ -d ../hearing/node_modules ] || (cd ../hearing && npm ci)
[ -x ../hearing/cohere ] || ../hearing/build.sh || echo "Without the hearing trial beside this worktree you can only type."
[ -d ../session/node_modules ] || (cd ../session && npm ci)
[ -x ../session/native/tabproc ] || (cd ../session && npm run build)

[ -d dist ] || VITE_TAB_CLIENT=http npm run build

TAB_CONFIG_DIR="$config" "$tab" serve --addr 127.0.0.1:7451 &
api=$!
export GUIDE_VOICE="$config/voice.sock"
node ../voice/server.mjs "$GUIDE_VOICE" &
voice=$!
export GUIDE_HEARING="$config/hearing.sock"
node ../hearing/server.mjs "$GUIDE_HEARING" &
hearing=$!
PORT=7452 node ../session/server.mjs &
session=$!
./node_modules/.bin/vite preview --config vite.guide.config.ts &
page=$!
trap 'kill $api $voice $hearing $session $page 2>/dev/null || true; wait $session 2>/dev/null || true' EXIT
trap 'exit 0' INT TERM
echo "Open http://127.0.0.1:7450/#/p/$(basename "$project")/boards"
wait $page
