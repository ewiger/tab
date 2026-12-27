#!/bin/sh
# Runs all of Tab for development in one terminal: builds `tab` and serves its
# API on http://127.0.0.1:7340, the UI with hot reload on http://localhost:5173,
# the code editor's files on http://127.0.0.1:7343, and the voice button and the
# orchestrator through workplace.sh. Ctrl-C ends them all, and when one of them
# ends, so do the others. A change in Rust needs a restart.
#
#   dev.sh [FOLDER]            the orchestrator works in FOLDER, or in this checkout
#   dev.sh --no-voice          without the voice button and the orchestrator
#
# The first run with voice downloads the speech models, about 2.7 GB in all. The
# code editor works on every project in Tab, and saves its files as you type.
set -eu
voice=yes
folder=
for option in "$@"; do
  case "$option" in
    --no-voice) voice= ;;
    # Both are on already. They were options once.
    --voice | --code) ;;
    -*) sed -n '2,/^set/s/^# \{0,1\}//p' "$0"; exit 2 ;;
    *) folder=$option ;;
  esac
done
folder=$(cd "${folder:-$(dirname "$0")}" && pwd)
if [ -n "$voice" ] && [ "$(uname)" != Darwin ]; then
  echo "The voice button and the orchestrator need macOS, so they are left out."
  voice=
fi
cd "$(dirname "$0")"

answers() { curl -s -o /dev/null --max-time 2 "$1"; }
for at in http://127.0.0.1:7340/ http://localhost:5173/ http://127.0.0.1:7343/ ${voice:+http://127.0.0.1:7342/}; do
  if answers "$at"; then
    echo "Something answers on $at already. Stop it first." >&2
    exit 1
  fi
done

[ -d ui/node_modules ] || (cd ui && npm ci)
[ -d code/node_modules ] || (cd code && npm ci)
cargo build

started=
trap 'trap - EXIT; [ -z "$started" ] || { kill $started 2>/dev/null || true; wait; }' EXIT
trap 'exit 0' INT TERM

target/debug/tab serve --dev &
started="$!"
(cd ui && VITE_TAB_CLIENT=http exec ./node_modules/.bin/vite --port 5173 --strictPort) &
started="$started $!"
node code/server.mjs &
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
