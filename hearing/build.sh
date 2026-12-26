#!/bin/sh
# Builds the engine that fetch-model.sh fetched, and `cohere` against it. It
# needs cmake and Apple's command line tools.
set -eu
cd "$(dirname "$0")"
lib=vendor/transcribe.cpp
b="$lib/build"
if [ ! -f "$b/src/libtranscribe.a" ]; then
  cmake -S "$lib" -B "$b" -DCMAKE_BUILD_TYPE=Release
  cmake --build "$b" --target transcribe -j 8
fi
cc -O2 -Wall -c -I "$lib/include" -o cohere.o cohere.c
c++ -O2 -o cohere.new cohere.o "$b/src/libtranscribe.a" "$b/ggml/src/libggml.a" "$b/ggml/src/libggml-cpu.a" \
  "$b/ggml/src/ggml-metal/libggml-metal.a" "$b/ggml/src/libggml-base.a" \
  -framework Accelerate -framework Foundation -framework Metal -framework MetalKit
rm cohere.o
mv cohere.new cohere
