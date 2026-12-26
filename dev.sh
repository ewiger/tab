#!/bin/sh
# Runs Tab for development in one terminal: builds `tab` and serves its API on
# http://127.0.0.1:7340, the UI with hot reload on http://localhost:5173, and
# the code editor's files on http://127.0.0.1:7343. Ctrl-C ends them all, and
# when one of them ends, so do the others. A change in Rust needs a restart.
#
#   dev.sh                     the API, the UI and the code editor
#   dev.sh --voice [FOLDER]    and the voice button and the orchestrator, which
#                              works in FOLDER; see workplace.sh
#   dev.sh --code FOLDER       the code editor works on the files of FOLDER,
#                              which it saves as you type
#
# --voice and --code go together. FOLDER is this checkout unless it is given.
set -eu
voice=
folder=
files=$(cd "$(dirname "$0")" && pwd)
while [ $# -gt 0 ]; do
  option=$1
  shift
  at=$(dirname "$0")
  case "${1:---}" in
    --*) ;;
    *) at=$1; shift ;;
  esac
  case "$option" in
    --voice) voice=yes; folder=$(cd "$at" && pwd) ;;
    --code) files=$(cd "$at" && pwd) ;;
    *) sed -n '2,/^set/s/^# \{0,1\}//p' "$0"; exit 2 ;;
  esac
done
cd "$(dirname "$0")"

answers() { curl -s -o /dev/null --max-time 2 "$1"; }
for at in http://127.0.0.1:7340/ http://localhost:5173/ http://127.0.0.1:7343/; do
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
node code/server.mjs "$files" &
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
