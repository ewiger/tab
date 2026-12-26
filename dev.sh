#!/bin/sh
# Runs Tab for development in one terminal: builds `tab` and serves its API on
# http://127.0.0.1:7340, and the UI with hot reload on http://localhost:5173.
# Ctrl-C ends both, and when one of them ends, so does the other. A change in
# Rust needs a restart.
#
#   dev.sh                     the API and the UI
#   dev.sh --voice [FOLDER]    and the voice button and the orchestrator, which
#                              works in FOLDER; see workplace.sh
set -eu
voice=
folder=
case "${1:-}" in
  "") ;;
  --voice)
    voice=yes
    folder=$(cd "${2:-$(dirname "$0")}" && pwd)
    ;;
  *) sed -n '2,/^set/s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
cd "$(dirname "$0")"

answers() { curl -s -o /dev/null --max-time 2 "$1"; }
for at in http://127.0.0.1:7340/ http://localhost:5173/; do
  if answers "$at"; then
    echo "Something answers on $at already. Stop it first." >&2
    exit 1
  fi
done

[ -d ui/node_modules ] || (cd ui && npm ci)
cargo build

started=
trap 'trap - EXIT; [ -z "$started" ] || { kill $started 2>/dev/null || true; wait; }' EXIT
trap 'exit 0' INT TERM

target/debug/tab serve --dev &
started="$!"
(cd ui && VITE_TAB_CLIENT=http exec ./node_modules/.bin/vite --port 5173 --strictPort) &
started="$started $!"
if [ -n "$voice" ]; then
  ./workplace.sh "$folder" &
  started="$started $!"
fi

# Waiting for the sleep, and not sleeping, lets Ctrl-C be heard at once.
while :; do
  sleep 1 &
  wait $! || true
  for one in $started; do
    kill -0 "$one" 2>/dev/null || { echo "One part ended, so the rest is stopped." >&2; exit 1; }
  done
done
