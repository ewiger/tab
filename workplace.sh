#!/bin/sh
# Runs what the voice button and the orchestrator need, beside Tab's page, in
# the foreground: the orchestrator's server on 127.0.0.1:7342, and Tab's voice
# and hearing on sockets that only you can open. The page is the one that dev.sh
# serves on http://localhost:5173, and `dev.sh --voice` runs both. Ctrl-C ends
# all three, and a running orchestrator with them.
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

for part in session voice hearing; do
  [ -d "$part/node_modules" ] || (cd "$part" && npm ci)
done
[ -x session/native/tabproc ] || (cd session && npm run build)

started=
trap 'trap - EXIT; [ -z "$started" ] || { kill $started 2>/dev/null || true; wait; }' EXIT
trap 'exit 0' INT TERM

answers() { curl -s -o /dev/null --max-time 2 "$1"; }

if answers http://127.0.0.1:7342/; then
  echo "The orchestrator's server runs already. Stop the other workplace.sh first." >&2
  exit 1
fi
# First, so that the chat answers while a first run still fetches and builds the speech.
PORT=7342 node session/server.mjs &
session=$!
started="$session"

voice/fetch-model.sh || echo "Tab's own voice is not there, so the browser's voice speaks."
if ! { hearing/fetch-model.sh && { [ -x hearing/cohere ] || hearing/build.sh; }; }; then
  echo "Tab's hearing is not there, so you can only type."
fi
node voice/server.mjs "$run/voice.sock" &
started="$started $!"
node hearing/server.mjs "$run/hearing.sock" &
started="$started $!"

wait "$session"
