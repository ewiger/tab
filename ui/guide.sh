#!/bin/sh
# Runs the prototype of the voice button and the tour, in the foreground:
# the page on http://127.0.0.1:7450, over a `tab` of its own on 7451, and
# Tab's voice on 7452. Ctrl-C ends all of them. It reads the project and writes nothing to it.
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

[ -d dist ] || VITE_TAB_CLIENT=http npm run build

TAB_CONFIG_DIR="$config" "$tab" serve --addr 127.0.0.1:7451 &
api=$!
node ../voice/server.mjs 7452 &
voice=$!
./node_modules/.bin/vite preview --config vite.guide.config.ts &
page=$!
trap 'kill $api $voice $page 2>/dev/null || true' EXIT
trap 'exit 0' INT TERM
echo "Open http://127.0.0.1:7450/#/p/$(basename "$project")/boards"
wait $page
