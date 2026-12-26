#!/bin/sh
# Builds `cohere` against the library that the hearing trial built, which is
# only read: its folder is the one argument, or trial-hearing beside this worktree.
set -eu
cd "$(dirname "$0")"
lib=${1:-../../trial-hearing/trial/hearing/vendor/transcribe.cpp}
b="$lib/build"
cc -O2 -Wall -c -I "$lib/include" -o cohere.o cohere.c
c++ -O2 -o cohere.new cohere.o "$b/src/libtranscribe.a" "$b/ggml/src/libggml.a" "$b/ggml/src/libggml-cpu.a" \
  "$b/ggml/src/ggml-metal/libggml-metal.a" "$b/ggml/src/libggml-base.a" \
  -framework Accelerate -framework Foundation -framework Metal -framework MetalKit
rm cohere.o
mv cohere.new cohere
