#!/bin/sh
# Fetches what Tab's hearing needs, each at one fixed revision: Cohere
# Transcribe into models/, about 2.35 GB and checked against its SHA-256, and
# the source of the engine that runs it into vendor/. No account is needed.
set -eu
cd "$(dirname "$0")"
name=cohere-transcribe-2.0-Q8_0.gguf
if [ ! -s "models/$name" ]; then
  mkdir -p models
  url="https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/$name"
  want=$(curl -sfI "$url" | tr -d '\r' | awk 'tolower($1)=="x-linked-etag:"{gsub(/"/,"",$2);print $2}')
  echo "Fetching the hearing model, about 2.35 GB"
  curl -fSL --no-progress-meter --retry 3 -C - -o "models/$name.part" "$url"
  have=$(shasum -a 256 "models/$name.part" | cut -d' ' -f1)
  [ -n "$want" ] && [ "$want" = "$have" ] || { rm "models/$name.part"; echo "the checksum of $name is wrong" >&2; exit 1; }
  mv "models/$name.part" "models/$name"
fi
revision=fcdf11ce393741db1bf7a84c9d3b6d74c6684866
if [ ! -d vendor/transcribe.cpp ]; then
  rm -rf vendor/new
  mkdir -p vendor/new
  git -C vendor/new init -q
  git -C vendor/new fetch -q --depth 1 https://github.com/handy-computer/transcribe.cpp "$revision"
  git -C vendor/new checkout -q FETCH_HEAD
  git -C vendor/new submodule update -q --init --recursive --depth 1
  mv vendor/new vendor/transcribe.cpp
fi
