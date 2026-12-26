#!/bin/sh
# Speech made by the machine from the recording script, to prove that the bench
# works. Its numbers say nothing about a person.
set -eu
cd "$(dirname "$0")"
rm -rf synthetic; mkdir -p synthetic
python3 - <<'P' | while IFS="$(printf '\t')" read -r id voice text; do
import json
voices = ["Daniel", "Samantha", "Rishi", "Moira", "Karen", "Milena"]
script = json.load(open("recorder/script.json"))
for i, b in enumerate(script["read"] + script["short"]):
    print(b["id"], voices[i % 6], " ".join(b["sentences"]), sep="\t")
P
  say -v "$voice" -o "synthetic/$id.wav" --data-format=LEI16@22050 "$text" </dev/null
  echo "$text" > "synthetic/$id.reference.txt"
done
ls synthetic
