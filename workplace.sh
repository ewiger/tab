#!/bin/sh
# Runs what the voice button and the orchestrator need, beside Tab's page, in
# the foreground: the orchestrator's server on 127.0.0.1:7342, and Tab's voice
# and hearing on sockets that only you can open. `tab serve` and the page on
# http://localhost:5173 are started too when they do not run. Ctrl-C ends what
# this script started, and a running orchestrator with it.
#
# No orchestrator starts before its button is pressed. It then works in the
# folder below, can change it, and asks before every action.
#
#   workplace.sh [FOLDER]     where the orchestrator works; the default is this checkout
#
# The first run downloads the speech models, about 2.7 GB in all. When an
# orchestrator is left over after a crash: node session/stop-cold.mjs
set -eu
work=$(cd "${1:-$(dirname "$0")}" && pwd)
cd "$(dirname "$0")"

export TAB_PAGE=http://localhost:5173
export TAB_WORK="$work"
run="${TAB_CONFIG_DIR:-$HOME/.tab}/run"
mkdir -p "$run"
chmod 700 "$run"

for part in ui session voice hearing; do
  [ -d "$part/node_modules" ] || (cd "$part" && npm ci)
done
[ -x session/native/tabproc ] || (cd session && npm run build)
voice/fetch-model.sh || echo "Tab's own voice is not there, so the browser's voice speaks."
if ! { hearing/fetch-model.sh && { [ -x hearing/cohere ] || hearing/build.sh; }; }; then
  echo "Tab's hearing is not there, so you can only type."
fi

started=
trap 'trap - EXIT; [ -z "$started" ] || { kill $started 2>/dev/null || true; wait; }' EXIT
trap 'exit 0' INT TERM

answers() { curl -s -o /dev/null --max-time 2 "$1"; }

if answers http://127.0.0.1:7342/; then
  echo "The orchestrator's server runs already. Stop the other workplace.sh first." >&2
  exit 1
fi
PORT=7342 node session/server.mjs &
session=$!
started="$session"
node voice/server.mjs "$run/voice.sock" &
started="$started $!"
node hearing/server.mjs "$run/hearing.sock" &
started="$started $!"

if ! answers http://127.0.0.1:7340/api/health; then
  if [ -x target/debug/tab ]; then target/debug/tab serve & else tab serve & fi
  started="$started $!"
fi
if ! answers http://localhost:5173/; then
  (cd ui && VITE_TAB_CLIENT=http exec ./node_modules/.bin/vite --port 5173 --strictPort) &
  started="$started $!"
fi
echo "Open http://localhost:5173/"
wait "$session"
