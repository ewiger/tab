#!/bin/sh
# Downloads the four models, pinned to a revision and checked against the
# SHA-256 the repository publishes. About 7 GB. No account is needed.
set -eu
cd "$(dirname "$0")"
mkdir -p models
get() { # repository, revision, file
  [ -f "models/$3" ] && { echo "have $3"; return; }
  url="https://huggingface.co/handy-computer/$1/resolve/$2/$3"
  want=$(curl -sfI "$url" | tr -d '\r' | awk 'tolower($1)=="x-linked-etag:"{gsub(/"/,"",$2);print $2}')
  curl -fL --retry 3 -C - -sS -o "models/$3.part" "$url"
  have=$(shasum -a 256 "models/$3.part" | cut -d' ' -f1)
  [ -n "$want" ] && [ "$want" = "$have" ] || { echo "checksum of $3 is wrong" >&2; exit 1; }
  mv "models/$3.part" "models/$3"
  echo "got $3 $have"
}
get parakeet-tdt-0.6b-v3-gguf d8d8c32cb2017c57e5307767343e97870f8a7f53 parakeet-tdt-0.6b-v3-Q8_0.gguf
get Qwen3-ASR-1.7B-gguf 0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f Qwen3-ASR-1.7B-Q8_0.gguf
get cohere-transcribe-2.0-gguf c5ee570b152bafdede71a08da15a10526d889209 cohere-transcribe-2.0-Q8_0.gguf
get whisper-large-v3-gguf 274ad1d1cf680b7ee53cc70f78461394cd3a344b whisper-large-v3-Q8_0.gguf
