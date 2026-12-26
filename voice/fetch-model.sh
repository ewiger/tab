#!/bin/sh
# Fetches Kokoro 82M v1.0 from its publisher's page on Hugging Face, at one
# fixed revision, into models/. Apache 2.0. About 326 MB. The smaller
# "quantized" file was tried and takes twice as long to speak on an Apple M5.
set -eu
cd "$(dirname "$0")"
name=onnx-community/Kokoro-82M-v1.0-ONNX
revision=1939ad2a8e416c0acfeecc08a694d14ef25f2231
for file in config.json tokenizer.json tokenizer_config.json onnx/model.onnx; do
  [ -s "models/$name/$file" ] && continue
  mkdir -p "$(dirname "models/$name/$file")"
  curl -fSL --no-progress-meter -o "models/$name/$file.part" "https://huggingface.co/$name/resolve/$revision/$file"
  mv "models/$name/$file.part" "models/$name/$file"
done
